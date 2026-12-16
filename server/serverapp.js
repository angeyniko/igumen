'use strict';

require('./services/env');

const express = require('express');
const http = require('http');
const cors = require('cors');
const WebSocket = require('ws');

const logger = require('./services/logger.js');
const userStore = require('./services/userStore.js');
const auth = require('./services/auth');
const cfg = require('./services/authConfig');
const wsManager = require('./classes/wsManager.js');
const modbusManager = require('./classes/modBusTCPManager');
const modbusBridge = require('./services/modbusTCPBridge.js');
const { readFileSafely } = require('./services/configStore');
const { addMessageToQueue, processAllQueues } = require('./services/messageStore.js');
const { handleAuth, handleGet, handlePost } = require('./services/messageHandlers.js');
const { validType, validPost, checkSetpointValue, redactMessage } = require('./services/validate');

const servPORT = process.env.SERVER_PORT || 3010;
const wsRedPORT = process.env.WSR_PORT_IN || 9200;
const wsDashPORT = process.env.WSD_PORT_IN || 9202;

// ── Флаги управления потоками ─────────────────────────────────────────
const NODERED_ENABLED = String(process.env.NODERED_ENABLED ?? 'true').toLowerCase() === 'true';
const MODBUS_ENABLED  = String(process.env.MODBUS_ENABLED  ?? 'true').toLowerCase() === 'true';

const QUEUE_PROCESS_INTERVAL = 15000;
const SESSION_CLEANUP_INTERVAL = 60_000;
const FORCE_SHUTDOWN_MS = 5000;

logger.logInfoMessage(
  `[Serverapp] - потоки: VUE=ON, NodeRED=${NODERED_ENABLED ? 'ON' : 'OFF'}, ` +
  `Modbus=${MODBUS_ENABLED ? 'ON' : 'OFF'}`
);

// ── HTTP ──────────────────────────────────────────────────────────────
const app = express();
const server = http.createServer(app);
app.use(cors());
app.use(express.json());

// ── Пользователи ──────────────────────────────────────────────────────
// loadUsers() загрузит или создаст AUTH_KEY_FILE и USERS_FILE. При ошибке
// сервер продолжает работать: каждая попытка входа повторит загрузку.
userStore.loadUsers()
  .then((data) => {
    logger.logInfoMessage(
      `[Serverapp] - userStore готов: пользователей ${data.users.length}, ` +
      `источников данных ${data.datasources.length}`
    );
  })
  .catch((e) => logger.logErrorMessage(`[Serverapp] - ошибка userStore: ${e.message}`));

server.listen(servPORT, () => {
  logger.logInfoMessage(`[Serverapp] - MyHome Server is running on port ${servPORT}`);
});

// ── WebSocket-серверы ─────────────────────────────────────────────────
// Порт NodeRED работает без авторизации — это принятое решение (см. rules.md).
let WSSNodeRED = null;
if (NODERED_ENABLED) {
  WSSNodeRED = new WebSocket.Server({ port: wsRedPORT });
  logger.logInfoMessage(`[Serverapp] - NodeRED ws port: ${wsRedPORT}`);
} else {
  logger.logInfoMessage('[Serverapp] - NodeRED отключён (NODERED_ENABLED=false)');
}
const WSSDash = new WebSocket.Server({ port: wsDashPORT, host: '0.0.0.0' });
logger.logInfoMessage(`[Serverapp] - Dashboard ws port: ${wsDashPORT}`);

wsManager.startHeartbeat('VUE_connections', 180000, 370000);
if (NODERED_ENABLED) {
  wsManager.startHeartbeat('nRED_connections', 240000, 500000);
}

if (MODBUS_ENABLED) {
  modbusManager.loadFromEnv();
  modbusBridge.init({ broadcast });
  logger.logInfoMessage('[Serverapp] - Запускаем modbusBridge TCP');
} else {
  logger.logInfoMessage('[Serverapp] - Modbus отключён (MODBUS_ENABLED=false)');
}

// ── Периодические задачи ──────────────────────────────────────────────
setInterval(async () => {
  try {
    const vueStats  = wsManager.getStats('VUE_connections');
    const nredStats = wsManager.getStats('nRED_connections');
    logger.logDevMessage(
      `[Serverapp] - stats - VUE ${vueStats.activeConnections}/${vueStats.totalConnections}, ` +
      `nRED ${nredStats.activeConnections}/${nredStats.totalConnections}`
    );
    await processAllQueues();
  } catch (error) {
    logger.logErrorMessage(`[Serverapp] - processAllQueues: ${error.message}`);
  }
}, QUEUE_PROCESS_INTERVAL).unref();

