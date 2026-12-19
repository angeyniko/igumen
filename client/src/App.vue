<!-- App.vue -->
<template>
  <div id="app">
    <!-- Спрайт иконок датчиков: монтируется один раз, на него ссылаются <SensorIcon> -->
    <SensorIconSprite />

    <router-view />

    <!-- Popup: состояние и таймер автозакрытия — в store/modules/popup.js -->
    <PopupMenu
      :visiblePopup="popupIsVisible"
      :message="popupMessage"
      :type="popupType"
      @close="closePopup"
    />

    <!-- Уведомления по условиям: непрочитанные — по одному, свежие первыми -->
    <NotificationPopup v-if="isAuthenticated" />

    <!-- Dropdown: рендерится поверх через Teleport -->
    <MenuDropdown
      :visibleDropdown="dropdownIsVisible"
      :items="dropdownMenuItems"
      :anchor-element="dropdownAnchorEl"
      @close="hideDropdown"
      @select="onDropdownSelect"
    />
  </div>
</template>

<script>
import logger from './store/modules/logger.js';
import { mapGetters, mapActions } from 'vuex';
import PopupMenu from '@/components/PopupMenu.vue';
import MenuDropdown from '@/components/MenuDropdown.vue';
import SensorIconSprite from '@/components/SensorIconSprite.vue';
import NotificationPopup from '@/components/NotificationPopup.vue';

// Пункты меню → маршруты
const MENU_ROUTES = {
  profile: '/profile',
  scenarios: '/scenarios',
  settings: '/preferences',
};

export default {
  name: 'App',
  components: { PopupMenu, MenuDropdown, SensorIconSprite, NotificationPopup },

  computed: {
    ...mapGetters({
      isAuthenticated: 'isAuthenticated',
      popupIsVisible: 'popup/popupIsVisible',
      popupMessage: 'popup/popupMessage',
      popupType: 'popup/popupType',
      dropdownIsVisible: 'dropdown/isVisible',
      dropdownMenuItems: 'dropdown/menuItems',
      dropdownAnchorEl: 'dropdown/anchorEl',
      mustChangePassword: 'auth/mustChangePassword',
    }),
    // Данные загружаются, когда пользователь вошёл и сменил (или оставил) временный пароль:
    // до этого сервер отклоняет запросы данных (MUST_CHANGE_PASSWORD).
    sessionReady() {
      return this.isAuthenticated && !this.mustChangePassword;
    },
  },

  watch: {
    // Срабатывает и при старте (сессия восстановлена в main.js), и при входе
    // без перезагрузки страницы, и после смены временного пароля.
    sessionReady: {
      immediate: true,
      handler(value) {
        if (value) this.initSession();
      },
    },
  },

  methods: {
    ...mapActions('popup', { hidePopup: 'hide' }),
    ...mapActions('dropdown', { hideDropdown: 'hide' }),

    closePopup() {
      this.hidePopup();
    },

    // Фоновая загрузка: ошибка не мешает остальной инициализации
    background(action, what) {
      Promise.resolve(this.$store.dispatch(action))
        .catch((e) => logger.warn(`[App] initSession – ${what}:`, e.message));
    },

    async initSession() {
      // Режимы работы — строка режимов на главном экране
      this.background('modes/request', 'режимы');
      // Свои названия параметров (накладываются на конфигурацию, когда она придёт)
      this.background('paramTitles/request', 'названия');
      try {
        await this.$store.dispatch('initializeSetpointsManager');
        await this.$store.dispatch('config/initialize');
      } catch (error) {
        logger.error('[App] initSession – ошибка инициализации:', error);
        this.$store.dispatch('popup/show', {
          message: 'Не удалось загрузить конфигурацию. Часть функций недоступна.',
          type: 'warning',
          duration: 5000,
        });
      }
    },

    async onDropdownSelect(item) {
      logger.info('[App] onDropdownSelect:', item.action);
      this.hideDropdown();

      if (item.action === 'logout') {
        await this.$store.dispatch('auth/logout');
        this.$router.push('/login');
        return;
      }
      const route = MENU_ROUTES[item.action];
      if (route) this.$router.push(route);
      else logger.warn('[App] неизвестный action меню:', item.action);
    },
  },
};
</script>
