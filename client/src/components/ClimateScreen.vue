<!-- components/ClimateScreen.vue -->
<!-- Панель кондиционера: питание, уставка, режим и скорость вентилятора (server/docs/climate.md).
     Открывается нажатием на любую плашку кондиционера (MainBody → climate/open); рендерится в <body>.
     Переключатель автоуправления ПЛК (auto, уровень 3): включено — ПЛК задаёт значения, остальное управление
     заблокировано; выключено — управляет приложение.
     С плашки управляемого параметра (автоуправление, питание, уставка, режим, скорость) панель показывает только его
     и причины блокировки; с остальных плашек (температура, связь, ошибка) — всю панель.
     Описание установки — config.climate (собирает сервер по карте Modbus), значения — из конфигурации:
     то, что вернул ПЛК, поэтому изменения с пульта и из меню ПЛК видны сразу.
     Команда уходит сразу (уставка — после паузы в нажатиях); пока ПЛК не вернул значение, оно
     показывается с пометкой «…» (store/modules/climate.js).
     Вся панель (с плашки «Состояние K1») показывает и не принятые кондиционером команды (syncErr), и кто
     последним изменил параметр (source).
     Управление недоступно: нет связи с кондиционером, включено автоуправление ПЛК (значения задаёт
     контроллер и затирает изменения), не хватает уровня (точка level; питание, режим, скорость — 3). -->
<template>
  <Teleport to="body">
    <div
      v-if="unit"
      ref="panel"
      tabindex="-1"
      class="setpoint-screen notification-screen climate-screen"
      role="dialog"
      aria-modal="true"
      :aria-label="`${roomTitle} — ${unit.title}`"
      data-test="climate-screen"
      @keydown.esc="close"
    >
      <div class="setpoint-header">
        <div class="setpoint-titles">
          <span class="setpoint-room">{{ roomTitle }}</span>
          <span class="setpoint-param">{{ unit.title }}</span>
        </div>
        <button type="button" class="setpoint-close" aria-label="Закрыть" @click="close">✕</button>
      </div>

      <div class="notification-body">
        <!-- Состояние: с плашки параметра — только если есть что сказать (связь, автоуправление, ошибка) -->
        <section v-if="showState" class="notification-section" data-test="climate-state">
          <div v-if="!focus" class="climate-now">
            <span class="climate-now-value" data-test="climate-temp">{{ tempText }}</span>
            <span class="notification-hint">в помещении</span>
          </div>
          <p v-if="!linkOk" class="notification-error" data-test="climate-no-link">Нет связи с кондиционером — управление недоступно</p>
          <p v-if="autoOn" class="climate-auto" data-test="climate-auto">
            Автоуправление ПЛК: значения задаёт контроллер, изменения из приложения не применяются
          </p>
          <p v-if="errorText" class="notification-error" data-test="climate-error">{{ errorText }}</p>
          <p v-if="syncErrText" class="climate-auto" data-test="climate-sync-err">{{ syncErrText }}</p>
          <p v-if="!focus && sourceText" class="notification-hint" data-test="climate-source">{{ sourceText }}</p>
        </section>

        <!-- Автоуправление ПЛК: выключили — значения задаёт приложение (блокирует его только связь и уровень) -->
        <section v-if="points.auto?.writable && shows('auto')" class="notification-section" data-test="climate-section-auto">
          <h3>{{ titles.auto }}</h3>
          <label class="notification-switch" :class="{ 'is-disabled': !can('auto') }">
            <input
              type="checkbox"
              :checked="autoShown"
              :disabled="!can('auto')"
              data-test="climate-auto-switch"
              @change="send('auto', $event.target.checked)"
            />
            <span class="notification-switch-track" aria-hidden="true"></span>
            <span>{{ autoShown ? 'Включено — значения задаёт ПЛК' : 'Выключено — управление из приложения' }}<span v-if="isPending('auto')" class="climate-pending"> …</span></span>
          </label>
        </section>

        <!-- Статус (питание) -->
        <section v-if="points.power && shows('power')" class="notification-section" data-test="climate-section-power">
          <h3>{{ titles.power }}</h3>
          <label class="notification-switch" :class="{ 'is-disabled': !can('power') }">
            <input
              type="checkbox"
              :checked="powerOn"
              :disabled="!can('power')"
              data-test="climate-power"
              @change="send('power', $event.target.checked)"
            />
            <span class="notification-switch-track" aria-hidden="true"></span>
            <span>{{ powerOn ? 'Включён' : 'Выключен' }}<span v-if="isPending('power')" class="climate-pending"> …</span></span>
          </label>
        </section>

        <!-- Уставка -->
        <section v-if="points.setpoint && shows('setpoint')" class="notification-section" data-test="climate-section-setpoint">
          <h3>{{ titles.setpoint }}</h3>
          <div class="notification-value">
            <button
              type="button"
              class="notification-step"
              aria-label="Уменьшить уставку"
              data-test="climate-sp-minus"
              :disabled="!can('setpoint') || !canStep(-1)"
              @click="stepSetpoint(-1)"
            >−</button>
            <span class="climate-setpoint" data-test="climate-setpoint">
              {{ setpointText }}<span v-if="isPending('setpoint') || draft !== null" class="climate-pending"> …</span>
            </span>
            <button
              type="button"
              class="notification-step"
              aria-label="Увеличить уставку"
              data-test="climate-sp-plus"
              :disabled="!can('setpoint') || !canStep(1)"
              @click="stepSetpoint(1)"
            >+</button>
          </div>
          <p class="notification-hint">Диапазон {{ points.setpoint.min ?? '—' }}…{{ points.setpoint.max ?? '—' }} °C</p>
        </section>

        <!-- Режим и скорость: варианты из карты Modbus -->
        <section v-for="role in optionRoles" :key="role" class="notification-section" :data-test="`climate-section-${role}`">
          <h3>{{ titles[role] }}</h3>
          <div class="notification-chips">
            <button
              v-for="o in points[role].options"
              :key="o.value"
              type="button"
              class="notification-chip"
              :class="{ active: isSelected(role, o.value) }"
              :aria-pressed="String(isSelected(role, o.value))"
              :disabled="!can(role)"
              :data-test="`climate-${role}-${o.value}`"
              @click="send(role, o.value)"
            >{{ o.label }}</button>
          </div>
          <p v-if="isPending(role)" class="notification-hint climate-pending">Ожидание подтверждения от кондиционера…</p>
        </section>

        <p v-if="lockedByLevel" class="notification-hint" data-test="climate-level-hint">
          {{ lockedByLevel }}
        </p>
      </div>
    </div>
  </Teleport>
