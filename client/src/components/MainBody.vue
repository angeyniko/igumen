<!-- components/MainBody.vue -->
<template>
  <div v-if="showLoading" class="loading">Загрузка...</div>
  <div v-else-if="error" class="error load-error">
    {{ error }}
    <button type="button" @click="retryLoad">Повторить</button>
  </div>
  <div v-else id="app_mainBody" class="mainBody">
    <template v-if="groupedView.length">
      <section
        v-for="group in groupedView"
        :key="group.roomKey"
        class="room-group"
      >
        <div class="room-group-header">
          <span class="room-group-title">{{ group.header }}</span>
          <span class="room-group-arrow">›</span>
        </div>
        <div class="room-group-items">
          <MainBodyValue
            v-for="item in group.items"
            :key="itemId(item)"
            :value="item.valueText ?? item.value"
            :unit="item.unit"
            :paramTitle="item.paramTitle"
            :paramKey="item.paramKey"
            :setValue="item.setValue"
            :timeUpdated="item.timeDiff"
            :roomTitle="''"
            :isSelected="isSelected(item)"
            :notificationActive="isNotificationActive(notificationIdOf(item))"
            :notificationConfigured="!!notificationItemOf(notificationIdOf(item))"
            :alarm="item.alarm"
            :icon="item.icon"
            :pending="isPendingItem(item)"
            @content-click="selectItem(item)"
            @icon-click="openNotification(item)"
          />
        </div>
      </section>
    </template>
    <p v-else class="mainBody-empty">{{ currentTab.emptyText }}</p>
  </div>
</template>

<script>
import { mapGetters, mapActions } from 'vuex';
import MainBodyValue from './MainBodyValue.vue';
import logger from '../store/modules/logger.js';
import { parseMoscowDate } from '@/utils/timeUtils';
import { COMMON_KEY, DEFAULT_TAB, TAB_KEYS, getTab } from '@/utils/mainTabs';
import { notificationId } from '@/store/modules/notifications';
import {
  climateIndex, climateUnits, optionLabel, unitSummary, findUnit, pointValue, isOn, canWrite, sameValue,
} from '@/utils/climate';
import { titleKey, valueLabel, valueOptions, valueIcon } from '@/utils/paramTitles';
import { FEATURES } from '@/utils/features';
import { TITLE_EDIT_LEVEL } from '@/store/modules/paramTitles';

// Настраивать уведомления может пользователь уровня 2 и выше (как и сервер: post/notification)
const NOTIFICATION_EDIT_LEVEL = 2;

const STRIP_DIGITS = /\d+$/;
const ROOM_KEY_RE = /^room\d+$/;
const DOUBLE_CLICK_DELAY = 300;
const CLOCK_TICK = 30 * 1000; // обновление подписей «N мин назад»

