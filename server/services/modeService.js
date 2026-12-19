// services/modeService.js
// Режимы работы объекта (docs/modes.md): правка из приложения или консоли.
//
//   Vue post/modes ─▶ change ─▶ modeStore (<dID>_modes.json)
//                          ├─▶ response/modes — всем Vue этого dID (видят все уровни)
//                          └─▶ onChange — notificationService и движок сценариев
//                               перепроверяют условия «режим» сразу, не дожидаясь таймера
'use strict';

const WebSocket = require('ws');
const logger = require('./logger.js');
const modes = require('./modeStore.js');

const SOURCE_TEXT = { app: 'приложение', cli: 'консоль', default: 'по умолчанию' };

function createModeService({ store, wsManager, auth, onChange = () => {} }) {
  function send(ws, raw) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(raw);
    return true;
  }

  // Клиенту — без длинного журнала: состояние и 10 последних изменений
  const publicState = (state) => ({ ...state, history: (state.history || []).slice(0, 10) });

  function broadcastToVue(dID, state) {
    const raw = JSON.stringify({ type: 'response', request: 'modes', name: dID, payload: publicState(state) });
    let sent = 0;
    for (const { clientId, connection } of wsManager.getUserConnections('VUE_connections', dID)) {
      const s = auth.getSession(clientId);
      if (!s || s.dID !== dID) continue;
      try {
        if (send(connection.ws, raw)) sent++;
      } catch (e) {
        logger.logErrorMessage(`[modeService] - modes → ${clientId}: ${e.message}`);
      }
    }
    return sent;
  }

  async function getState(dID) {
    return publicState(await store.get(dID));
  }

  // Включённые режимы dID (для служб сервера)
  async function getActive(dID) {
    return (await store.get(dID)).active;
  }

  // request: { mode, on } | { active }; source: app | cli
  async function change(dID, request, actor = null, source = 'app') {
    const { state, changed, off } = await store.change(dID, request, actor, source);
    if (!changed) return { state: publicState(state), changed, delivered: 0 };
    const delivered = broadcastToVue(dID, state);
    try {
      Promise.resolve(onChange(dID, state)).catch((e) => logger.logErrorMessage(`[modeService] - onChange ${dID}: ${e.message}`));
    } catch (e) {
      logger.logErrorMessage(`[modeService] - onChange ${dID}: ${e.message}`);
    }
    const text = modes.describeChange({ ...request, off }, state.active);
    logger.logInfoMessage(
      `[modeService] - ${dID}: ${text}; активны: ${state.active.join(', ') || '—'} ` +
      `(${actor?.username || '—'}, ${SOURCE_TEXT[source] || source})`
    );
    return { state: publicState(state), changed, delivered };
  }

  return { getState, getActive, change, broadcastToVue };
}

let instance = null;

function get() {
  if (!instance) {
    instance = createModeService({
      store: modes.createModeStore(),
      wsManager: require('../classes/wsManager.js'),
      auth: require('./auth.js'),
      onChange: async (dID, state) => {
        require('./scenarioEngine.js').get().onModes(dID, state.active);
        const nc = require('./notifyConfig.js');
        if (nc.NOTIFICATION_ENABLED) await require('./notificationService.js').get().checkDID(dID);
      },
    });
  }
  return instance;
}

module.exports = { createModeService, get };
