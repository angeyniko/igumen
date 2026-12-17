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
      @close="hidePopup"
    />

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

export default {
  name: 'App',
  components: { PopupMenu, MenuDropdown, SensorIconSprite },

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
    // Данные загружаются, когда пользователь вошёл и сменил временный пароль:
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

    async initSession() {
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

      // Режим устройства: deviceMode:auto | deviceMode:mobile | deviceMode:desktop
      if (typeof item.action === 'string' && item.action.startsWith('deviceMode:')) {
        await this.$store.dispatch('config/setDeviceMode', item.action.split(':')[1]);
        return;
      }

      switch (item.action) {
        case 'profile':
          this.$router.push('/profile');
          break;
        case 'logout':
          await this.$store.dispatch('auth/logout');
          this.$router.push('/login');
          break;
        case 'toggleMobile':
          await this.$store.dispatch('config/toggleMobileMode');
          break;
        default:
          logger.warn('[App] неизвестный action меню:', item.action);
      }
    },
  },
};
</script>
