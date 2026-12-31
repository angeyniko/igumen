// store/modules/climate.js
// Панель кондиционера (components/ClimateScreen.vue, server/docs/climate.md).
//   openId  — id открытой установки (K1) или null
//   focusRole — роль плашки, с которой открыли панель (mode, fan, power, setpoint): панель показывает
//               только этот параметр; null — вся панель (открыли с плашки температуры, связи, ошибки)
//   pending — { 'room|item': { role, point, value } }: команда отправлена, ПЛК её ещё не вернул
//
// Диагностика (уровень логов info и ниже): в консоль браузера пишутся пришедшие значения точек
// кондиционеров и раздела system (trace), отправленные команды, подтверждения и ошибки записи,
// а панель при открытии печатает снимок точек и причины блокировки (ClimateScreen.logSnapshot).
//
// Команда — post/<section> { room, item_name, item_value } (как пишет сценарий): сервер пишет в ПЛК
// и после записи рассылает значение всем окнам; затем значение приходит с каждым опросом ПЛК.
// Значение на экране — из конфигурации; ожидание снимается, когда значение совпало с отправленным,
// при ошибке записи (modbusWriteError) или через CONFIRM_TIMEOUT_MS. Если ПЛК так и не вернул
// отправленное (кондиционер не принял команду, работает автоуправление) — сообщение пользователю.
import logger from './logger';
import { pointKey, pointValue, sameValue, climatePoints, ROLE_TITLES } from '@/utils/climate';

export const CONFIRM_TIMEOUT_MS = 15000;
const timers = new Map();

function clearTimer(key) {
  clearTimeout(timers.get(key));
  timers.delete(key);
}

const initialState = () => ({ openId: null, focusRole: null, pending: {} });

export default {
  namespaced: true,
  state: initialState,

  mutations: {
    OPEN(state, { id, role }) {
      state.openId = id || null;
      state.focusRole = state.openId && role ? role : null;
    },
    CLOSE(state) {
      state.openId = null;
      state.focusRole = null;
    },
    SET_PENDING(state, { key, role, point, value }) {
      state.pending = { ...state.pending, [key]: { role, point, value } };
    },
    CLEAR_PENDING(state, key) {
      if (!state.pending[key]) return;
      const next = { ...state.pending };
      delete next[key];
      state.pending = next;
    },
    RESET(state) {
      for (const key of timers.keys()) clearTimer(key);
      Object.assign(state, initialState());
    },
  },

  actions: {
    // target — id установки ('K1') или { id, role }
    open({ commit }, target) {
      const { id, role = null } = typeof target === 'object' && target !== null ? target : { id: target };
      commit('OPEN', { id, role });
    },

    close({ commit }) {
      commit('CLOSE');
    },

    // role — роль точки (power, mode, fan, setpoint; 'control' — параметр общих настроек, store/modules/controls.js);
    // point — из config.climate; title и source — для сообщения, если ПЛК не вернул значение
    async send({ commit, dispatch, rootGetters }, { role, point, value, title = null, source = 'кондиционер' }) {
      const dID = rootGetters.dID;
      if (!dID || !point) return;
      const key = pointKey(point);
      commit('SET_PENDING', { key, role, point, value });
      clearTimer(key);
      timers.set(key, setTimeout(() => {
        timers.delete(key);
        const actual = pointValue(rootGetters['config/getConfig'](dID), point);
        commit('CLEAR_PENDING', key);
        if (!sameValue(role, actual, value)) {
          logger.warn(`[climate] - ${key}: ПЛК не подтвердил ${value} (сейчас ${actual})`);
          dispatch('popup/show', {
            message: `${title || ROLE_TITLES[role] || 'Значение'}: ${source} не подтвердил изменение, показано фактическое значение`,
            type: 'warning',
            duration: 4000,
          }, { root: true });
        }
      }, CONFIRM_TIMEOUT_MS));

      const message = {
        type: 'post',
        request: point.section,
        name: dID,
        payload: { room: point.room, item_name: point.item, item_value: value },
      };
      logger.info(`[climate] → отправка ${key} (${role}) = ${value}`, message);
      try {
        await dispatch('websocket/send', message, { root: true });
        logger.info(`[climate] - ${key} (${role}) ← ${value}`);
      } catch (error) {
        clearTimer(key);
        commit('CLEAR_PENDING', key);
        logger.error(`[climate] - ${key}: команда не отправлена:`, error.message);
        dispatch('popup/show', { message: 'Команда не отправлена: нет связи с сервером', type: 'error', duration: 3000 }, { root: true });
      }
    },

    // Ошибка записи (modbusWriteError: нет прав, недопустимое значение, ПЛК не ответил) — ожидание снимается;
    // сообщение показывает config/handleServerError
    handleWriteError({ commit }, payload = {}) {
      if (!payload.room || !payload.item_name) return;
      const key = `${payload.room}|${payload.item_name}`;
      logger.warn(`[climate] ✖ сервер отклонил запись ${key}: ${payload.code || ''} ${payload.message || ''}`);
      clearTimer(key);
      commit('CLEAR_PENDING', key);
    },

    // Диагностика: пришло значение точки кондиционера или раздела system — строка в консоль
    trace({ rootGetters }, { dID, section, room, item, value }) {
      if (!logger.isInfoEnabled()) return;
      const known = climatePoints(rootGetters['config/getConfig'](dID))[`${room}|${item}`];
      if (!known && section !== 'system') return;
      const role = known ? ` ${known.role}` : '';
      logger.info(`[climate] ← ${room}/${section}/${item}${role} = ${value}`);
    },

    // Пришло значение точки (config/handleValueUpdate): совпало с отправленным — команда подтверждена
    confirm({ state, commit, rootGetters }) {
      if (!Object.keys(state.pending).length) return;
      const config = rootGetters['config/getConfig'](rootGetters.dID);
      for (const [key, p] of Object.entries(state.pending)) {
        if (sameValue(p.role, pointValue(config, p.point), p.value)) {
          logger.info(`[climate] ✓ ПЛК подтвердил ${key} (${p.role}) = ${p.value}`);
          clearTimer(key);
          commit('CLEAR_PENDING', key);
        }
      }
    },
  },

  getters: {
    openId: (state) => state.openId,
    focusRole: (state) => state.focusRole,
    pendingOf: (state) => (point) => (point ? state.pending[pointKey(point)] || null : null),
  },
};