export default {
  name: 'MainBody',
  components: { MainBodyValue },
  emits: ['getComponentData'],

  props: {
    // Активная вкладка главного экрана (см. utils/mainTabs.js)
    activeTab: {
      type: String,
      default: DEFAULT_TAB,
      validator: (value) => TAB_KEYS.includes(value),
    },
  },

  data() {
    return {
      selectedItem: null,
      doubleClickTimer: null,
      pendingItem: null,   // id элемента, ожидающего второго клика
      now: Date.now(),
      clockTimer: null,
    };
  },

  computed: {
    ...mapGetters('config', ['isLoading', 'error', 'getConfig', 'clearKeySync']),
    ...mapGetters('sortParams', ['getSensorTitle', 'getUnit']),
    ...mapGetters(['dID', 'level', 'typeSettingsKey', 'showSetpoint']),
    ...mapGetters('notifications', { isNotificationActive: 'isActive', notificationItemOf: 'itemOf' }),
    ...mapGetters('climate', ['pendingOf']),
    currentTab() {
      return getTab(this.activeTab);
    },

    config() {
      return this.getConfig(this.dID);
    },

    hasConfig() {
      return !!this.config && Object.keys(this.config).length > 0;
    },

    // Точки кондиционеров (config.climate): 'room|section|item' → { unitId, role, point }
    climate() {
      return climateIndex(this.config);
    },

    // Параметры, которые можно менять из приложения (сервер собирает по карте Modbus): { key: { level } }
    controls() {
      const c = this.config?.controls;
      return c && typeof c === 'object' ? c : {};
    },

    // Пока конфиг не пришёл — «Загрузка…», а не пустое состояние
    showLoading() {
      return !this.error && (this.isLoading || !this.hasConfig);
    },

    // Зависит от конфига (WS-обновления отражаются сразу) и от «часов» this.now
    groupedView() {
      if (!this.hasConfig) return [];
      return this.getAllData(this.config, this.currentTab, this.now);
    },
  },

  watch: {
    showSetpoint(visible) {
      if (!visible && this.selectedItem) this.clearSelection();
    },
    activeTab() {
      this.clearSelection();
    },
  },

  mounted() {
    this.clockTimer = setInterval(() => { this.now = Date.now(); }, CLOCK_TICK);
  },

  beforeUnmount() {
    clearInterval(this.clockTimer);
    clearTimeout(this.doubleClickTimer);
  },

  methods: {
    ...mapActions('sortParams', ['setLimits']),
    ...mapActions(['updateSettingsData', 'updatePayloadData']),

    async retryLoad() {
      try {
        await this.$store.dispatch('config/initialize');
      } catch (e) {
        logger.error('[MainBody] - retryLoad - Ошибка:', e.message);
      }
    },

    // id уведомления параметра: '<room>:<section>:<item>' (как на сервере)
    notificationIdOf(item) {
      return notificationId(item.roomKey, item.section, item.paramKey);
    },

    // Нажатие на иконку плашки — экран уведомления параметра
    openNotification(item) {
      // Уведомления пока скрыты: иконка открывает только переименование параметра (уровень 3+)
      if (!FEATURES.notifications) {
        if (this.level < TITLE_EDIT_LEVEL) return;
        this.clearSelection();
        this.$store.dispatch('notifications/openEditor', this._editorTarget(item));
        return;
      }
      if (this.level < NOTIFICATION_EDIT_LEVEL) {
        this.$store.dispatch('popup/show', {
          message: 'Настройка уведомлений доступна пользователям с уровнем доступа 2 и выше.',
          type: 'info',
          duration: 2500,
        });
        return;
      }
      // Датчик ещё не присылал данных — условие не от чего строить (значение по умолчанию — текущее)
      if (item.value === null || item.value === undefined || item.value === '') {
        this.$store.dispatch('popup/show', { message: 'Отсутствует значение параметра', type: 'warning', duration: 2500 });
        return;
      }
      this.clearSelection();
      this.$store.dispatch('notifications/openEditor', this._editorTarget(item));
    },

    _editorTarget(item) {
      return {
        id: this.notificationIdOf(item),
        room: item.roomKey,
        section: item.section,
        item: item.paramKey,
        group: item.roomGroup || '',
        roomTitle: item.roomGroup || item.roomTitle || '',
        title: item.paramTitle || item.paramKey,
        unit: item.unit || '',
        value: item.value,
        options: item.options,
      };
    },

    // Уникальный идентификатор карточки (для key и сравнения выбора)
    itemId(item) {
      return `${item.roomKey}|${item.paramKey}|${item.setpointKey}`;
    },

    _buildItem(overrides) {
      return {
        key: null,
        paramTitle: null,
        paramType: null,
        paramKey: null,
        value: null,
        setValue: null,
        setpointKey: null,
        unit: null,
        timeDiff: null,
        roomTitle: null,
        roomGroup: null,
        roomId: null,
        roomKey: null,
        section: null,
        deviceKey: null,
        valueText: null,   // подпись значения вместо самого значения (вариант режима, скорости)
        options: null,     // варианты значения [{ value, label }] (режим, скорость кондиционера)
        climateId: null,   // плашка кондиционера: нажатие открывает его панель (ClimateScreen)
        climateRole: null, // роль точки (mode, fan, power…): панель показывает только этот параметр
        control: null,     // параметр из config.controls: нажатие открывает его редактирование (ControlScreen)
        alarm: false,      // тревога на плашке (сводка кондиционера: нет связи, ошибка)
        icon: null,        // иконка по значению { icon?, state?, spin? } (paramLabels icons, сводка кондиционера)
        ...overrides,
      };
    },

    /**
     * Парная уставка по совпадению номера: dTemp02 → sTemp02.
     * Нет такой — карточка read-only.
     */
    _resolveSetpoint(room, sensorKey) {
      if (!room?.setpoints || !sensorKey) return { setValue: null, setpointKey: null };
      const num = (sensorKey.match(/(\d+)$/) || [])[1] || '';
      const base = 's' + sensorKey.slice(1).replace(STRIP_DIGITS, '');
      const candidate = `${base}${num}`;

      const spData = room.setpoints[candidate];
      if (!spData) return { setValue: null, setpointKey: null };
      if (spData.type === 'bool' && spData.value === null) {
        return { setValue: null, setpointKey: null };
      }

      const spType = spData.type ?? 'num';
      const setValue = this.getSensorValue(spType, { value: spData.value });
      return { setValue, setpointKey: candidate };
    },

    // null — «нет данных» (в карточке «—»). Раньше отсутствующее число становилось 0.0:
    // для датчика это ложное показание.
    getSensorValue(key, data) {
      if (!data) return null;
      const raw = data.value;

      switch (key) {
        case 'num': {
          if (raw === null || raw === undefined) return null;
          const num = parseFloat(raw);
          return Number.isNaN(num) ? null : num;
        }
        case 'bool':
        case 'dBool': {
          if (raw == null) return null;
          if (raw === 'ON' || raw === true) return 'ON';
          if (raw === 'OFF' || raw === false) return 'OFF';
          return Number(raw) ? 'ON' : 'OFF';
        }
        default:
          return raw ?? null;
      }
    },

    getTimeDiff(timestamp, now) {
      if (!timestamp) return 'Неизвестно';
      let time;
      if (typeof timestamp === 'number') {
        time = timestamp;
      } else if (typeof timestamp === 'string') {
        time = parseMoscowDate(timestamp);
        if (Number.isNaN(time)) time = new Date(timestamp).getTime();
      } else {
        return 'Неизвестно';
      }
      if (Number.isNaN(time)) return 'Неизвестно';

      const diff = Math.floor((now - time) / 60000);
      if (diff < 1) return 'сейчас';
      if (diff < 60) return `${diff} мин назад`;
      if (diff < 1440) return `${Math.floor(diff / 60)} ч назад`;
      return `${Math.floor(diff / 1440)} дн назад`;
    },

    getAllData(config, tab, now) {
      return tab.common
        ? this._getCommonData(config, tab, now)
        : this._getRoomData(config, tab, now);
    },

    // Вкладка «Общие настройки»: корневой объект common, одна группа
    _getCommonData(config, tab, now) {
      const common = config[COMMON_KEY];
      if (!common || typeof common !== 'object') return [];

      const items = [];
      for (const sectionKey of tab.sections) {
        items.push(...this._collectItems(COMMON_KEY, common, sectionKey, false, now, tab));
      }
      if (!items.length) return [];

      return [{
        roomKey: COMMON_KEY,
        header: common.group || common.title || 'Общие настройки',
        roomId: common.id,
        items,
      }];
    },

    // Вкладки по комнатам (roomNN)
    _getRoomData(config, tab, now) {
      const groups = [];

      for (const [roomKey, room] of Object.entries(config)) {
        if (!ROOM_KEY_RE.test(roomKey)) continue;
        if (!room || typeof room !== 'object') continue;

        const items = [];
        if (tab.climateSummary) items.push(...this._summaryItems(roomKey, room, now));
        for (const sectionKey of tab.sections) {
          items.push(...this._collectItems(roomKey, room, sectionKey, tab.withSetpoint, now, tab));
        }
        items.push(...this._climateItems(roomKey, room, tab, now));
        if (!items.length) continue;

        groups.push({
          roomKey,
          header: room.group || room.title || roomKey,
          roomId: room.id,
          items,
        });
      }

      groups.sort((a, b) => a.roomKey.localeCompare(b.roomKey));
      return groups;
    },

    _collectItems(roomKey, room, sectionKey, withSetpoint, now, tab = {}) {
      const sectionData = room[sectionKey];
      if (!sectionData || typeof sectionData !== 'object') return [];

      return Object.entries(sectionData)
        .filter(([itemKey]) => !this._hiddenClimate(tab, roomKey, room, sectionKey, itemKey))
        .map(([itemKey, itemData]) => {
          const item = this._roomItem(roomKey, room, sectionKey, itemKey, itemData, withSetpoint, now);
          // «Общие настройки»: параметр, который можно менять, — нажатие открывает его редактирование
          if (tab.editable) item.control = this.controls[titleKey(roomKey, sectionKey, itemKey)] || null;
          return item;
        });
    },

    // Точка кондиционера, которой на вкладке нет (tab.hideClimateRoles; '*' — ни одной).
    // Датчик с уставкой комнаты (dTemp01 гостиной — и температура K1, и пара к sTemp01) — это датчик
    // комнаты: он остаётся. Свой датчик кондиционера (dTemp05 спальни) — только в панели «Состояние K2».
    _hiddenClimate(tab, roomKey, room, sectionKey, itemKey) {
      const hide = tab.hideClimateRoles;
      if (!hide?.length) return false;
      const c = this.climate[`${roomKey}|${sectionKey}|${itemKey}`];
      if (!c || !(hide.includes('*') || hide.includes(c.role))) return false;
      return !(tab.withSetpoint && this._resolveSetpoint(room, itemKey).setpointKey);
    },

    // «Состояние устройств»: плашка-сводка на каждый кондиционер комнаты («Состояние K1»).
    // Значение — unitSummary (нет связи, ошибка, не принял команду, включён/выключен); нажатие — вся панель.
    // Уведомление с иконки плашки — по точке связи (потеря связи с кондиционером).
    _summaryItems(roomKey, room, now) {
      return climateUnits(this.config)
        .filter((unit) => unit.room === roomKey)
        .map((unit) => {
          const anchor = unit.points.link || unit.points.power;
          const summary = unitSummary(this.config, unit);
          const itemData = anchor ? room[anchor.section]?.[anchor.item] : undefined;
          return this._buildItem({
            key: 'summary',
            paramTitle: `Состояние ${unit.id}`,
            paramType: itemData?.type,
            paramKey: anchor?.item || `summary${unit.id}`,
            section: anchor?.section || 'system',
            value: itemData ? this.getSensorValue(itemData.type, itemData) : null,
            valueText: summary.text,
            timeDiff: this.getTimeDiff(itemData?.lastUpdate, now),
            roomTitle: room.title,
            roomGroup: room.group,
            roomId: room.id,
            roomKey,
            setpointKey: `summary${unit.id}`, // отличает плашку от точки связи в itemId
            climateId: unit.id,
            climateRole: null,
            alarm: summary.tone === 'alarm',
            icon: summary.state ? { state: summary.state } : null,
          });
        });
    },

    // Точки кондиционеров комнаты из других секций (tab.climateRoles): на «Панели управления» —
    // питание, режим и скорость, которые лежат в system. Порядок — как в climateRoles;
    // точки секций самой вкладки сюда не попадают (они уже есть в _collectItems).
    _climateItems(roomKey, room, tab, now) {
      const items = [];
      for (const role of tab.climateRoles || []) {
        for (const { role: r, point } of Object.values(this.climate)) {
          if (r !== role || point.room !== roomKey || tab.sections.includes(point.section)) continue;
          const itemData = room[point.section]?.[point.item];
          if (itemData === undefined) continue;
          items.push(this._roomItem(roomKey, room, point.section, point.item, itemData, false, now));
        }
      }
      return items;
    },

    _roomItem(roomKey, room, sectionKey, itemKey, itemData, withSetpoint, now) {
      const { setValue, setpointKey } = withSetpoint
        ? this._resolveSetpoint(room, itemKey)
        : { setValue: null, setpointKey: null };

      const meta = (room._meta || {})[`${sectionKey}|${itemKey}`] || {};
      const title = meta.title || this.getSensorTitle(itemKey);
      const climate = this.climate[`${roomKey}|${sectionKey}|${itemKey}`];
      const value = this.getSensorValue(itemData?.type, itemData);

      return this._buildItem({
        key: itemKey.slice(1).replace(STRIP_DIGITS, ''),
        paramTitle: title,
        paramType: itemData?.type,
        paramKey: itemKey,
        section: sectionKey,
        value,
        // Режим и скорость кондиционера на плашке — подписью варианта («Охлаждение»), а не кодом;
        // остальные — подписью из server/paramLabels.json («Зима»). value остаётся числом (уведомления сравнивают код)
        valueText: climate?.point.options && value !== null
          ? optionLabel(climate.point, value)
          : valueLabel(meta.values, value),
        options: climate?.point.options || valueOptions(meta.values),
        // Иконка и её цвет по значению (server/paramLabels.json → icons): статус, режим, скорость, сезон…
        icon: valueIcon(meta.icons, value),
        setValue,
        setpointKey,
        unit: this.getUnit(itemKey),
        timeDiff: this.getTimeDiff(itemData?.lastUpdate, now),
        roomTitle: room.title,
        roomGroup: room.group,
        roomId: room.id,
        roomKey,
        climateId: climate?.unitId || null,
        climateRole: climate?.role || null,
      });
    },

    // Сравнение по ключу, а не по ссылке: groupedView пересобирается при каждом обновлении
    isSelected(item) {
      return !!this.selectedItem && this.itemId(this.selectedItem) === this.itemId(item);
    },

    // Плашка с двумя состояниями, которую можно переключить нажатием, без окна:
    // параметр «Общих настроек» вкл/выкл (или с двумя вариантами 0/1) и статус кондиционера.
    // { point, role, value, title, source } — команда; 'busy' — прошлая команда ещё ждёт ПЛК (нажатие
    // пропускается); null — переключить нельзя (нет прав, нет связи, автоуправление ПЛК, не два состояния):
    // тогда открывается окно, оно объясняет причину.
    _toggleCommand(item) {
      const point = { room: item.roomKey, section: item.section, item: item.paramKey };
      if (this.isPendingItem(item)) return 'busy';
      const current = pointValue(this.config, point);

      if (item.control) {
        const opts = item.options;
        const twoState = !opts || (opts.length === 2 && opts.every((o) => o.value === 0 || o.value === 1));
        if (!twoState || (Number(this.level) || 0) < (Number(item.control.level) || 1)) return null;
        return { point, role: 'control', value: isOn(current) ? 0 : 1, title: item.paramTitle, source: 'ПЛК' };
      }

      const c = item.climateId && !item.setpointKey ? this.climate[`${point.room}|${point.section}|${point.item}`] : null;
      if (c?.role !== 'power' || !canWrite(c.point, this.level)) return null;
      const unit = findUnit(this.config, c.unitId);
      const link = pointValue(this.config, unit?.points.link);
      if (link !== undefined && link !== null && !isOn(link)) return null;
      if (isOn(pointValue(this.config, unit?.points.auto))) return null;
      return { point: c.point, role: 'power', value: !isOn(current), title: null, source: 'кондиционер' };
    },

    // Отправлено и ПЛК ещё не вернул — на плашке «…»
    isPendingItem(item) {
      const point = { room: item.roomKey, section: item.section, item: item.paramKey };
      const p = this.pendingOf(point);
      return Boolean(p) && !sameValue(p.role, pointValue(this.config, point), p.value);
    },

    selectItem(item) {
      // Два состояния — переключение нажатием (команда и ожидание ПЛК — climate/send)
      const toggle = (item.control || item.climateRole === 'power') ? this._toggleCommand(item) : null;
      if (toggle) {
        this.clearSelection();
        if (toggle !== 'busy') this.$store.dispatch('climate/send', toggle);
        return;
      }
      // Параметр общих настроек, который можно менять: его редактирование
      if (item.control) {
        this.clearSelection();
        this.$store.dispatch('controls/open', {
          room: item.roomKey,
          section: item.section,
          item: item.paramKey,
          title: item.paramTitle,
          level: item.control.level,
          type: item.paramType,
          options: item.options,
        });
        return;
      }
      // Сводка «Состояние K1» — вся панель кондиционера
      if (item.key === 'summary' && item.climateId) {
        this.clearSelection();
        this.$store.dispatch('climate/open', { id: item.climateId, role: null });
        return;
      }
      // Плашка кондиционера: сразу его панель — только параметр этой плашки (режим, скорость, питание).
      // Датчик с уставкой комнаты (dTemp01 гостиной — это и температура K1, и пара к sTemp01) —
      // обычный экран уставки, а не панель кондиционера
      if (item.climateId && !item.setpointKey) {
        this.clearSelection();
        this.$store.dispatch('climate/open', { id: item.climateId, role: item.climateRole });
        return;
      }
      const id = this.itemId(item);

      if (this.doubleClickTimer && this.pendingItem === id) {
        clearTimeout(this.doubleClickTimer);
        this.doubleClickTimer = null;
        this.pendingItem = null;
        this.DclickSelectItem(item);
        return;
      }

      this.pendingItem = id;
      clearTimeout(this.doubleClickTimer);
      this.doubleClickTimer = setTimeout(() => {
        this.doubleClickTimer = null;
        this.pendingItem = null;
        this.singleClickAction(item);
      }, DOUBLE_CLICK_DELAY);
    },

    singleClickAction(item) {
      const clearParam = this.clearKeySync(item.paramKey);

      // Карточка без уставки (датчик, «Состояние устройств», «Общие настройки») — только для чтения:
      // не выбираем её и не трогаем payload (иначе в payload.room попадал бы ключ 'common').
      if (!item.setpointKey || item.setValue === undefined || item.setValue === null || !clearParam) {
        logger.dev('[MainBody] - singleClickAction - карточка без уставки:', item.paramKey);
        return;
      }

      if (this.isSelected(item)) {
        this.selectedItem = null;
        this.$emit('getComponentData', {
          action: 'hide',
          updateState: {
            value: item.setValue,
            title: 'value',
            key: clearParam,
            roomKey: item.roomKey,
            paramKey: item.paramKey,
          },
        });
        return;
      }

      this.selectedItem = item;
      this.updatePayloadData({
        value: item.setValue,
        param: item.paramKey,
        key: clearParam,
        setKey: item.setpointKey,
        id: item.roomId,
        room: item.roomKey,
      });
      this.setLimits({ param: clearParam, valueType: 'absolute' });

      this.$emit('getComponentData', {
        action: 'show',
        request: 'setpoints',
        updateState: {
          value: item.setValue,
          title: 'value',
          key: clearParam,
          roomKey: item.roomKey,
          paramKey: item.paramKey,
          setpointKey: item.setpointKey,
          // Данные для SetpointScreen
          roomTitle: item.roomGroup || item.roomTitle,
          paramTitle: item.paramTitle,
          actualValue: item.value,
          unit: item.unit,
        },
      });

      this.updateSettingsData({ field: 'request', value: 'setpoints' });
    },

    DclickSelectItem(item) {
      const clearParam = this.clearKeySync(item.paramKey);

      const roomConfig = this.config[item.roomKey];
      const spData = roomConfig?.setpoints?.[item.setpointKey];
      if (!roomConfig?.setpoints || !item.setpointKey || spData?.value == null) {
        this.$store.dispatch('popup/show', {
          message: `Уставка для параметра "${item.paramTitle}" в комнате "${item.roomGroup || item.roomTitle}" не настроена.`,
          type: 'warning',
          duration: 3000,
        });
        return;
      }
      if (!clearParam) return;

      const settingsType = this.typeSettingsKey || 'schedules';

      this.updatePayloadData({
        param: item.paramKey,
        key: clearParam,
        room: item.roomKey,
        config: settingsType,
        value: item.setValue,
      });

      this.$emit('getComponentData', {
        action: 'hide',
        request: settingsType,
        updateState: { key: clearParam, value: item.setValue, title: 'value' },
      });
      this.$router.push({ name: 'DashboardSettings', params: { settingsType } });
    },

    clearSelection() {
      if (!this.selectedItem) return;
      this.selectedItem = null;
      clearTimeout(this.doubleClickTimer);
      this.doubleClickTimer = null;
      this.pendingItem = null;
    },
  },
};
</script>
