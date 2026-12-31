// services/messageHandlers.js
'use strict';

const logger    = require('./logger.js');
const auth      = require('./auth');
const userStore = require('./userStore.js');
const wsManager = require('../classes/wsManager');
const { assertSafeKeys, checkSetpointValue } = require('./validate');
const notificationService = require('./notificationService.js');
const scenarioService = require('./scenarioService.js');
const scenarioEngine = require('./scenarioEngine.js');
const modeService = require('./modeService.js');
const paramTitleService = require('./paramTitleService.js');
const { createNotificationStore } = require('./notificationStore.js');
const { createScenarioStore, validateSettings } = require('./scenarioStore.js');

const { readFileSafely, updateConfig } = require('./configStore');
const clientLogService = require('./clientLogService.js');

// Версия сервера (package.json) — приложение сравнивает её со своей (экран «Настройки»)
const SERVER_VERSION = require('../package.json').version;
const authConfig = require('./authConfig');

const notificationStore = createNotificationStore();
const scenarioStore = createScenarioStore();

// post-запросы, которые меняют только данные сервера и не должны
// пересылаться другим клиентам (NodeRED, другие вкладки): нужное клиентам
// службы рассылают сами (response/modes, response/scenarios, ...).
const LOCAL_ONLY_POST = new Set([
  'wsConnect',
  'modes',
  'scenarios',
  'notification',
  'paramTitles',
  'clientLog',
]);

// ── Утилиты ─────────────────────────────────────────────────────────────
function getClientIP(clientId) {
  const conn = wsManager.VUE_connections?.get?.(clientId);
  return conn?.meta?.ip || 'unknown';
}

function getValue(value) {
  return Array.isArray(value) ? value[0] : value;
}

const nowRu = () => new Date().toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' });

// Свойство объекта, только собственное (не из прототипа).
const own = (obj, key) =>
  (obj && Object.prototype.hasOwnProperty.call(obj, key)) ? obj[key] : undefined;

// ── Операции над списками в schedules / statistics ─────────────────────
function addItem(data, room, param, item) {
  assertSafeKeys({ room, param });
  if (!room || !param) throw new Error('Отсутствуют room/param');
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Отсутствует configData');
  if (!own(data, room)) data[room] = {};
  if (!Array.isArray(own(data[room], param))) data[room][param] = [];
  data[room][param].push({ ...item });
}

function deleteItems(data, room, param, Ids) {
  assertSafeKeys({ room, param });
  if (!own(data, room)) throw new Error(`Комната ${room} не найдена`);
  const current = own(data[room], param);
  if (!Array.isArray(current)) throw new Error(`Параметр ${param} не найден в комнате ${room}`);

  const filtered = current.filter(item => !(item.id !== undefined && Ids.includes(item.id)));
  const removedCount = current.length - filtered.length;
  if (removedCount > 0) {
    data[room][param] = filtered;
    if (filtered.length === 0) {
      delete data[room][param];
      if (Object.keys(data[room]).length === 0) delete data[room];
    }
  }
  return removedCount;
}

function updateItem(data, room, param, { id, value_name, value, updated, value_type }) {
  assertSafeKeys({ room, param, value_name });
  if (!value_name) throw new Error('Отсутствует value_name');
  const list = own(own(data, room), param);
  if (!Array.isArray(list)) throw new Error(`Параметр ${param} отсутствует в комнате ${room}`);

  const item = list.find(s => s.id === id);
  if (!item) throw new Error(`Элемент с ID ${id} не найден`);

  item[value_name] = value;
  item.updatedAt = updated;
  if (value_type !== undefined) item.value_type = value_type;
}

