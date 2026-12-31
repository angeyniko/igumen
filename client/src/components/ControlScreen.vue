<!-- components/ControlScreen.vue -->
<!-- Изменение параметра «Общих настроек»: сезон пользователя, работа при аварии, работа системы
     (управление с ПЛК), автоуправление. Открывается нажатием на плашку параметра из config.controls
     (MainBody → controls/open), если вариантов больше двух или не хватает уровня: параметры с двумя
     состояниями переключаются нажатием на плашку (MainBody._toggleCommand); рендерится в <body>.
     Варианты — подписи значений из server/paramLabels.json (0 — Лето, 1 — Зима); подписей нет — Выключено/Включено.
     Значение на экране — то, что вернул ПЛК; отправленное, пока ПЛК его не вернул, отмечено «…»
     (ожидание общее с панелью кондиционера, store/modules/climate.js).
     Менять можно с уровня config.controls[...].level (сейчас 3), иначе — только просмотр. -->
<template>
  <Teleport to="body">
    <div
      v-if="target"
      ref="panel"
      tabindex="-1"
      class="setpoint-screen notification-screen climate-screen"
      role="dialog"
      aria-modal="true"
      :aria-label="target.title"
      data-test="control-screen"
      @keydown.esc="close"
    >
      <div class="setpoint-header">
        <div class="setpoint-titles">
          <span class="setpoint-room">Общие настройки</span>
          <span class="setpoint-param">{{ target.title }}</span>
        </div>
        <button type="button" class="setpoint-close" aria-label="Закрыть" @click="close">✕</button>
      </div>

      <div class="notification-body">
        <section class="notification-section">
          <div class="notification-chips">
            <button
              v-for="o in options"
              :key="o.value"
              type="button"
              class="notification-chip"
              :class="{ active: isSelected(o.value) }"
              :aria-pressed="String(isSelected(o.value))"
              :disabled="!canEdit"
              :data-test="`control-option-${o.value}`"
              @click="send(o.value)"
            >{{ o.label }}</button>
          </div>
          <p v-if="pending" class="notification-hint climate-pending" data-test="control-pending">Ожидание подтверждения от ПЛК…</p>
          <p v-if="!canEdit" class="notification-hint" data-test="control-level-hint">
            Изменение доступно пользователям с уровнем {{ needLevel }} и выше.
          </p>
        </section>
      </div>
    </div>
  </Teleport>
</template>

<script>
import { mapGetters } from 'vuex';
import { pointValue, sameValue } from '@/utils/climate';

// Подписи по умолчанию для параметра вкл/выкл
const BOOL_OPTIONS = [{ value: 0, label: 'Выключено' }, { value: 1, label: 'Включено' }];

// Код значения: ПЛК присылает 1/0, true/false или 'ON'/'OFF'
function code(value) {
  if (value === true || value === 'ON') return 1;
  if (value === false || value === 'OFF') return 0;
  return value;
}

export default {
  name: 'ControlScreen',

  computed: {
    ...mapGetters(['dID', 'level']),
    ...mapGetters('controls', ['target']),
    ...mapGetters('climate', ['pendingOf']),
    ...mapGetters('config', ['getConfig']),

    point() {
      const t = this.target;
      return t ? { room: t.room, section: t.section, item: t.item } : null;
    },
    options() {
      return this.target?.options?.length ? this.target.options : BOOL_OPTIONS;
    },
    value() {
      return code(pointValue(this.getConfig(this.dID), this.point));
    },
    // Отправленное (пока ПЛК не вернул) или фактическое
    shown() {
      const p = this.pendingOf(this.point);
      return p ? p.value : this.value;
    },
    pending() {
      const p = this.pendingOf(this.point);
      return Boolean(p) && !sameValue('control', this.value, p.value);
    },
    needLevel() {
      return Number(this.target?.level) || 1;
    },
    canEdit() {
      return (Number(this.level) || 0) >= this.needLevel;
    },
  },

  watch: {
    target(t) {
      if (t) this.$nextTick(() => this.$refs.panel?.focus());
    },
  },

  methods: {
    isSelected(optionValue) {
      return sameValue('control', this.shown, optionValue);
    },
    send(optionValue) {
      if (!this.canEdit || this.isSelected(optionValue)) return;
      this.$store.dispatch('controls/send', optionValue);
    },
    close() {
      this.$store.dispatch('controls/close');
    },
  },
};
</script>
