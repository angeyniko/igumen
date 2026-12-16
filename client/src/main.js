// main.js
import { createApp } from 'vue';
import App from './App.vue';
import store from './store/index.js';
import router from './router/routes.js';
import '@/assets/mainStyle.css';

const app = createApp(App);
app.use(store);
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
    console.warn('[MAIN] bootstrap:', e.message);
    // Сервер недоступен — монтируем приложение всё равно;
    // WS переподключится сам, роутер отправит на /login.
  } finally {
    app.use(router);
    app.mount('#app');
  }
})();
