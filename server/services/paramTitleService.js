// services/paramTitleService.js
// Свои названия параметров объекта (docs/param-titles.md): «Температура» → «Температура на улице».
//   <DATA_DIR>/<dID>_titles.json — { "<room>|<section>|<item>": { title, updatedAt, updatedBy } }
//
// Универсально для любых устройств: ключ — комната, раздел (sensors / system / setpoints) и имя точки,
// как в <dID>.json. Название накладывается на room._meta["<section>|<item>"].title — его уже читает
// приложение (плашки, сценарии, уведомления). Сам <dID>.json не меняется.
//
//   get/paramTitles  → response/paramTitles { items: { key: title }, labels }         (уровень 1)
//                    labels — подписи по умолчанию из server/paramLabels.json (services/paramLabels.js):
//                    { key: { title?, values? } }; своё название (items) важнее подписи
//   post/paramTitles { room, section, item, title } — '' возвращает стандартное название (уровень 3)
//                    → response/paramTitlesSuccess { key, title }; всем окнам объекта — response/paramTitles
// Уведомление этого параметра (если есть) получает новое название — в окне уведомления видно новое.
'use strict';

const WebSocket = require('ws');
const Joi = require('joi');
const logger = require('./logger.js');
const { readFileIfExists, updateConfig } = require('./configStore');

const ROOM_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ITEM_RE = /^[\p{L}\p{N}_-]{1,64}$/u;
const SECTIONS = ['sensors', 'system', 'setpoints'];
const MAX_TITLES = 500;

function serviceError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

const keyOf = (room, section, item) => `${room}|${section}|${item}`;

const changeSchema = Joi.object({
  room: Joi.string().pattern(ROOM_RE).required(),
  section: Joi.string().valid(...SECTIONS).required(),
  item: Joi.string().pattern(ITEM_RE).required(),
  title: Joi.string().trim().max(60).allow('').required(),
}).prefs({ stripUnknown: true });

// { key: title } из файла
function plain(data) {
  return Object.fromEntries(Object.entries(data || {})
    .filter(([, v]) => v && typeof v.title === 'string' && v.title)
    .map(([k, v]) => [k, v.title]));
}

function createParamTitleService({
  wsManager, auth, now = Date.now,
  defaultTitle = (item) => item,
  getLabels = () => ({}),
  getNotificationService = () => null,
}) {
  async function list(dID) {
    const file = await readFileIfExists(dID, 'titles');
    return plain(file?.data);
  }

  // Ответ на get/paramTitles и рассылка: свои названия + подписи по умолчанию
  function payloadOf(items) {
    return { items, labels: getLabels() };
  }

  function broadcast(dID, items) {
    const raw = JSON.stringify({ type: 'response', request: 'paramTitles', name: dID, payload: payloadOf(items) });
    let sent = 0;
    for (const { clientId, connection } of wsManager.getUserConnections('VUE_connections', dID)) {
      const session = auth.getSession(clientId);
      if (!session || session.dID !== dID) continue;
      if (!connection.ws || connection.ws.readyState !== WebSocket.OPEN) continue;
      try {
        connection.ws.send(raw);
        sent++;
      } catch (e) {
        logger.logErrorMessage(`[paramTitleService] - broadcast → ${clientId}: ${e.message}`);
      }
    }
    return sent;
  }

  // Уведомление параметра — с новым названием (иначе окно уведомления показывало бы прежнее)
  async function renameNotification(dID, { room, section, item }, title, actor) {
    const svc = getNotificationService();
    if (!svc) return;
    try {
      const items = (await require('./notificationStore.js').createNotificationStore().list(dID)) || {};
      const current = items[`${room}:${section}:${item}`];
      if (!current || current.title === title) return;
      await svc.applyChange(dID, 'edit', { ...current, title }, actor);
    } catch (e) {
      logger.logErrorMessage(`[paramTitleService] - ${dID}: название в уведомлении: ${e.message}`);
    }
  }

  async function change(dID, raw, actor) {
    const { error, value } = changeSchema.validate(raw || {});
    if (error) throw serviceError('BAD_TITLE', `Неверное название: ${error.message}`);
    const key = keyOf(value.room, value.section, value.item);
    const { data } = await updateConfig(dID, 'titles', (draft) => {
      const exists = Object.prototype.hasOwnProperty.call(draft, key);
      if (value.title) {
        if (!exists && Object.keys(draft).length >= MAX_TITLES) throw serviceError('LIMIT', `Не больше ${MAX_TITLES} своих названий`);
        draft[key] = { title: value.title, updatedAt: new Date(now()).toISOString(), updatedBy: actor?.username || null };
        return null;
      }
      if (!exists) return { skipWrite: true };
      delete draft[key];
      return null;
    });
    const items = plain(data);
    logger.logInfoMessage(`[paramTitleService] - ${dID}/${key}: «${value.title || 'стандартное'}» (${actor?.username || '—'})`);
    await renameNotification(dID, value, value.title || defaultTitle(value.item, key), actor);
    return { key, title: value.title, delivered: broadcast(dID, items) };
  }

  return { list, payloadOf, change, broadcast };
}

let instance = null;
function get() {
  if (!instance) {
    instance = createParamTitleService({
      wsManager: require('../classes/wsManager.js'),
      auth: require('./auth.js'),
      // Стандартное название: подпись из paramLabels.json, иначе по префиксу ключа
      defaultTitle: (item, key) => require('./paramLabels.js').get()[key]?.title
        || require('./paramNames.js').paramTitle(item),
      getLabels: () => require('./paramLabels.js').get(),
      getNotificationService: () => require('./notificationService.js').get(),
    });
  }
  return instance;
}

module.exports = { createParamTitleService, keyOf, get };