// ── NodeRED / Modbus → сервер ──────────────────────────────────────────
// Канал NodeRED доверенный (см. rules.md), но имена ключей и dID
// всё равно проверяются: от них зависят путь к файлу и структура объекта.
async function handlePostNodeRED(clientId, message) {
  const { name, request, payload = {} } = message;

  const room       = getValue(payload?.room);
  const item_name  = getValue(payload?.item_name);
  const item_value = getValue(payload?.item_value);
  const item_type  = getValue(payload?.item_type);
  const title      = getValue(payload?.title);
  const group      = getValue(payload?.group);

  if (!room || !item_name || item_value === undefined) {
    throw new Error(`Missing required fields: room=${room}, item_name=${item_name}, item_value=${item_value}`);
  }
  assertSafeKeys({ room, request, item_name });

  const { filePath } = await updateConfig(name, 'config', (data) => {
    if (!own(data, room)) {
      data[room] = {
        id: Object.keys(data).filter(k => k.startsWith('room')).length,
        title: title || `Комната-${room}`,
        group: group || '',
      };
    }
    if (!own(data[room], request)) {
      data[room][request] = {};
      logger.logInfoMessage(`[messageHandlers] - handlePostNodeRED - новый объект ${request} в ${room}`);
    }
    data[room][request][item_name] = {
      value: item_value,
      type: item_type,
      lastUpdate: nowRu(),
    };
  });

  logger.logDevMessage(`[messageHandlers] - handlePostNodeRED - сохранено ${filePath}`);
  return 'ok';
}

// ── Auth (login/resume/logout/refresh/changePassword) ───────────────────
const handleAuth = async (clientId, data) => {
  const request = data?.request;
  const payload = data?.payload || {};
  const name    = data?.name || payload.username || 'unknown';

  const sendErr = (req, code, message) =>
    wsManager.sendToConnection('VUE_connections', clientId, 'error', req, name, { code, message });

  const sendOk = (req, extra) =>
    wsManager.sendToConnection('VUE_connections', clientId, 'response', req, name, extra);

  try {
    switch (request) {
      case 'login': {
        const { username, password } = payload;
        const ip = getClientIP(clientId);
        const result = await auth.loginUser(clientId, username, password, ip);
        if (result.error) return sendErr('loginError', result.code || 'AUTH_ERROR', result.error);

        wsManager.updateConnection('VUE_connections', clientId, Date.now(), result.dID);
        sendOk('loginSuccess', {
          token: result.token,
          username: result.username,
          userlevel: result.userlevel,
          dID: result.dID,
          mustChangePassword: result.mustChangePassword,
          profile: result.profile,
          serverVersion: SERVER_VERSION,
          passwordMinLength: authConfig.MIN_PASSWORD_LEN,
        });
        break;
      }

      case 'resume': {
        const { token } = payload;
        const result = await auth.resumeSession(clientId, token);
        if (result.error) return sendErr('resumeError', result.code || 'RESUME_ERROR', result.error);

        wsManager.updateConnection('VUE_connections', clientId, Date.now(), result.dID);
        sendOk('loginSuccess', {
          token: result.token,
          username: result.username,
          userlevel: result.userlevel,
          dID: result.dID,
          mustChangePassword: result.mustChangePassword,
          profile: result.profile,
          serverVersion: SERVER_VERSION,
          passwordMinLength: authConfig.MIN_PASSWORD_LEN,
        });
        break;
      }

      case 'logout':
        auth.logout(clientId);
        sendOk('logoutSuccess', {});
        break;

      case 'refresh': {
        const result = await auth.refresh(clientId);
        if (result.error) return sendErr('refreshError', result.code || 'REFRESH_ERROR', result.error);
        sendOk('refreshSuccess', { token: result.token });
        break;
      }

      case 'changePassword': {
        const { oldPassword, newPassword } = payload;
        const result = await auth.changeOwnPassword(clientId, oldPassword, newPassword);
        if (result.error) return sendErr('changePasswordError', result.code || 'CHANGE_ERROR', result.error);
        sendOk('changePasswordSuccess', { token: result.token, message: result.message });
        break;
      }

      case 'resetOwnPassword': {
        const result = await auth.resetOwnPassword(clientId);
        if (result.error) return sendErr('resetOwnPasswordError', result.code || 'RESET_ERROR', result.error);
        sendOk('resetOwnPasswordSuccess', { message: result.message });
        // Ответ ушёл — завершаем все сессии пользователя, включая эту
        auth.invalidateUserSessions(result.username);
        break;
      }

      case 'profile': {
        const profile = await auth.getProfile(clientId);
        if (!profile) return sendErr('profileError', 'NO_USER', 'Пользователь не найден');
        sendOk('profile', { profile });
        break;
      }

      case 'updateProfile': {
        try {
          const s = auth.getSession(clientId);
          const { email, displayName } = payload;
          const profile = await userStore.updateOwnProfile(s.username, { email, displayName });
          sendOk('updateProfileSuccess', { profile });
        } catch (e) {
          return sendErr('updateProfileError', e.code || 'PROFILE_ERROR', e.message);
        }
        break;
      }

      default:
        logger.logDevMessage(`[messageHandlers] - handleAuth - неизвестный request: ${request}`);
    }
  } catch (error) {
    logger.logErrorMessage(`[messageHandlers] - handleAuth - unhandled: ${error.message}`);
    sendErr('authError', 'UNHANDLED_ERROR', 'Внутренняя ошибка авторизации');
  }
};

