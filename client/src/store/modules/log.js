// store/modules/log.js
export default {
  namespaced: true,

  actions: {
    // Отправка лога напрямую в уже открытый сокет. Намеренно НЕ через
    // websocket/send: логирование не должно инициировать переподключение
    // и не должно само порождать ошибки.
    sendLogToServer({ rootState }, { type, message }) {
      try {
        const socket = rootState.websocket.socket;
        if (socket?.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({
            type,
            request: 'error',
            payload: { type, message },
          }));
        }
      } catch (error) {
        console.error('Ошибка отправки лога:', error);
      }
    },

    addError({ dispatch }, error) {
      dispatch('sendLogToServer', {
        type: 'error',
        message: error?.message || String(error),
      });
    },
  },
};
