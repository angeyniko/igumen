// services/commandGateway.js
// Единый механизм выполнения команды изменения (post от приложения или от движка сценариев):
//
//   execute({ dID, message, clientId? })
//     ├─ уставка: значение проверяется по init.limits <dID>.json (checkSetpointValue)
//     ├─ команда тега Modbus TCP / RTU → мост пишет в устройство, после подтверждения сохраняет
//     │   значение в config-файл и рассылает его (handleCommand + onResult)
//     │   Мост получает уровень автора (getLevel; у сценария — null): у тега карты бывает свой level
//     └─ иначе → handlePost (запись в config-файл) и, если запрос можно пересылать (forward),
//        рассылка post остальным клиентам dID (Vue и, если включён, NodeRED — получателей выбирает broadcast)
//   → Promise<{ ok, via: 'modbus' | 'modbus-rtu' | 'config', value?, error?, code? }>
//
// clientId — соединение Vue, от которого пришла команда (ему ответы и ошибки, broadcast его
// пропускает); у движка сценариев соединения нет — null: изменение получают все клиенты dID.
// onCommand(dID, message, clientId) — до выполнения (движок сценариев отмечает ручное управление).
'use strict';

const logger = require('./logger.js');
const { checkSetpointValue } = require('./validate');

const BRIDGE_TIMEOUT_MS = 10000;
const BRIDGE_REQUESTS = new Set(['setpoints', 'system', 'sensors']);

function createCommandGateway({
  handlePost,
  broadcast,
  bridges = [],
  readConfig = async () => ({}),
  sendError = () => {},
  onCommand = () => {},
  getLevel = () => null,
  timeoutMs = BRIDGE_TIMEOUT_MS,
}) {
  // Мост, взявший команду: ждём подтверждения устройства (не дольше timeoutMs)
  function tryBridges(clientId, message) {
    for (const bridge of bridges) {
      if (!bridge.enabled()) continue;
      let resolve;
      const result = new Promise((r) => { resolve = r; });
      let handled = false;
      try {
        handled = bridge.handleCommand(clientId, message, {
          onResult: resolve,
          level: clientId ? getLevel(clientId) : null,
        });
      } catch (e) {
        logger.logErrorMessage(`[commandGateway] - ${bridge.name}: ${e.message}`);
      }
      if (!handled) continue;
      let timer;
      const timeout = new Promise((r) => {
        timer = setTimeout(() => r({ ok: false, error: 'Устройство не ответило', code: 'TIMEOUT' }), timeoutMs);
        timer.unref?.();
      });
      return Promise.race([result, timeout])
        .finally(() => clearTimeout(timer))
        .then((r) => ({ ...r, via: bridge.name }));
    }
    return null;
  }

  // Уставка вне лимитов в устройство не уходит
  async function checkSetpoint(dID, message, clientId) {
    const p = message.payload || {};
    const config = (await readConfig(dID)) || {};
    const check = checkSetpointValue(config, p.key, p.item_value ?? p.value);
    if (check.ok) return null;
    sendError(clientId, dID, 'setpointError', { code: check.code, message: check.message });
    return { ok: false, error: check.message, code: check.code, via: 'config' };
  }

  async function execute({ dID, message, clientId = null }) {
    try {
      onCommand(dID, message, clientId);
    } catch (e) {
      logger.logErrorMessage(`[commandGateway] - onCommand: ${e.message}`);
    }

    if (BRIDGE_REQUESTS.has(message.request)) {
      if (message.request === 'setpoints') {
        const rejected = await checkSetpoint(dID, message, clientId);
        if (rejected) return rejected;
      }
      const viaBridge = tryBridges(clientId, message);
      if (viaBridge) return viaBridge;
    }

    const result = (await handlePost(clientId, message)) || { ok: false };
    if (result.ok && result.forward) {
      try {
        broadcast(clientId, dID, message);
      } catch (e) {
        logger.logErrorMessage(`[commandGateway] - рассылка post: ${e.message}`);
      }
    }
    return { ok: Boolean(result.ok), error: result.error, code: result.code, via: 'config' };
  }

  return { execute };
}

module.exports = { createCommandGateway, BRIDGE_TIMEOUT_MS };