setInterval(() => {
  try {
    auth.cleanupSessions();
  } catch (e) {
    logger.logErrorMessage(`[Serverapp] - cleanupSessions: ${e.message}`);
  }
}, SESSION_CLEANUP_INTERVAL).unref();

// ── NodeRED ───────────────────────────────────────────────────────────
if (NODERED_ENABLED) {
  WSSNodeRED.on('connection', (ws, req) => {
    const connectionId = wsManager.registerConnection(ws, 'nodeRED', null);
    const params = new URLSearchParams((req.url || '').replace(/^.*\?/, ''));
    logger.logInfoMessage(`[Serverapp] - WSSNodeRED - подключение ${connectionId}, id: ${params.get('id')}`);

    ws.on('message', (message) => {
      logger.logDevMessage(`[Serverapp] - WSSNodeRED RAW: ${redactMessage(message)}`);
      try {
        const checked = checkMessage(message);
        if (checked.status !== 'ok') return;
        const data = checked.data;

        const dID = data.name;
        if (dID) {
          const conn = wsManager.nRED_connections.get(connectionId);
          if (conn && !conn.dID) {
            wsManager.updateConnection('nRED_connections', connectionId, Date.now(), dID);
            logger.logInfoMessage(
              `[Serverapp] - WSSNodeRED: dID привязан из первого сообщения (${data.type}/${data.request}) → ${dID}`
            );
          }
        }

        switch (data.type) {
          case 'init':
            if (data.request === 'init_ws') {
              wsManager.updateConnection('nRED_connections', connectionId, Date.now(), data.name);
            }
            break;

          case 'post':
            addMessageToQueue(dID, data);
            broadcast(connectionId, dID, data);
            break;

          default:
            break;
        }
      } catch (error) {
        logger.logErrorMessage(`[Serverapp] - WSSNodeRED - ${error.message}`);
      }
    });

    ws.on('close', () => {
      logger.logInfoMessage('[Serverapp] - WSSNodeRED - WebSocket connection closed');
    });

    ws.on('error', (error) => {
      logger.logErrorMessage(`[Serverapp] - WSSNodeRED - WebSocket error: ${error.message}`);
    });
  });
}

// ── Dashboard (VUE) ───────────────────────────────────────────────────
WSSDash.on('connection', (ws) => {
  const connectionId = wsManager.registerConnection(ws, 'dashboard', null);
  logger.logInfoMessage(`[Serverapp] - WSSDash - новое подключение ${connectionId}`);

  ws.send(JSON.stringify({
    type: 'info',
    request: 'serverConnected',
    name: 'server',
    payload: { message: 'Проверка связи' }
  }));

  ws.on('message', async (message) => {
    logger.logDevMessage(`[Serverapp] - WSSDash - сообщение: ${redactMessage(message)}`);
    try {
      const checked = checkMessage(message);
      if (checked.status !== 'ok') return;
      const data = checked.data;
      const { type, request } = data;

      if (!cfg.DASH_ALLOWED_TYPES.includes(type)) {
        logger.logDevMessage(`[Serverapp] - WSSDash - type ${type} запрещён`);
        return;
      }

      const access = auth.checkMessageAccess(connectionId, type, request, data.name);
      if (!access.ok) {
        logger.logDevMessage(`[Serverapp] - WSSDash - доступ запрещён: ${access.code} (${type}/${request})`);
        wsManager.sendToConnection(
          'VUE_connections', connectionId,
          'error', 'accessError', data.name || 'unknown',
          { code: access.code, message: access.message, type, request }
        );
        return;
      }

      switch (type) {
        case 'auth':
          await handleAuth(connectionId, data);
          break;
        case 'get':
          await handleGet(connectionId, data);
          break;
        case 'post':
          await handleDashPost(connectionId, data);
          break;
        default:
          break;
      }
    } catch (error) {
      logger.logErrorMessage(`[Serverapp] - WSSDash - ${error.message}`);
    }
  });

  ws.on('error', (error) => {
    logger.logErrorMessage(`[Serverapp] - WSSDash - WebSocket error: ${error.message}`);
  });

  ws.on('close', () => {
    auth.clearSession(connectionId);
    logger.logInfoMessage('[Serverapp] - WSSDash - WebSocket connection closed');
  });
});

