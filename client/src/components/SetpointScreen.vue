<!-- components/SetpointScreen.vue -->
<!-- Полноэкранная панель изменения значения (уставка, часы/минуты расписания, порог и т.п.).
     Подключается в MainView.vue; сам рендерится в <body> через Teleport.
     Дуговая шкала от нижней до верхней границы: дуга до уставки — цветом тона (нагрев / охлаждение),
     точка — фактическое значение. Значение меняется кнопками −/+ (телефон), колесом, стрелками или круговым
     движением по шкале (ПК и телефон).
     Вкл/выкл (реле, освещение): кнопок −/+ нет — переключение нажатием на шкалу (или Enter / пробел). -->
<template>
  <Teleport to="body">
    <div
      v-if="visible"
      class="setpoint-screen"
      :class="[tone, { 'is-desktop': !mobile }]"
      role="dialog"
      aria-modal="true"
      :aria-label="`${roomTitle} — ${paramTitle}`"
      @wheel.prevent="onWheel"
    >
      <!-- Шапка -->
      <div class="setpoint-header">
        <div class="setpoint-titles">
          <span class="setpoint-room">{{ roomTitle }}</span>
          <span class="setpoint-param">{{ paramTitle }}</span>
        </div>
        <button
          type="button"
          class="setpoint-close"
          aria-label="Закрыть"
          @click="$emit('close')"
        >✕</button>
      </div>

      <!-- Центральный блок: дуговая шкала от нижней границы до верхней (вариант B, 31.12.2026).
           Дуга до уставки — цветом тона: нагрев оранжевый, охлаждение синий; точка — фактическое значение.
           Вкл/выкл: дуга целиком, включено — зелёная; нажатие на шкалу переключает. -->
      <div class="setpoint-center-area">
        <div
          ref="ring"
          class="setpoint-arc"
          :class="{ 'is-toggle': isBoolean, 'is-on': isBoolean && currentValue }"
          :role="isBoolean ? 'switch' : 'slider'"
          :aria-checked="isBoolean ? String(currentValue) : null"
          :aria-valuemin="isBoolean ? null : low"
          :aria-valuemax="isBoolean ? null : high"
          :aria-valuenow="isBoolean || currentValue === null ? null : currentValue"
          :aria-valuetext="isBoolean ? null : `${displayValue}${unit}`"
          :aria-label="isBoolean ? `${paramTitle}: ${displayValue}. Нажмите, чтобы переключить` : paramTitle"
          tabindex="0"
          data-test="setpoint-ring"
          @keydown.enter.prevent="onRingClick"
          @keydown.space.prevent="onRingClick"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerUp"
          @click="onRingClick"
        >
          <svg viewBox="0 0 300 300" aria-hidden="true" focusable="false">
            <circle class="setpoint-arc-track" cx="150" cy="150" r="130" :stroke-dasharray="`${ARC} ${CIRCLE}`" transform="rotate(135 150 150)" />
            <circle
              class="setpoint-arc-progress"
              cx="150" cy="150" r="130"
              :stroke-dasharray="progressDash"
              transform="rotate(135 150 150)"
              data-test="setpoint-arc"
            />
            <circle v-if="marker" class="setpoint-arc-marker" :cx="marker.x" :cy="marker.y" r="8" data-test="setpoint-marker" />
          </svg>

          <div class="setpoint-arc-center">
            <span v-if="!isBoolean" class="setpoint-arc-label">{{ paramTitle }}</span>
            <div class="setpoint-value-row">
              <span class="setpoint-value-large">{{ displayValue }}</span>
              <span v-if="unit && !isBoolean" class="setpoint-unit-large">{{ unit }}</span>
            </div>
            <div v-if="hasActual" class="setpoint-actual-small" data-test="setpoint-actual">
              <span class="setpoint-actual-label">сейчас</span>
              {{ actualText }}<span v-if="unit && !isBoolean" class="unit">{{ unit }}</span>
            </div>
          </div>

          <template v-if="!isBoolean">
            <span class="setpoint-arc-limit is-low">{{ limitText(low) }}</span>
            <span class="setpoint-arc-limit is-high">{{ limitText(high) }}</span>
          </template>
        </div>

        <!-- Кнопки −/+ только в мобильном режиме; на ПК — колесо, стрелки ↑↓ и перетаскивание по шкале -->
        <div v-if="mobile && !isBoolean" class="setpoint-steps">
          <button type="button" class="setpoint-btn minus" aria-label="Уменьшить" @click="changeValue(-1)">−</button>
          <button type="button" class="setpoint-btn plus" aria-label="Увеличить" @click="changeValue(1)">+</button>
        </div>

        <p v-if="toneCaption" class="setpoint-tone-caption" data-test="setpoint-tone">{{ toneCaption }}</p>
      </div>

      <p v-if="!mobile || isBoolean" class="setpoint-hint" data-test="setpoint-hint">
        {{ isBoolean ? 'Нажмите на круг, чтобы переключить' : 'Колесо мыши, стрелки ↑ ↓ или перетаскивание по кругу' }}
      </p>
    </div>
  </Teleport>