// ── GET ─────────────────────────────────────────────────────────────────
const GET_CONFIGS = new Set(['config', 'schedules', 'statistics']);

const handleGet = async (clientId, data) => {
  const dID = data.name;
  const request = data?.request;

  const sendResponse = (req, payload) =>
    wsManager.sendToConnection('VUE_connections', clientId, 'response', req, dID, payload);

  // Уведомления (docs/notifications.md): нет файла — нет ответа
  async function sendNotificationData({ items = true, status = true } = {}) {
    if (items) {
      const list = await notificationStore.list(dID);
      if (list) sendResponse('notification', list);
    }
    if (status) {
      const st = await notificationStore.readStatus(dID);
      if (st) sendResponse('notificationStatus', st);
    }
  }

  try {
    if (GET_CONFIGS.has(request)) {
      // Значения из очереди (NodeRED / Modbus) — в файл до чтения: иначе окно получит устаревшие данные.
      // require здесь: messageStore сам зависит от этого модуля
      if (request === 'config') await require('./messageStore.js').flushClientQueue(dID);
      const { data: configData } = await readFileSafely(dID, request);
      sendResponse(request, configData);
      // Вместе с общей конфигурацией — уведомления и их статусы
      if (request === 'config') await sendNotificationData();
      return;
    }
    switch (request) {
      case 'notification':
        await sendNotificationData({ status: false });
        break;
      case 'notificationStatus':
        await sendNotificationData({ items: false });
        break;
      // Сценарии (docs/scenarios.md): файла нет — пустой набор с настройками по умолчанию
      case 'scenarios': {
        const sc = await scenarioStore.read(dID);
        sendResponse('scenarios', sc || { settings: validateSettings({}), scenarios: {} });
        break;
      }
      // Журнал и состояние движка сценариев
      case 'scenarioLog':
        sendResponse('scenarioLog', scenarioEngine.get().getLog(dID));
        break;
      // Режимы работы (docs/modes.md): файла нет — создаётся с «Все дома»
      case 'modes':
        sendResponse('modes', await modeService.get().getState(dID));
        break;
      // Свои названия параметров (docs/param-titles.md)
      case 'paramTitles':
        {
          const titles = paramTitleService.get();
          sendResponse('paramTitles', titles.payloadOf(await titles.list(dID)));
        }
        break;
      default:
        break;
    }
  } catch (error) {
    logger.logErrorMessage(`[messageHandlers] - handleGet(${request}): ${error.message}`);
    wsManager.sendToConnection('VUE_connections', clientId, 'error', `${request}Error`, dID, {
      message: error.message,
      code: error.code || 'config_read_error',
    });
  }
};

