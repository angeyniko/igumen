// main.js
import { createApp } from 'vue';
import App from './App.vue';
import store from './store/index.js';
import router from './router/routes.js';
import logger from './store/modules/logger.js';
import '@/assets/mainStyle.css';

const app = createApp(App);
app.use(store);

// Необработанные ошибки — в журнал сервера (log/addError → post/clientLog)
app.config.errorHandler = (err, instance, info) => {
  logger.error('[main] - errorHandler -', info, err);
  store.dispatch('log/addError', { error: err, source: 'vue' });
};
window.addEventListener('unhandledrejection', (event) => {
  logger.error('[main] - unhandledrejection -', event.reason);
  store.dispatch('log/addError', { error: event.reason, source: 'promise' });
});
(async () => {
  try {
    await store.dispatch('initializeStore');

    // Поднимаем WS-соединение. При открытии сокета websocket/onConnected сам
    // восстанавливает сессию по JWT (auth/resume) — ждём его результата, чтобы
    // навигационный гард увидел актуальное состояние. Токена нет или он отклонён —
    // роутер отправит на /login.
    await store.dispatch('websocket/connect');
    await store.dispatch('websocket/whenSessionReady');
  } catch (e) {
    logger.warn('[main] - bootstrap -', e.message);
    // Сервер недоступен — монтируем приложение всё равно; WS переподключится сам
    // и восстановит сессию при первом удачном подключении (websocket/onConnected).
  } finally {
    app.use(router);
    app.mount('#app');
  }
})();