</template>

<script>
import { mapGetters } from 'vuex';
import logger from '@/store/modules/logger';
import {
  ROLE_TITLES, CONTROL_ROLES, SOURCE_LABELS, findUnit, pointValue, isOn, sameValue, canWrite, syncErrList,
} from '@/utils/climate';

// Пауза после последнего нажатия −/+ перед отправкой уставки: серия нажатий — одна команда
const SETPOINT_DEBOUNCE_MS = 700;

export default {
  name: 'ClimateScreen',

  data() {
    return {
      draft: null,        // уставка, набранная кнопками и ещё не отправленная
      draftTimer: null,
    };
  },

  computed: {
    ...mapGetters(['dID', 'level']),
    ...mapGetters('climate', ['openId', 'focusRole', 'pendingOf']),
    ...mapGetters('config', ['getConfig']),

    config() {
      return this.getConfig(this.dID);
    },
    unit() {
      return this.openId ? findUnit(this.config, this.openId) : null;
    },
    points() {
      return this.unit?.points || {};
    },
    titles() {
      return ROLE_TITLES;
    },
    roomTitle() {
      const room = this.config?.[this.unit?.room];
      return room?.group || room?.title || '';
    },
    // Открыли с плашки управляемого параметра — показываем только его (null — всю панель)
    focus() {
      const r = this.focusRole;
      return CONTROL_ROLES.includes(r) && this.points[r] ? r : null;
    },
    showState() {
      return !this.focus || !this.linkOk || this.autoOn || Boolean(this.errorText) || Boolean(this.syncErrText);
    },
    // Маска не принятых команд (net_K1_syncErr, REJ_MASK в ПЛК): кондиционер не подтвердил значение
    syncErrText() {
      const list = syncErrList(this.value('syncErr'));
      return list.length ? `Кондиционер не принял команду: ${list.join(', ')}` : '';
    },
    // Кто последним изменил параметр (net_K1_source): пульт, меню ПЛК, приложение, автоматика
    sourceText() {
      const label = SOURCE_LABELS[Number(this.value('source'))];
      return label ? `Последнее изменение: ${label}` : '';
    },
    optionRoles() {
      return ['mode', 'fan'].filter((r) => this.points[r]?.options?.length && this.shows(r));
    },

    // Связь: точки нет или значения ещё нет — считаем, что есть
    linkOk() {
      const v = this.value('link');
      return v === undefined || v === null || isOn(v);
    },
    autoOn() {
      return isOn(this.value('auto'));
    },
    // Положение переключателя: отправленное (пока ПЛК не вернул) или фактическое
    autoShown() {
      return isOn(this.shown('auto'));
    },
    // Управление заблокировано целиком (связь, автоуправление)
    locked() {
      return !this.linkOk || this.autoOn;
    },

    powerOn() {
      return isOn(this.shown('power'));
    },
    tempText() {
      const v = this.value('temp');
      return v === undefined || v === null || v === '' ? '—' : `${Number(v).toFixed(1)} °C`;
    },
    setpointValue() {
      const v = this.draft ?? this.shown('setpoint');
      return v === undefined || v === null || v === '' ? null : Number(v);
    },
    setpointText() {
      return this.setpointValue === null ? '—' : `${this.setpointValue} °C`;
    },
    errorText() {
      const status = this.value('errStatus');
      if (!status || Number(status) === 0) return '';
      const code = this.value('errCode');
      return `Кондиционер сообщает об ошибке${code ? ` (код ${code})` : ''}`;
    },
    // Подсказка, если часть управления недоступна по уровню
    lockedByLevel() {
      const denied = CONTROL_ROLES.filter((r) => this.shows(r) && this.points[r]?.writable && !canWrite(this.points[r], this.level));
      if (!denied.length) return '';
      const need = Math.max(...denied.map((r) => this.points[r].level || 1));
      const list = denied.map((r) => ROLE_TITLES[r].toLowerCase()).join(', ');
      return `${list[0].toUpperCase()}${list.slice(1)}: изменение доступно пользователям с уровнем ${need} и выше.`;
    },
  },

  watch: {
    // Открыли другую установку или закрыли панель — набранная уставка не отправляется
    openId(id) {
      this.dropDraft();
      if (!id) return;
      this.$nextTick(() => this.$refs.panel?.focus());
      this.logSnapshot();
    },
    // Установка пропала из конфигурации (другой объект, перезагрузка карты) — закрыть
    unit(u) {
      if (!u && this.openId) this.$store.dispatch('climate/close');
    },
  },

  beforeUnmount() {
    this.flushDraft();
  },

  methods: {
    // Диагностика: при открытии панели — все точки установки, их значения, права и причины блокировки
    logSnapshot() {
      if (!this.unit || !logger.isInfoEnabled()) return;
      const rows = Object.entries(this.points).map(([role, p]) => ({
        role,
        point: `${p.room}/${p.section}/${p.item}`,
        value: this.value(role),
        writable: Boolean(p.writable),
        level: p.level ?? null,
        canEdit: CONTROL_ROLES.includes(role) ? this.can(role) : null,
      }));
      logger.info(
        `[climate] панель ${this.unit.id} (${this.roomTitle}): уровень пользователя ${this.level}, ` +
        `связь ${this.linkOk ? 'есть' : 'НЕТ'}, автоуправление ПЛК ${this.autoOn ? 'ВКЛ (управление заблокировано)' : 'выкл'}`,
        rows,
      );
    },
    shows(role) {
      return !this.focus || this.focus === role;
    },
    value(role) {
      return pointValue(this.config, this.points[role]);
    },
    // Значение на экране: отправленное (пока ПЛК не вернул) или фактическое
    shown(role) {
      const pending = this.pendingOf(this.points[role]);
      return pending ? pending.value : this.value(role);
    },
    isPending(role) {
      const pending = this.pendingOf(this.points[role]);
      return Boolean(pending) && !sameValue(role, this.value(role), pending.value);
    },
    isSelected(role, optionValue) {
      return sameValue(role, this.shown(role), optionValue);
    },
    can(role) {
      // Автоуправление блокирует всё, кроме своего переключателя
      const blocked = role === 'auto' ? !this.linkOk : this.locked;
      return !blocked && canWrite(this.points[role], this.level);
    },
    send(role, value) {
      if (!this.can(role)) return;
      if (role !== 'setpoint' && sameValue(role, this.shown(role), value)) return;
      this.$store.dispatch('climate/send', { role, point: this.points[role], value });
    },

    canStep(direction) {
      const p = this.points.setpoint;
      if (this.setpointValue === null) return false;
      const next = this.setpointValue + direction * (p.step || 1);
      return !(Number.isFinite(p.min) && next < p.min) && !(Number.isFinite(p.max) && next > p.max);
    },
    stepSetpoint(direction) {
      if (!this.can('setpoint') || !this.canStep(direction)) return;
      const step = this.points.setpoint.step || 1;
      // Округление по шагу: 0.1 + 0.2 не должно давать 0.30000000000000004
      const decimals = (String(step).split('.')[1] || '').length;
      this.draft = Number((this.setpointValue + direction * step).toFixed(decimals));
      clearTimeout(this.draftTimer);
      this.draftTimer = setTimeout(() => this.flushDraft(), SETPOINT_DEBOUNCE_MS);
    },
    flushDraft() {
      clearTimeout(this.draftTimer);
      this.draftTimer = null;
      if (this.draft === null) return;
      const value = this.draft;
      this.draft = null;
      if (!sameValue('setpoint', this.shown('setpoint'), value)) this.send('setpoint', value);
    },
    dropDraft() {
      clearTimeout(this.draftTimer);
      this.draftTimer = null;
      this.draft = null;
    },

    // Закрытие отправляет набранную уставку (пользователь не ждёт паузы)
    close() {
      this.flushDraft();
      this.$store.dispatch('climate/close');
    },
  },
};
</script>