// ── POST ────────────────────────────────────────────────────────────────
// Возвращает { ok, forward, error?, code? }:
//   ok      — запрос выполнен без ошибок;
//   forward — сообщение можно пересылать другим клиентам этого dID (NodeRED и др.);
//   error, code — первая ошибка (для вызывающих без WebSocket-соединения: движок сценариев).
const handlePost = async (clientId, data) => {
  const request = data?.request;
  logger.logDevMessage(`[messageHandlers] - handlePost - request: ${request}`);

  const dID = data.name;
  const pay = data.payload || {};
  const { room, key, param, value, value_name, id, value_type, updated, item_name } = pay;

  let failure = null;
  const sendError = (req, message, extra = {}) => {
    if (!failure) failure = { error: message, code: extra.code || req };
    return wsManager.sendToConnection('VUE_connections', clientId, 'error', req, dID, { message, ...extra });
  };

  const sendResponse = (req, payload) =>
    wsManager.sendToConnection('VUE_connections', clientId, 'response', req, dID, payload);

  const actor = auth.getSession(clientId);
  const forward = !LOCAL_ONLY_POST.has(request);
  const ok = () => ({ ok: true, forward });
  const fail = () => ({ ok: false, forward: false, ...failure });

  // Изменение файла + ответ клиенту полным содержимым файла.
  const updateAndRespond = async (configName, mutator) => {
    const { data: updatedData } = await updateConfig(dID, configName, mutator);
    sendResponse(configName, updatedData);
  };

  switch (request) {
    case 'wsConnect':
    case 'sensors':
      return ok();

    // ── Setpoints / System ──────────────────────────────────────────────
    case 'setpoints': {
      try {
        const setpointKey = pay.setKey || ('s' + key);
        assertSafeKeys({ room, setpointKey });
        await updateAndRespond('config', (cfgData) => {
          const check = checkSetpointValue(cfgData, key, value);
          if (!check.ok) {
            const e = new Error(check.message);
            e.code = check.code;
            throw e;
          }
          const setpoints = own(own(cfgData, room), 'setpoints');
          if (!setpoints) return { skipWrite: true };
          setpoints[setpointKey] = {
            ...own(setpoints, setpointKey),   // сохранить limits/type/прочее
            value: check.value,
            type: (typeof check.value === 'boolean') ? 'bool' : 'num',
            lastUpdate: nowRu(),
          };
        });
        return ok();
      } catch (error) {
        sendError('setpointError', error.message, { code: error.code || 'SETPOINT_ERROR' });
        return fail();
      }
    }

    case 'system': {
      try {
        assertSafeKeys({ room, item_name });
        await updateAndRespond('config', (cfgData) => {
          const system = own(own(cfgData, room), 'system');
          if (!system || !item_name) return { skipWrite: true };
          system[item_name] = {
            value,
            type: value_type ?? own(system, item_name)?.type ?? 'xStatus',
            lastUpdate: nowRu(),
          };
        });
        return ok();
      } catch (error) {
        sendError('systemWriteError', error.message, { code: error.code || 'SYSTEM_ERROR' });
        return fail();
      }
    }

    // ── Schedules / Notifications / Statistics ──────────────────────────
    case 'addschedules':
    case 'addstatistics': {
      const configName = request.slice(3);
      const errName = { schedules: 'addScheduleError', statistics: 'addStatisticsError' }[configName];
      try {
        await updateAndRespond(configName, (d) => addItem(d, room, param, pay.configData));
        return ok();
      } catch (e) {
        sendError(errName, e.message, { code: e.code });
        return fail();
      }
    }

    case 'delschedules':
    case 'delstatistics': {
      const configName = request.slice(3);
      const prefix = { schedules: 'delSchedule', statistics: 'delStatistics' }[configName];
      try {
        const { Ids } = pay;
        if (!room || !param || !Array.isArray(Ids)) throw new Error('Отсутствуют room/param/Ids');
        let removedCount = 0;
        const { data: updatedData } = await updateConfig(dID, configName, (d) => {
          removedCount = deleteItems(d, room, param, Ids);
          if (removedCount === 0) return { skipWrite: true };
        });
        if (removedCount === 0) {
          sendResponse(`${prefix}NoMatch`, { message: 'Не найдено', room, param, Ids, removedCount: 0 });
          return ok();
        }
        sendResponse(`${prefix}Success`, { message: `Удалено ${removedCount}`, room, param, Ids, removedCount });
        sendResponse(configName, updatedData);
        return ok();
      } catch (e) {
        sendError(`${prefix}Error`, e.message, { code: e.code || `${prefix.toUpperCase()}_ERROR` });
        return fail();
      }
    }

    case 'updateschedules':
    case 'updatestatistics': {
      const configName = request.slice(6);
      const errName = { schedules: 'updateScheduleError', statistics: 'updateStatisticsError' }[configName];
      try {
        const fields = { id, value_name, value, updated };
        if (configName === 'schedules') fields.value_type = value_type;
        await updateAndRespond(configName, (d) => updateItem(d, room, param, fields));
        return ok();
      } catch (e) {
        sendError(errName, e.message, { code: e.code });
        return fail();
      }
    }

    // ── Уведомления: create / edit / delete (docs/notifications.md) ─────
    case 'notification': {
      try {
        const result = await notificationService.get().applyChange(dID, pay.action, pay.configData || {}, actor);
        // Конфигурацию всем клиентам dID (и автору) уже разослала служба; автору — подтверждение
        sendResponse('notificationSuccess', { action: pay.action, id: result.id });
        return ok();
      } catch (e) {
        logger.logErrorMessage(`[messageHandlers] - notification(${pay.action}): ${e.message}`);
        sendError('notificationError', e.message, { code: e.code || 'NOTIFICATION_ERROR', action: pay.action });
        return fail();
      }
    }

    // ── Сценарии: create / edit / delete / enable / settings (docs/scenarios.md) ──
    case 'scenarios': {
      try {
        const result = await scenarioService.get().applyChange(dID, pay.action, pay.configData || {}, actor);
        sendResponse('scenariosSuccess', { action: pay.action, id: result.id });
        return ok();
      } catch (e) {
        logger.logErrorMessage(`[messageHandlers] - scenarios(${pay.action}): ${e.message}`);
        sendError('scenariosError', e.message, { code: e.code || 'SCENARIO_ERROR', action: pay.action });
        return fail();
      }
    }

    // ── Своё название параметра: { room, section, item, title } ('' — стандартное) ──
    // ── Ошибки приложения: в буфер, на диск раз в CLIENT_LOG_FLUSH_SEC (clientLogService) ──
    case 'clientLog':
      clientLogService.get().add(clientId, actor, pay);
      return ok();

    case 'paramTitles': {
      try {
        sendResponse('paramTitlesSuccess', await paramTitleService.get().change(dID, pay, actor));
        return ok();
      } catch (e) {
        logger.logErrorMessage(`[messageHandlers] - paramTitles: ${e.message}`);
        sendError('paramTitlesError', e.message, { code: e.code || 'TITLE_ERROR' });
        return fail();
      }
    }

    // ── Режимы: { mode, on } — включить / выключить (пара выключается сама) или { active: [...] } ──
    case 'modes': {
      try {
        const change = pay.mode !== undefined ? { mode: pay.mode, on: pay.on } : { active: pay.active };
        const result = await modeService.get().change(dID, change, actor, 'app');
        // Режимы всем клиентам dID (и автору) уже разослала служба; автору — подтверждение
        sendResponse('modesSuccess', { changed: result.changed, active: result.state.active });
        return ok();
      } catch (e) {
        logger.logErrorMessage(`[messageHandlers] - modes: ${e.message}`);
        sendError('modesError', e.message, { code: e.code || 'MODE_ERROR' });
        return fail();
      }
    }

    // Неизвестный запрос не пересылается в NodeRED: иначе любой клиент мог бы
    // отправить туда произвольное сообщение.
    default:
      logger.logWarnMessage(`[messageHandlers] - handlePost - неизвестный request: ${request}`);
      sendError('unknownRequest', `Неизвестный запрос: ${request}`, { code: 'UNKNOWN_REQUEST' });
      return fail();
  }
};

module.exports = {
  LOCAL_ONLY_POST,
  handlePostNodeRED,
  handleAuth,
  handleGet,
  handlePost,
};
