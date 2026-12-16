<!-- components/AppChangePassword.vue -->
<template>
  <div>
    <div class="header-bottom">
      <TopNav />
    </div>
    <p style="width: 100%; height: 1px; background-color: var(--orange);"></p>

    <div style="padding: 0 10px 0 10px;">
      <h1>Смена пароля</h1>
      <p v-if="mustChangePassword" class="warning">
        Вы вошли с временным паролем. Чтобы продолжить работу, задайте новый пароль.
      </p>
      <form @submit.prevent="submit">
        <input
          v-model="oldPassword"
          type="password"
          placeholder="Текущий пароль"
          required
          autocomplete="current-password"
          :disabled="loading"
        />
        <input
          v-model="newPassword"
          type="password"
          placeholder="Новый пароль"
          required
          autocomplete="new-password"
          :disabled="loading"
        />
        <input
          v-model="confirmPassword"
          type="password"
          placeholder="Повторите новый пароль"
          required
          autocomplete="new-password"
          :disabled="loading"
        />
        <button type="submit" :disabled="loading">
          {{ loading ? 'Сохранение…' : 'Сменить пароль' }}
        </button>
      </form>
      <p v-if="error" class="error">{{ error }}</p>
      <button type="button" style="margin-top: 10px;" :disabled="loading" @click="logout">Выйти</button>
    </div>
  </div>
</template>

<script>
import TopNav from '@/components/TopNav.vue';
import logger from '../store/modules/logger.js';

export default {
  name: 'AppChangePassword',
  components: { TopNav },

  data() {
    return {
      oldPassword: '',
      newPassword: '',
      confirmPassword: '',
      error: '',
      loading: false,
    };
  },

  computed: {
    mustChangePassword() {
      return this.$store.getters['auth/mustChangePassword'];
    },
  },

  methods: {
    validate() {
      if (!this.oldPassword || !this.newPassword) return 'Заполните все поля';
      if (this.newPassword !== this.confirmPassword) return 'Новые пароли не совпадают';
      if (this.newPassword === this.oldPassword) return 'Новый пароль должен отличаться от текущего';
      return '';
    },

    async submit() {
      if (this.loading) return;
      this.error = this.validate();
      if (this.error) return;

      this.loading = true;
      try {
        await this.$store.dispatch('auth/changePassword', {
          oldPassword: this.oldPassword,
          newPassword: this.newPassword,
        });
        this.$store.dispatch('popup/show', { message: 'Пароль изменён', type: 'success', duration: 2000 });
        this.$router.push('/');
      } catch (err) {
        this.error = this.mapErrorToText(err);
        logger.error('[AppChangePassword] ошибка смены пароля:', err);
      } finally {
        this.loading = false;
        this.oldPassword = '';
        this.newPassword = '';
        this.confirmPassword = '';
      }
    },

    mapErrorToText(err) {
      switch (err?.code) {
        case 'BAD_PASSWORD':  return 'Текущий пароль неверен';
        case 'TIMEOUT':       return 'Сервер не отвечает. Проверьте соединение.';
        case 'NO_CONNECTION': return 'Нет соединения с сервером';
        default:              return err?.message || 'Ошибка смены пароля';
      }
    },

    async logout() {
      await this.$store.dispatch('auth/logout');
      this.$router.push('/login');
    },
  },
};
</script>