// post от Dashboard.
//  • Тег Modbus: значение проверяется по лимитам и пишется в устройство.
//    Конфиг обновится только после подтверждённой записи (modbusBridge.publish).
//  • Иначе: handlePost сохраняет изменения; при успехе сообщение пересылается
//    в NodeRED (кроме служебных запросов, например createUser).
async function handleDashPost(connectionId, data) {
  const dID = data.name;

  if (MODBUS_ENABLED && modbusBridge.isModbusItem(data)) {
    if (data.request === 'setpoints') {
      const p = data.payload || {};
      const { data: config } = await readFileSafely(dID, 'config');
      const check = checkSetpointValue(config, p.key, p.item_value ?? p.value);
      if (!check.ok) {
        wsManager.sendToConnection('VUE_connections', connectionId, 'error', 'setpointError', dID, {
          code: check.code, message: check.message,
        });
        return;
      }
    }
    modbusBridge.handleCommand(connectionId, data);
    return;
  }

  const result = await handlePost(connectionId, data);
  if (result.ok && result.forward && NODERED_ENABLED) {
    broadcast(connectionId, dID, data);
  }
}

// ── Рассылка ──────────────────────────────────────────────────────────
function broadcast(excludeClientId, dID, data, targets = null) {
  if (!targets) {
    targets = NODERED_ENABLED ? ['VUE_connections', 'nRED_connections'] : ['VUE_connections'];
  }
  const messageString = JSON.stringify({ ...data, time: new Date().toString() });

  let totalSent = 0;
  for (const targetType of targets) {
    for (const { clientId, connection } of wsManager.getUserConnections(targetType, dID)) {
      if (clientId === excludeClientId) continue;
      if (connection.ws?.readyState !== WebSocket.OPEN) continue;
      try {
        connection.ws.send(messageString);
        totalSent++;
      } catch (error) {
        logger.logErrorMessage(`[Serverapp] - broadcast - ошибка отправки ${clientId}: ${error.message}`);
      }
    }
  }
  logger.logDevMessage(`[Serverapp] - broadcast - dID ${dID}: отправлено ${totalSent}`);
  return totalSent;
}

function checkMessage(message) {
  let data;
  try {
    data = JSON.parse(message.toString('utf8'));
  } catch (error) {
    logger.logErrorMessage(`[Serverapp] - checkMessage - не JSON: ${error.message}`);
    return { status: 'error', error };
  }

  const { error } = validType(data);
  if (error) {
    logger.logErrorMessage(`[Serverapp] - checkMessage - некорректный type: ${error.message}`);
    return { status: 'error', error };
  }

  if (data.type === 'post') {
    const postCheck = validPost(data);
    if (postCheck.error) {
      logger.logErrorMessage(`[Serverapp] - checkMessage - некорректный post: ${postCheck.error.message}`);
      return { status: 'error', error: postCheck.error };
    }
  }

  return { status: 'ok', data };
}

// ── Завершение работы ─────────────────────────────────────────────────
let isShuttingDown = false;

const safeWrite = (message) => {
  try {
    process.stderr.write(message + '\n');
  } catch { /* stderr недоступен */ }
};

function closeWss(name, instance) {
  return new Promise((resolve) => {
    if (!instance) return resolve();
    instance.close((err) => {
      safeWrite(err ? `🛑 ${name}: ошибка закрытия - ${err.message}` : `✅ ${name}: закрыт`);
      resolve();
    });
  });
}

async function handleShutdown() {
  if (isShuttingDown) {
    safeWrite('ℹ️ Завершение уже начато, ожидайте...');
    return;
  }
  isShuttingDown = true;
  safeWrite('\n🛑 Получен сигнал завершения. Начинаю остановку сервера...');

  setTimeout(() => {
    safeWrite('⏱️ Принудительное завершение по таймауту');
    process.exit(1);
  }, FORCE_SHUTDOWN_MS).unref();

  try {
    wsManager.stopHeartbeat();
    if (MODBUS_ENABLED) {
      modbusBridge.stop();
      modbusManager.cleanup();
      safeWrite('✅ Modbus остановлен');
    }

    wsManager.cleanup('VUE_connections');
    if (NODERED_ENABLED) wsManager.cleanup('nRED_connections');
    safeWrite('✅ WebSocket соединения закрыты');

    await Promise.all([closeWss('WSSNodeRED', WSSNodeRED), closeWss('WSSDash', WSSDash)]);

    if (server.listening) {
      await new Promise((resolve) => server.close(() => resolve()));
      safeWrite('✅ HTTP сервер остановлен');
    }

    safeWrite('🎯 Завершение выполнено успешно.');
    process.exit(0);
  } catch (error) {
    safeWrite(`⚠️ Ошибка при завершении: ${error.message}`);
    process.exit(1);
  }
}

process.on('SIGINT', handleShutdown);
process.on('SIGTERM', handleShutdown);
