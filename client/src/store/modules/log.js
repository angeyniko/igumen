// store/modules/log.js
// Ошибки приложения → журнал сервера (post/clientLog, сервер пишет их в файл раз в 5 минут).
// Отправка — только через websocket/send, при открытом соединении и подтверждённой на нём сессии
// (иначе сервер ответил бы accessError, а это запустило бы восстановление сессии); до этого
// ошибки ждут в очереди (auth/applyLoginResponse отправит их после login/resume).
// Одинаковые сообщения подряд в течение DEDUP_MS не повторяются.
import logger from './logger';

const MAX_QUEUE = 20;
const MAX_MESSAGE = 1000;
const DEDUP_MS = 60000;

// Последнее отправленное сообщение — вне state: это служебная защита от повторов
let lastMessage = '';
let lastAt = 0;

function describeError(error) {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

export default {
  namespaced: true,

  state: () => ({
    queue: [],
  }),

  mutations: {
    ENQUEUE(state, entry) {
      state.queue.push(entry);
      if (state.queue.length > MAX_QUEUE) state.queue.splice(0, state.queue.length - MAX_QUEUE);
    },
    CLEAR_QUEUE(state) {
      state.queue = [];
    },
  },

  actions: {
    // error — что угодно (Error, строка, причина отклонённого промиса); source — откуда пришло
    addError({ commit, dispatch }, { error, source = 'vue' } = {}) {
      const message = describeError(error).slice(0, MAX_MESSAGE);
      if (!message) return;
      const now = Date.now();
      if (message === lastMessage && now - lastAt < DEDUP_MS) return;
      lastMessage = message;
      lastAt = now;
      commit('ENQUEUE', {
        level: 'error',
        source,
        message,
        route: window.location.pathname,
        version: process.env.VUE_APP_VERSION || '',
      });
      return dispatch('flush');
    },

    async flush({ state, commit, dispatch, rootGetters }) {
      if (!state.queue.length) return;
      // Сессия на сервере есть, если её подтвердили (login/resume) на текущем соединении
      const connectedAt = rootGetters['websocket/connectedAt'];
      const confirmedAt = rootGetters['auth/confirmedAt'];
      const ready = rootGetters['websocket/isConnected']
        && rootGetters['auth/isAuthenticated']
        && !rootGetters['auth/mustChangePassword']
        && Boolean(connectedAt && confirmedAt && confirmedAt >= connectedAt);
      if (!ready) return;
      const entries = state.queue.slice();
      commit('CLEAR_QUEUE');
      try {
        for (const payload of entries) {
          await dispatch('websocket/send', {
            type: 'post', request: 'clientLog', name: rootGetters.dID, payload,
          }, { root: true });
        }
      } catch (e) {
        // Журнал ошибок сам ошибок не порождает: не ушло — значит не ушло
        logger.warn('[log] - flush - ошибки не отправлены:', e.message);
      }
    },
  },
};
