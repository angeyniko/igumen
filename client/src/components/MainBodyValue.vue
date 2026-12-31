<!-- components/MainBodyValue.vue -->
<!-- Плашка параметра. Две зоны нажатия:
       иконка          → icon-click    (экран уведомления, NotificationScreen.vue)
       название/значения → content-click (выбор уставки / двойной клик — настройки)
     Активное уведомление (статус ON) — красная обводка .has-notification. -->
<template>
  <div
    class="sensor-card"
    :class="[tone, { selected: isSelected, 'has-notification': notificationActive }]"
    :title="timeUpdated"
  >
    <!-- Слева: иконка параметра (цвет — по тону плашки или тревоге) -->
    <div
      class="sensor-icon-wrapper"
      role="button"
      tabindex="0"
      :aria-label="`Уведомление: ${paramTitle}`"
      @click.stop="$emit('icon-click')"
      @keydown.enter.prevent="$emit('icon-click')"
    >
      <div class="sensor-icon">
        <SensorIcon :name="icon?.icon || paramKey" :state="iconState" :spin="Boolean(icon?.spin)" size="100%" />
      </div>
      <!-- Для параметра настроено уведомление -->
      <span v-if="notificationConfigured" class="sensor-notify-mark" aria-hidden="true"></span>
    </div>

    <!-- Справа: название и значения -->
    <div class="sensor-content" @click="$emit('content-click')">
      <div class="sensor-title">
        {{ paramTitle }}
      </div>

      <div class="sensor-values" :class="{ 'no-setpoint': setValue === null }">
        <!-- Уставка (если есть) -->
        <div v-if="setValue !== null" class="sensor-set-value">
          {{ formattedValue(setValue) }}<span v-if="unit" class="unit">{{ unit }}</span>
        </div>

        <!-- Фактическое значение -->
        <div class="sensor-actual-value">
          {{ formattedValue(value) }}<span v-if="unit && value !== null" class="unit">{{ unit }}</span><span
            v-if="pending" class="sensor-pending" data-test="card-pending"> …</span>
        </div>
      </div>
      <!-- Время последнего обновления -->
      <div class="sensor-time">
        {{ timeUpdated }}
      </div>
    </div>
  </div>
</template>

<script>
import SensorIcon from '@/components/SensorIcon.vue';
import { normalizeSensorKey } from '@/utils/sensorIcons';
import { getTone } from '@/utils/tone';

// Параметры, срабатывание которых (ON) — тревога: иконка красная
const ALARM_KEYS = ['dFire', 'dLeak'];

export default {
  name: 'MainBodyValue',
  components: { SensorIcon },

  props: {
    paramTitle: { type: String, required: true },
    paramKey: { type: String, default: '' },
    roomTitle: { type: String, default: '' },   // не отображается (заголовок группы показывает комнату)
    value: { type: [Number, String], default: null },
    setValue: { type: [Number, String], default: null },
    unit: { type: String, default: '' },
    timeUpdated: { type: String, default: '' },
    isSelected: { type: Boolean, default: false },
    notificationActive: { type: Boolean, default: false },      // статус уведомления ON
    notificationConfigured: { type: Boolean, default: false },  // уведомление настроено
    alarm: { type: Boolean, default: false },                   // тревога (сводка кондиционера: нет связи, ошибка)
    // Иконка по значению: { icon?, state?, spin? } (server/paramLabels.json → icons, сводка кондиционера)
    icon: { type: Object, default: null },
    // Команда отправлена, ПЛК ещё не вернул значение — «…» после значения
    pending: { type: Boolean, default: false },
  },

  emits: ['icon-click', 'content-click'],

  computed: {
    // Тон плашки: is-warm — уставка выше факта (нагрев), is-cool — ниже (охлаждение).
    // Без уставки или при равенстве — нейтральный.
    tone() {
      return getTone(this.setValue, this.value);
    },

    // Тревога имеет приоритет: красная иконка при ON у пожара/протечки; затем цвет по значению (icon.state)
    iconState() {
      if (this.alarm) return 'alarm';
      if (ALARM_KEYS.includes(normalizeSensorKey(this.paramKey)) && this.value === 'ON') return 'alarm';
      return this.icon?.state || '';
    },
  },

  methods: {
    formattedValue(val) {
      if (val === null || val === undefined) return '—';
      if (typeof val === 'number') return val.toFixed(1);
      return val;
    },
  },
};
</script>
