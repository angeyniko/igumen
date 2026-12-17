// main.js
import { createApp } from 'vue';
import App from './App.vue';
import store from './store/index.js';
import router from './router/routes.js';
import logger from './store/modules/logger.js';
import '@/assets/mainStyle.css';

const app = createApp(App);
app.use(store);

// Необработанные ошибки — в журнал (log/addError отправляет их на сервер)
app.config.errorHandler = (err, instance, info) => {
  logger.error('[main] - errorHandler -', info, err);
  store.dispatch('log/addError', err);
};
window.addEventListener('unhandledrejection', (event) => {
  logger.error('[main] - unhandledrejection -', event.reason);
  store.dispatch('log/addError', event.reason);
});
(async () => {
  try {
    await store.dispatch('initializeStore');

    // Пробуем поднять WS-соединение и восстановить сессию по JWT.
    // Если токена нет или он недействителен — resume вернёт null,
    // и роутер отправит на /login через navigation guard.
    await store.dispatch('websocket/connect');
    if (store.state.auth.token) {
      await store.dispatch('auth/resume');
    }
  } catch (e) {
    logger.warn('[main] - bootstrap -', e.message);
    // Сервер недоступен — монтируем приложение всё равно;
    // WS переподключится сам, роутер отправит на /login.
  } finally {
    app.use(router);
    app.mount('#app');
  }
})();
