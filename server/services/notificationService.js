// services/notificationService.js
// Служба уведомлений: с интервалом NOTIFICATION_CHECK_INTERVAL_MS проверяет условия уведомлений
// каждого dID и при изменении состояния создаёт событие (ON) или сброс (OFF).
//
//   <dID>_notification.json ──┐
//   <dID>.json (значения)  ───┼─▶ checkDID ─▶ activate / reset ─▶ <dID>_notification_status.json
//   <dID>_modes.json       ───┘                 │
//                                               └─▶ post/notificationEvent всем Vue этого dID
//
// Уведомление ON, если параметр под контролем (интервал суток И период календаря И режимы работы)
// и условие выполняется. Иначе — OFF: вне окна контроля активное уведомление тоже сбрасывается.
// Статус ON держится до сброса: повторного события, пока условие выполняется, нет.
// Подробно — docs/notifications.md.
'use strict';

const crypto = require('crypto');
const WebSocket = require('ws');
const logger = require('./logger.js');
const nc = require('./notifyConfig.js');
const rules = require('./notificationRules.js');

function createNotificationService({
  store,
  readConfig,                 // async (dID) => объект <dID>.json
  wsManager,
  auth,
  getModes = async () => [],  // async (dID) => включённые режимы работы ['home', …]
  config = nc,
  now = Date.now,
  uuid = () => crypto.randomUUID(),
}) {
  let timer = null;
  let running = false;
  const chains = new Map(); // dID -> Promise: проверки и правки одного dID по очереди

  // ── Веб: всем открытым соединениям Vue пользователей этого dID ──────
  function sendToDID(dID, type, request, payload) {
    const raw = JSON.stringify({ type, request, name: dID, payload });
    let sent = 0;
    for (const { clientId, connection } of wsManager.getUserConnections('VUE_connections', dID)) {
      const session = auth.getSession(clientId);
      if (!session || session.dID !== dID) continue;
      if (!connection.ws || connection.ws.readyState !== WebSocket.OPEN) continue;
      try {
        connection.ws.send(raw);
        sent++;
      } catch (e) {
        logger.logErrorMessage(`[notificationService] - send ${request} → ${clientId}: ${e.message}`);
      }
    }
    return sent;
  }

  // Конфигурация уведомлений изменилась — всем клиентам dID, в том числе автору правки
  function broadcastConfig(dID, items) {
    return sendToDID(dID, 'response', 'notification', items);
  }

  function eventPayload(item, entry, extra = {}) {
    return {
      id: item.id,
      eventId: entry.eventId || null,
      status: entry.status,
      time: entry.since,
      group: item.group,
      room: item.room,
      roomTitle: item.roomTitle,
      section: item.section,
      item: item.item,
      title: item.title,
      unit: item.unit,
      condition: item.condition,
      value: entry.value ?? null,
      message: entry.message || '',
      ...extra,
    };
  }

  // ── Событие ON ──────────────────────────────────────────────────────
  function activate(dID, item, value, outbox) {
    const since = new Date(now()).toISOString();
    const text = rules.describe(item, { status: 'ON', value });
    // text — чтобы клиент, открытый позже, показал непрочитанное без конфигурации;
    // message — своё сообщение пользователя: окно уведомления показывает его первой строкой
    const entry = { status: 'ON', read: 'OFF', eventId: uuid(), since, value, text, message: item.message || '' };
    outbox.push(() => deliver(dID, item, entry, text));
    return entry;
  }

  // ── Сброс (OFF) ─────────────────────────────────────────────────────
  function reset(dID, item, prev, { value, reason }, outbox) {
    const text = rules.describe(item, { status: 'OFF', value, reason });
    const entry = {
      status: 'OFF', read: 'OFF', eventId: prev.eventId || null, since: new Date(now()).toISOString(), text,
    };
    outbox.push(() => deliver(dID, item, { ...entry, value }, text, { reason }));
    return entry;
  }

  function deliver(dID, item, entry, text, extra = {}) {
    const payload = eventPayload(item, entry, { text, ...extra });
    const sent = sendToDID(dID, 'post', 'notificationEvent', payload);
    logger.logInfoMessage(
      `[notificationService] - ${dID}/${item.id} ${entry.status}${extra.reason ? ` (${extra.reason})` : ''}: окон ${sent}`
    );
  }

  // ── Проверка одного dID ─────────────────────────────────────────────
  async function evaluate(dID) {
    const items = (await store.list(dID)) || {};
    const status = (await store.readStatus(dID)) || {};
    if (Object.keys(items).length === 0 && Object.keys(status).length === 0) return { changed: 0 };

    let values = {};
    try {
      values = (await readConfig(dID)) || {};
    } catch (e) {
      logger.logErrorMessage(`[notificationService] - значения ${dID}: ${e.message}`);
    }

    // Режимы нужны, только если хоть одно уведомление от них зависит
    let modes = [];
    if (Object.values(items).some((it) => it.modes?.length)) {
      try {
        modes = (await getModes(dID)) || [];
      } catch (e) {
        logger.logErrorMessage(`[notificationService] - режимы ${dID}: ${e.message}`);
      }
    }

    const t = now();
    const next = { ...status };
    const outbox = []; // события рассылаются после записи статуса
    let changed = 0;

    for (const item of Object.values(items)) {
      const raw = values[item.room]?.[item.section]?.[item.item]?.value;
      const inWindow = rules.isMonitored(item, t);
      const inModes = rules.modesMatch(item, modes);
      const monitored = inWindow && inModes;
      const met = monitored && rules.checkCondition(item.condition, raw);
      const active = status[item.id]?.status === 'ON';
      const value = rules.normalizeValue(raw);

      if (met && !active) {
        next[item.id] = activate(dID, item, value, outbox);
        changed++;
      } else if (!met && active) {
        next[item.id] = reset(dID, item, status[item.id], { value, reason: !inWindow ? 'window' : (!inModes ? 'mode' : 'condition') }, outbox);
        changed++;
      }
    }

    // Уведомление удалено из конфигурации: активное — сбросить, запись статуса убрать
    for (const [id, entry] of Object.entries(status)) {
      if (items[id]) continue;
      if (entry.status === 'ON') {
        const [room, section, item] = id.split(':');
        reset(dID, { id, room, section, item, condition: null }, entry, { reason: 'removed' }, outbox);
      }
      delete next[id];
      changed++;
    }

    if (changed) await store.writeStatus(dID, next);
    // Рассылка — после записи статуса: клиент, запросивший статусы по событию, получит новые
    outbox.forEach((send) => send());
    return { changed };
  }

  // Проверки одного dID не пересекаются (таймер + правка пользователя)
  function checkDID(dID) {
    const prev = chains.get(dID) || Promise.resolve();
    const run = prev.catch(() => {}).then(() => evaluate(dID));
    chains.set(dID, run);
    run.finally(() => { if (chains.get(dID) === run) chains.delete(dID); }).catch(() => {});
    return run;
  }

  async function checkAll() {
    if (running) return; // предыдущий обход ещё идёт
    running = true;
    try {
      const dIDs = await store.listDIDs();
      for (const dID of dIDs) {
        try {
          await checkDID(dID);
        } catch (e) {
          logger.logErrorMessage(`[notificationService] - проверка ${dID}: ${e.message}`);
        }
      }
    } finally {
      running = false;
    }
  }
  function start() {
    if (timer) return;
    // Ошибка обхода (например, listDIDs) — в лог, а не в unhandledRejection
    const runCheck = () => checkAll().catch((e) => logger.logErrorMessage(`[notificationService] - проверка условий: ${e.message}`));
    timer = setInterval(runCheck, config.NOTIFICATION_CHECK_INTERVAL_MS);
    timer.unref?.();
    runCheck();
    logger.logInfoMessage(`[notificationService] - запущена, проверка раз в ${config.NOTIFICATION_CHECK_INTERVAL_MS} мс`);
  }

  function stop() {
    clearInterval(timer);
    timer = null;
  }

  // Правка из клиента: create / edit / delete → запись, рассылка конфигурации, немедленная проверка
  async function applyChange(dID, action, configData, actor) {
    let result;
    if (action === 'create' || action === 'edit') {
      result = await store.save(dID, configData, actor);
    } else if (action === 'delete') {
      result = await store.remove(dID, configData);
    } else {
      const e = new Error(`Неизвестное действие: ${action} (create | edit | delete)`);
      e.code = 'BAD_ACTION';
      throw e;
    }
    broadcastConfig(dID, result.items);
    checkDID(dID).catch((e) => logger.logErrorMessage(`[notificationService] - проверка после правки ${dID}: ${e.message}`));
    logger.logInfoMessage(`[notificationService] - ${dID}: ${action} ${result.id} (${actor?.username || '—'})`);
    return result;
  }

  return { start, stop, checkAll, checkDID, applyChange, broadcastConfig, sendToDID };
}

let instance = null;

// Служба по умолчанию: настоящие зависимости сервера (создаётся при первом обращении)
function get() {
  if (!instance) {
    const { readFileIfExists } = require('./configStore');
    instance = createNotificationService({
      store: require('./notificationStore.js').createNotificationStore(),
      // Значения из очереди NodeRED / Modbus — в файл до проверки: иначе уведомление ждало бы разбора
      // очереди по таймеру (QUEUE_PROCESS_INTERVAL_MS) сверх своего интервала проверки
      readConfig: async (dID) => {
        await require('./messageStore.js').flushClientQueue(dID);
        return (await readFileIfExists(dID, 'config'))?.data || {};
      },
      wsManager: require('../classes/wsManager.js'),
      auth: require('./auth.js'),
      getModes: async (dID) => (await require('./modeStore.js').createModeStore().get(dID)).active,
    });
  }
  return instance;
}

module.exports = { createNotificationService, get };
