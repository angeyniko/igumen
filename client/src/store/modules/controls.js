// store/modules/controls.js
// Окно изменения параметра «Общих настроек» (components/ControlScreen.vue): сезон пользователя,
// работа при аварии, работа системы (управление с ПЛК), автоуправление.
// Какие параметры можно менять и с какого уровня — config.controls (сервер собирает по карте Modbus).
//   target — { room, section, item, title, level, type, options } открытого параметра или null
// Отправка, ожидание подтверждения от ПЛК и ошибки записи — общие с панелью кондиционера
// (climate/send, climate/confirm, climate/handleWriteError): ключ ожидания — 'room|item'.
const initialState = () => ({ target: null });

export default {
  namespaced: true,
  state: initialState,

  mutations: {
    OPEN(state, target) {
      state.target = target && target.room && target.item ? { ...target } : null;
    },
    CLOSE(state) {
      state.target = null;
    },
    RESET(state) {
      Object.assign(state, initialState());
    },
  },

  actions: {
    open({ commit }, target) {
      commit('OPEN', target);
    },
    close({ commit }) {
      commit('CLOSE');
    },
    // value — код варианта (0/1 для вкл/выкл); подтверждение — когда ПЛК вернёт это значение
    send({ state, dispatch }, value) {
      const t = state.target;
      if (!t) return Promise.resolve();
      return dispatch('climate/send', {
        role: 'control',
        point: { room: t.room, section: t.section, item: t.item },
        value,
        title: t.title,
        source: 'ПЛК',
      }, { root: true });
    },
  },

  getters: {
    target: (state) => state.target,
  },
};
