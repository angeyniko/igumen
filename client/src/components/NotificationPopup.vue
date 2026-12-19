<!-- components/NotificationPopup.vue -->
<!-- Окно уведомлений: активные (ON) непрочитанные уведомления, по одному, начиная
     с самого свежего. Закрыть может только пользователь — флаг «прочитано» = ON
     (notifications/markRead), затем показывается следующее. Подключается в App.vue. -->
<template>
  <div v-if="current" class="popup-overlay notification-popup" @click.self="close" @keydown.esc="close">
    <div class="popup-content popup-error" role="alertdialog" aria-live="assertive" :aria-label="title">
      <div class="popup-header">
        <span class="popup-title">{{ title }}</span>
        <span v-if="unread.length > 1" class="notification-popup-count">1 из {{ unread.length }}</span>
        <button class="popup-close" aria-label="Закрыть" @click="close">×</button>
      </div>
      <div class="popup-message">
        <p v-if="current.message" class="notification-popup-message" data-test="popup-message">{{ current.message }}</p>
        <p class="notification-popup-text">{{ current.text || place }}</p>
        <p class="notification-popup-time">{{ time }}</p>
      </div>
      <div class="popup-footer">
        <button ref="closeBtn" class="popup-ok-button" data-test="close" @click="close">Закрыть</button>
      </div>
    </div>
  </div>
</template>

<script>
import { mapGetters } from 'vuex';

export default {
  name: 'NotificationPopup',

  computed: {
    ...mapGetters('notifications', ['unread']),

    current() {
      return this.unread[0] || null;
    },
    title() {
      const item = this.current?.item;
      return item ? `Уведомление: ${item.title || item.item}` : 'Уведомление';
    },
    place() {
      const item = this.current?.item;
      return item ? [item.roomTitle || item.group, item.title].filter(Boolean).join(' · ') : '';
    },
    time() {
      if (!this.current?.since) return '';
      return new Date(this.current.since).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' });
    },
  },

  watch: {
    // Показано новое уведомление — фокус на «Закрыть» (Esc и Enter работают сразу)
    'current.eventId': {
      immediate: true,
      handler() {
        if (!this.current) return;
        this.$nextTick(() => this.$refs.closeBtn?.focus());
      },
    },
  },

  methods: {
    close() {
      if (this.current) this.$store.dispatch('notifications/markRead', this.current.id);
    },
  },
};
</script>
