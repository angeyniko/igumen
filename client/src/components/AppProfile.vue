<!-- components/AppProfile.vue -->
<!-- Профиль (/profile, уровень 1): текущая учётная запись, объект (dID), подключение к серверу (с уровня 2), смена и сброс пароля, выход.
     Страница внутри основного каркаса (MainView): шапка общая, заголовок — meta.title маршрута, как у «Настроек».
     Плашки — .settings-group, как в «Настройках».
     Подробные данные (имя, email, последний вход) — запрос auth/profile; пока ответа нет
     или сервер недоступен, показываются данные сессии (логин, уровень, dID). -->
<template>
  <div class="settings-page">
    <div class="settings-container">

        <!-- Учётная запись -->
        <div class="settings-group" data-test="account">
          <h3 class="settings-group-title">Учётная запись</h3>
          <dl class="profile-list">
            <div class="profile-row">
              <dt>Логин</dt>
              <dd data-test="username">{{ username }}</dd>
            </div>
            <div v-if="profile?.displayName" class="profile-row">
              <dt>Имя</dt>
              <dd data-test="display-name">{{ profile.displayName }}</dd>
            </div>
            <div v-if="profile?.email" class="profile-row">
              <dt>Email</dt>
              <dd data-test="email">{{ profile.email }}</dd>
            </div>
            <div class="profile-row">
              <dt>Уровень доступа</dt>
              <dd data-test="level">{{ levelLabel }}</dd>
            </div>
            <div v-if="profile?.lastLoginAt" class="profile-row">
              <dt>Последний вход по паролю</dt>
              <dd data-test="last-login">{{ fmt(profile.lastLoginAt) }}</dd>
            </div>
            <div v-if="profile?.createdAt" class="profile-row">
              <dt>Создана</dt>
              <dd>{{ fmt(profile.createdAt) }}</dd>
            </div>
          </dl>
          <p v-if="mustChangePassword" class="notification-hint warning" data-test="must-change">
            Пароль временный — смените его.
          </p>
          <div class="scenario-buttons profile-actions">
            <button type="button" class="scenario-button" data-test="change-password" @click="changePassword">Сменить пароль</button>
            <button
              type="button"
              class="scenario-button"
              data-test="reset-password"
              :disabled="resetBusy || noDefaultPassword"
              @click="confirmReset"
            >Сбросить пароль</button>
          </div>
          <p v-if="noDefaultPassword" class="profile-muted" data-test="no-default">
            Сброс недоступен: пароля по умолчанию нет — попросите администратора задать временный пароль.
          </p>
          <p v-else class="profile-muted" data-test="reset-hint">
            Сброс удаляет ваш пароль — останется пароль по умолчанию, выданный администратором.
          </p>
          <p v-if="resetError" class="notification-hint warning" role="alert" data-test="reset-error">{{ resetError }}</p>
          <p v-if="profileError" class="notification-hint" data-test="profile-error">
            Подробные данные не получены ({{ profileError }}) — показаны данные сессии.
          </p>
        </div>

        <!-- Объект -->
        <div class="settings-group" data-test="object">
          <h3 class="settings-group-title">Объект</h3>
          <dl class="profile-list">
            <div class="profile-row">
              <dt>dID</dt>
              <dd class="profile-mono" data-test="did">{{ profileDID || '—' }}</dd>
            </div>
            <div v-if="profile?.dataSourceName" class="profile-row">
              <dt>Название</dt>
              <dd data-test="did-name">{{ profile.dataSourceName }}</dd>
            </div>
          </dl>
        </div>

        <!-- Подключение — с уровня 2 (уровню 1 техническая информация не нужна) -->
        <div v-if="showConnection" class="settings-group" data-test="connection">
          <h3 class="settings-group-title">Подключение</h3>
          <dl class="profile-list">
            <div class="profile-row">
              <dt>Состояние</dt>
              <dd data-test="conn-status">
                <span class="profile-status" :class="connected ? 'profile-status--on' : 'profile-status--off'"></span>
                {{ connected ? 'подключено' : 'нет связи с сервером' }}
              </dd>
            </div>
            <div v-if="connected && connectedAt" class="profile-row">
              <dt>Подключено</dt>
              <dd data-test="connected-at">{{ fmt(connectedAt) }} <span class="profile-muted">({{ connectedFor }})</span></dd>
            </div>
            <div class="profile-row">
              <dt>Сервер</dt>
              <dd class="profile-mono" data-test="server">{{ serverUrl }}</dd>
            </div>
            <div v-if="expiresAt" class="profile-row">
              <dt>Сессия действует до</dt>
              <dd data-test="expires">{{ fmt(expiresAt) }} <span class="profile-muted">продлевается автоматически</span></dd>
            </div>
          </dl>
        </div>

        <div class="scenario-buttons">
          <button type="button" class="scenario-button scenario-button--danger" data-test="logout"
            :disabled="isLoading" @click="confirmLogout">
            {{ isLoading ? 'Выход…' : 'Выйти' }}
          </button>
        </div>
        <p v-if="errorMessage" class="notification-hint warning">{{ errorMessage }}</p>

      </div>
  </div>
