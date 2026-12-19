// services/scenarioService.js
// Сценарии автоматизации: правка из приложения (docs/scenarios.md).
//
//   Vue post/scenarios ─▶ applyChange ─▶ scenarioStore (<dID>_scenarios.json)
//                                   ├─▶ response/scenarios — всем Vue этого dID с уровнем ≥ 2
//                                   └─▶ движок сценариев (scenarioEngine) разбирает их заново
'use strict';

const WebSocket = require('ws');
const logger = require('./logger.js');

const VIEW_LEVEL = 2; // как get/scenarios в REQUIRED_LEVEL

function createScenarioService({ store, wsManager, auth, onChange = () => {} }) {
  function send(ws, raw) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(raw);
    return true;
  }

  // Конфигурация сценариев — всем сессиям dID с правом её видеть (в том числе автору)
  function broadcastToVue(dID, data) {
    const raw = JSON.stringify({ type: 'response', request: 'scenarios', name: dID, payload: data });
    let sent = 0;
    for (const { clientId, connection } of wsManager.getUserConnections('VUE_connections', dID)) {
      const s = auth.getSession(clientId);
      if (!s || s.dID !== dID || s.level < VIEW_LEVEL) continue;
      try {
        if (send(connection.ws, raw)) sent++;
      } catch (e) {
        logger.logErrorMessage(`[scenarioService] - scenarios → ${clientId}: ${e.message}`);
      }
    }
    return sent;
  }

  // action: create | edit | delete | enable | settings
  async function applyChange(dID, action, configData = {}, actor = null) {
    let result;
    switch (action) {
      case 'create': result = await store.save(dID, configData, actor, { mustBeNew: true }); break;
      case 'edit': result = await store.save(dID, configData, actor, { mustExist: true }); break;
      case 'delete': result = await store.remove(dID, configData.id); break;
      case 'enable': result = await store.setEnabled(dID, configData.id, configData.enabled, actor); break;
      case 'settings': result = await store.saveSettings(dID, configData); break;
      default: {
        const e = new Error(`Неизвестное действие: ${action} (create | edit | delete | enable | settings)`);
        e.code = 'BAD_ACTION';
        throw e;
      }
    }
    broadcastToVue(dID, result.data);
    try {
      Promise.resolve(onChange(dID)).catch((e) => logger.logErrorMessage(`[scenarioService] - движок ${dID}: ${e.message}`));
    } catch (e) {
      logger.logErrorMessage(`[scenarioService] - движок ${dID}: ${e.message}`);
    }
    logger.logInfoMessage(`[scenarioService] - ${dID}: ${action} ${result.id || ''} (${actor?.username || '—'})`);
    return result;
  }

  return { applyChange, broadcastToVue };
}

let instance = null;

function get() {
  if (!instance) {
    instance = createScenarioService({
      store: require('./scenarioStore.js').createScenarioStore(),
      wsManager: require('../classes/wsManager.js'),
      auth: require('./auth.js'),
      onChange: (dID) => require('./scenarioEngine.js').get().onScenariosChanged(dID),
    });
  }
  return instance;
}

module.exports = { createScenarioService, get, VIEW_LEVEL };