</template>

<script>
import { getTone } from '@/utils/tone';

const ANGLE_THRESHOLD = 20; // градусов поворота на один шаг
// Дуга шкалы: окружность r=130 в поле 300×300, видимая часть — 270° (от 135° по часовой)
const CIRCLE = 2 * Math.PI * 130;
const ARC = CIRCLE * 0.75;
const WHEEL_THRESHOLD = 50; // накопленный deltaY на один шаг (один «щелчок» колеса ≈ 100)

// Значение приходит из store/сервера в разном виде: число, boolean, 'ON'/'OFF', числовая строка
function normalizeValue(raw) {
  if (typeof raw === 'boolean' || typeof raw === 'number') return raw;
  if (raw === 'ON') return true;
  if (raw === 'OFF') return false;
  if (typeof raw === 'string' && raw.trim() !== '' && !Number.isNaN(Number(raw))) return Number(raw);
  return null;
}

function decimalsOf(step) {
  const part = String(step).split('.')[1];
  return part ? Math.min(part.length, 4) : 0;
}

export default {
  name: 'SetpointScreen',
  emits: ['close', 'update-value'],

  props: {
    visible: { type: Boolean, default: true },
    // true — мобильный режим (кнопки −/+, свайп); false — ПК (колесо, стрелки, перетаскивание)
    mobile: { type: Boolean, default: true },
    roomTitle: { type: String, default: '' },
    paramTitle: { type: String, default: '' },
    setPoint: { type: [Number, Boolean, String], default: null },
    actualValue: { type: [Number, String, Boolean], default: null },
    unit: { type: String, default: '' },
    // null/undefined (лимиты ещё не рассчитаны) → значения по умолчанию, см. computed
    limHigh: { type: Number, default: null },
    limLow: { type: Number, default: null },
    limStep: { type: Number, default: null },
  },

  data() {
    return {
      ARC: ARC.toFixed(1),
      CIRCLE: CIRCLE.toFixed(1),
      currentValue: normalizeValue(this.setPoint),
      isDragging: false,
      lastAngle: 0,
      accumulatedAngle: 0,
      wheelAccumulator: 0,
      centerX: 0,
      centerY: 0,
    };
  },

  computed: {
    // Лимиты с защитой: null раньше превращался в 0 и «схлопывал» диапазон
    high() { return Number.isFinite(this.limHigh) ? this.limHigh : 100; },
    low()  { return Number.isFinite(this.limLow) ? this.limLow : 0; },
    step() { return this.limStep > 0 ? this.limStep : 1; },

    // Тон как на плашке: уставка выше факта — жёлтый, ниже — синий
    tone() {
      return getTone(this.currentValue, this.actualValue);
    },

    isBoolean() {
      return typeof this.currentValue === 'boolean';
    },

    // Доля шкалы для значения (0…1)
    fraction() {
      return (v) => {
        const span = this.high - this.low;
        if (!(span > 0) || !Number.isFinite(Number(v))) return 0;
        return Math.min(1, Math.max(0, (Number(v) - this.low) / span));
      };
    },
    // Дуга до уставки; вкл/выкл — вся дуга (цвет — включено / выключено)
    progressDash() {
      const f = this.isBoolean ? 1 : (this.currentValue === null ? 0 : this.fraction(this.currentValue));
      return `${(f * ARC).toFixed(1)} ${CIRCLE.toFixed(1)}`;
    },
    // Точка фактического значения на шкале (только число)
    marker() {
      if (this.isBoolean) return null;
      const v = normalizeValue(this.actualValue);
      if (typeof v !== 'number') return null;
      const a = ((135 + this.fraction(v) * 270) * Math.PI) / 180;
      return { x: (150 + 130 * Math.cos(a)).toFixed(1), y: (150 + 130 * Math.sin(a)).toFixed(1) };
    },
    // Подпись под шкалой — для температуры: нагрев, охлаждение или уставка достигнута
    toneCaption() {
      if (this.isBoolean || !String(this.unit).includes('°')) return '';
      const v = normalizeValue(this.actualValue);
      if (typeof v !== 'number' || this.currentValue === null) return '';
      if (this.tone === 'is-warm') return 'Нагрев до уставки';
      if (this.tone === 'is-cool') return 'Охлаждение до уставки';
      return 'Уставка достигнута';
    },
    hasActual() {
      return this.actualValue !== null && this.actualValue !== undefined && this.actualValue !== '';
    },
    // Фактическое значение: у вкл/выкл — ON/OFF (приходит и как true/false, и как 'ON'/'OFF')
    actualText() {
      const v = normalizeValue(this.actualValue);
      if (typeof v === 'boolean') return v ? 'ON' : 'OFF';
      return this.actualValue;
    },
    displayValue() {
      if (this.currentValue === null) return '—';
      if (this.isBoolean) return this.currentValue ? 'ON' : 'OFF';
      return Number(this.currentValue).toFixed(decimalsOf(this.step));
    },
  },

  watch: {
    // Родитель — источник истины (в том числе при откате неудачной отправки)
    setPoint(newVal) {
      this.currentValue = normalizeValue(newVal);
    },
    // Пока экран открыт, страница под ним не прокручивается — и полоса прокрутки окна не видна
    visible: {
      immediate: true,
      handler(open) { document.documentElement.classList.toggle('is-modal-open', !!open); },
    },
  },

  mounted() {
    window.addEventListener('keydown', this.onKeydown);
  },

  beforeUnmount() {
    window.removeEventListener('keydown', this.onKeydown);
    document.documentElement.classList.remove('is-modal-open');
  },

  methods: {
    onKeydown(event) {
      switch (event.key) {
        case 'Escape':
          this.$emit('close');
          break;
        case 'ArrowUp':
        case 'ArrowRight':
          event.preventDefault();
          this.changeValue(1);
          break;
        case 'ArrowDown':
        case 'ArrowLeft':
          event.preventDefault();
          this.changeValue(-1);
          break;
        default:
      }
    },

    // Колесо мыши / трекпад: накапливаем delta, чтобы трекпад не «улетал» за один жест
    onWheel(event) {
      let delta = event.deltaY;
      if (event.deltaMode === 1) delta *= 33;       // строки → пиксели (Firefox)
      else if (event.deltaMode === 2) delta *= 100; // страницы
      this.wheelAccumulator += delta;

      while (this.wheelAccumulator <= -WHEEL_THRESHOLD) { // прокрутка вверх → больше
        this.changeValue(1);
        this.wheelAccumulator += WHEEL_THRESHOLD;
      }
      while (this.wheelAccumulator >= WHEEL_THRESHOLD) {
        this.changeValue(-1);
        this.wheelAccumulator -= WHEEL_THRESHOLD;
      }
    },

    // Подпись границы шкалы: 16 °C → «16°»
    limitText(v) {
      return `${Number(v).toFixed(decimalsOf(this.step))}${String(this.unit).includes('°') ? '°' : ''}`;
    },

    // Нажатие на шкалу: переключает булево значение
    onRingClick() {
      if (this.isBoolean) this.changeValue(1);
    },

    changeValue(direction) {
      if (this.isBoolean) {
        this.currentValue = !this.currentValue;
        this.$emit('update-value', this.currentValue);
        return;
      }
      if (this.currentValue === null) return;

      let val = Number(this.currentValue) + this.step * direction;
      if (val > this.high) val = this.high;
      if (val < this.low) val = this.low;
      val = Number(val.toFixed(decimalsOf(this.step)));

      if (val === this.currentValue) return; // упёрлись в границу — не шлём лишнее
      this.currentValue = val;
      this.$emit('update-value', val);
    },

    // ── Круговой свайп ──────────────────────────────────────────────
    // Центр кольца считается при КАЖДОМ касании. Раньше он вычислялся только в watcher
    // на `visible`, но компонент создаётся уже с visible=true — watcher не срабатывал,
    // центр оставался (0, 0), и угол считался относительно угла экрана.
    updateCenter() {
      const el = this.$refs.ring;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      this.centerX = rect.left + rect.width / 2;
      this.centerY = rect.top + rect.height / 2;
    },

    onPointerDown(event) {
      if (this.isBoolean) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      this.updateCenter();
      this.isDragging = true;
      this.accumulatedAngle = 0;
      this.lastAngle = this.getAngle(event);
      // Курсор может выйти за кольцо — продолжаем получать события
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* не критично */ }
    },

    onPointerMove(event) {
      if (!this.isDragging) return;

      const currentAngle = this.getAngle(event);
      let delta = currentAngle - this.lastAngle;

      // переход через границу 180 / −180
      if (delta > 180) delta -= 360;
      if (delta < -180) delta += 360;

      this.accumulatedAngle += delta;
      this.lastAngle = currentAngle;

      while (this.accumulatedAngle >= ANGLE_THRESHOLD) {
        this.changeValue(1);
        this.accumulatedAngle -= ANGLE_THRESHOLD;
      }
      while (this.accumulatedAngle <= -ANGLE_THRESHOLD) {
        this.changeValue(-1);
        this.accumulatedAngle += ANGLE_THRESHOLD;
      }
    },

    onPointerUp() {
      this.isDragging = false;
    },

    getAngle(point) {
      return Math.atan2(point.clientY - this.centerY, point.clientX - this.centerX) * (180 / Math.PI);
    },
  },
};
</script>