</template>

<script>
import { mapGetters } from 'vuex';
import logger from '@/store/modules/logger';
import { formatDateTime, formatDuration } from '@/utils/timeUtils';

const LEVELS = { 1: 'просмотр', 2: 'управление', 3: 'администратор' };
const isNetworkError = (e) => e.code === 'NO_CONNECTION' || e.code === 'TIMEOUT';

export default {
  name: 'AppProfile',

  data() {
    return {
      isLoading: false,
      errorMessage: '',
      profile: null,
      profileError: '',
      now: Date.now(),
      resetBusy: false,
      resetError: '',
    };
  },

  computed: {
    ...mapGetters(['user', 'level', 'dID']),
    ...mapGetters('auth', ['mustChangePassword', 'tokenExpiresAt']),
    ...mapGetters('websocket', { connected: 'isConnected', connectedAt: 'connectedAt', serverUrl: 'serverUrl' }),

    username() {
      return this.profile?.username || this.user || '—';
    },
    levelValue() {
      return this.profile?.permissionLevel ?? this.level;
    },
    levelLabel() {
      return this.levelValue ? `${this.levelValue} — ${LEVELS[this.levelValue] || 'особый'}` : '—';
    },
    profileDID() {
      return this.profile?.dID || this.dID;
    },
    // Подключение — с уровня 2 (уровню 1 техническая информация не нужна)
    showConnection() {
      return Number(this.level) >= 2;
    },
    expiresAt() {
      return this.tokenExpiresAt;
    },
    connectedFor() {
      return formatDuration(this.now - (this.connectedAt || this.now));
    },
    // Сброс недоступен: у учётной записи нет пароля по умолчанию
    noDefaultPassword() {
      return this.profile?.hasDefaultPassword === false;
    },
  },

  watch: {
    // Связь восстановилась — данные могли устареть
    connected(v, old) {
      if (v && !old) this.loadProfile();
    },
  },

  mounted() {
    this.loadProfile();
    this.ticker = setInterval(() => { this.now = Date.now(); }, 1000);
  },

  beforeUnmount() {
    clearInterval(this.ticker);
  },

  methods: {
    fmt: formatDateTime,

    async loadProfile() {
      try {
        this.profile = await this.$store.dispatch('auth/fetchProfile');
        this.profileError = '';
      } catch (e) {
        this.profileError = isNetworkError(e) ? 'нет связи с сервером' : (e.message || 'ошибка');
        logger.warn('[AppProfile] - loadProfile -', e.code || e.message);
      }
    },

    changePassword() {
      this.$router.push('/change-password');
    },

    // Сброс своего пароля: остаётся пароль по умолчанию (выдан администратором); выход на всех устройствах
    async confirmReset() {
      if (!window.confirm(
        'Сбросить пароль? Ваш пароль будет удалён — останется пароль по умолчанию, выданный администратором. ' +
        'Вы выйдете на всех устройствах; войдите с паролем по умолчанию и задайте новый.',
      )) return;
      this.resetBusy = true;
      this.resetError = '';
      try {
        await this.$store.dispatch('auth/resetOwnPassword');
        this.$store.dispatch('popup/show', {
          message: 'Пароль сброшен. Войдите с паролем по умолчанию и задайте новый.',
          type: 'success',
          duration: 6000,
        });
        this.$router.push('/login');
      } catch (e) {
        logger.warn('[AppProfile] - resetOwnPassword -', e.code || e.message);
        this.resetError = isNetworkError(e)
          ? 'Нет связи с сервером — попробуйте позже'
          : (e.message || 'Пароль не сброшен');
      } finally {
        this.resetBusy = false;
      }
    },

    confirmLogout() {
      if (window.confirm('Вы уверены, что хотите выйти?')) this.handleLogout();
    },

    async handleLogout() {
      try {
        this.isLoading = true;
        this.errorMessage = '';
        await this.$store.dispatch('auth/logout');
        this.$router.push('/login');
      } catch (error) {
        this.errorMessage = 'Ошибка выхода из системы';
        logger.error('[AppProfile] - logout -', error);
      } finally {
        this.isLoading = false;
      }
    },
  },
};
</script>
