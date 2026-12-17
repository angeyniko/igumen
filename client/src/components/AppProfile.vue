<!-- components/AppProfile.vue -->
<template>
  <div>
    <div class="header-bottom">
      <TopNav />
    </div>
    <p class="page-divider"></p>

    <div class="page-content">
      <h1>Профиль</h1>
      <p>Пользователь: {{ user }}</p>
      <div>
        <button :disabled="isLoading" @click="confirmLogout">
          {{ isLoading ? 'Выход…' : 'Выход' }}
        </button>
        <p v-if="errorMessage" class="error">{{ errorMessage }}</p>
      </div>
    </div>
  </div>
</template>

<script>
import { mapGetters } from 'vuex';
import TopNav from '@/components/TopNav.vue';
import logger from '../store/modules/logger.js';

export default {
  name: 'AppProfile',
  components: { TopNav },

  data() {
    return {
      isLoading: false,
      errorMessage: '',
    };
  },

  computed: {
    ...mapGetters(['user']),
  },

  methods: {
    confirmLogout() {
      if (window.confirm('Вы уверены, что хотите выйти?')) {
        this.handleLogout();
      }
    },

    async handleLogout() {
      this.isLoading = true;
      this.errorMessage = '';
      try {
        await this.$store.dispatch('auth/logout');
        this.$router.push('/login');
      } catch (error) {
        this.errorMessage = 'Ошибка выхода из системы';
        logger.error('[AppProfile] - handleLogout -', error);
      } finally {
        this.isLoading = false;
      }
    },
  },
};
</script>
