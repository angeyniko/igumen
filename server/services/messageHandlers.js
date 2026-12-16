// services/messageHandlers.js
'use strict';

const logger    = require('./logger.js');
const userStore = require('./userStore.js');
const auth      = require('./auth');
const wsManager = require('../classes/wsManager');
const { assertSafeKeys, checkSetpointValue } = require('./validate');

const {
  readFileSafely,
  updateConfig,
  saveNamedConfig,
  namedConfigExists,
} = require('./configStore');

// post-запросы, которые меняют только данные сервера и не должны
// пересылаться другим клиентам (NodeRED, другие вкладки).
const LOCAL_ONLY_POST = new Set([
  'createUser',
  'linkUserToDataSource',
  'userConfigRequest',
  'userConfigEdit',
  'wsConnect',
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

// ── Операции над списками в schedules / notifications / statistics ─────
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

      default:
        logger.logDevMessage(`[messageHandlers] - handleAuth - неизвестный request: ${request}`);
    }
  } catch (error) {
    logger.logErrorMessage(`[messageHandlers] - handleAuth - unhandled: ${error.message}`);
    sendErr('authError', 'UNHANDLED_ERROR', 'Внутренняя ошибка авторизации');
  }
};

// ── GET ─────────────────────────────────────────────────────────────────
const GET_CONFIGS = new Set(['config', 'schedules', 'notifications', 'statistics']);

const handleGet = async (clientId, data) => {
  const dID = data.name;
  const request = data?.request;

  try {
    if (!GET_CONFIGS.has(request)) return;
    const { data: configData } = await readFileSafely(dID, request);
    wsManager.sendToConnection('VUE_connections', clientId, 'response', request, dID, configData);
  } catch (error) {
    logger.logErrorMessage(`[messageHandlers] - handleGet(${request}): ${error.message}`);
    wsManager.sendToConnection('VUE_connections', clientId, 'error', `${request}Error`, dID, {
      message: error.message,
      code: error.code || 'config_read_error',
    });
  }
};

// ── POST ────────────────────────────────────────────────────────────────
// Возвращает { ok, forward }:
//   ok      — запрос выполнен без ошибок;
//   forward — сообщение можно пересылать другим клиентам этого dID (NodeRED и др.).
const handlePost = async (clientId, data) => {
  const request = data?.request;
  logger.logDevMessage(`[messageHandlers] - handlePost - request: ${request}`);

  const dID = data.name;
  const pay = data.payload || {};
  const { room, key, param, value, value_name, id, value_type, updated, item_name } = pay;

  const sendError = (req, message, extra = {}) =>
    wsManager.sendToConnection('VUE_connections', clientId, 'error', req, dID, { message, ...extra });

  const sendResponse = (req, payload) =>
    wsManager.sendToConnection('VUE_connections', clientId, 'response', req, dID, payload);

  const forward = !LOCAL_ONLY_POST.has(request);
  const ok = () => ({ ok: true, forward });
  const fail = () => ({ ok: false, forward: false });

  // Изменение файла + ответ клиенту полным содержимым файла.
  const updateAndRespond = async (configName, mutator) => {
    const { data: updatedData } = await updateConfig(dID, configName, mutator);
    sendResponse(configName, updatedData);
  };

  switch (request) {
    // ── Пользователи ────────────────────────────────────────────────────
    case 'createUser': {
      try {
        const { username, password, dataSource, permissionLevel } = pay;
        if (!username || !password || !dataSource || !permissionLevel) {
          throw new Error('Отсутствуют обязательные поля');
        }
        const res = await userStore.registerUser(username, password, permissionLevel, dataSource, dataSource);
        sendResponse('createUserSuccess', { user: res.user, userCreated: res.userCreated });
        return ok();
      } catch (e) {
        logger.logErrorMessage(`[messageHandlers] - createUser: ${e.message}`);
        sendError('createUserError', e.message, { code: e.code || 'CREATE_USER_ERROR' });
        return fail();
      }
    }

    case 'linkUserToDataSource': {
      try {
        const { userId, dataSourceId } = pay;
        const users = await userStore.fetchUsers();
        if (!users.find(u => u.id === userId)) {
          throw new Error(`Пользователь с id=${userId} не найден`);
        }
        sendResponse('linkUserToDataSourceSuccess', {
          message: 'Связь уже установлена',
          userId,
          dataSourceId,
        });
        return ok();
      } catch (e) {
        sendError('linkUserToDataSourceError', e.message, { code: 'LINK_ERROR' });
        return fail();
      }
    }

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
    case 'addnotifications':
    case 'addstatistics': {
      const configName = request.slice(3);
      const errName = { schedules: 'addScheduleError', notifications: 'addNotificationsError', statistics: 'addStatisticsError' }[configName];
      try {
        await updateAndRespond(configName, (d) => addItem(d, room, param, pay.configData));
        return ok();
      } catch (e) {
        sendError(errName, e.message, { code: e.code });
        return fail();
      }
    }

    case 'delschedules':
    case 'delnotifications':
    case 'delstatistics': {
      const configName = request.slice(3);
      const prefix = { schedules: 'delSchedule', notifications: 'delNotifications', statistics: 'delStatistics' }[configName];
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
    case 'updatenotifications':
    case 'updatestatistics': {
      const configName = request.slice(6);
      const errName = { schedules: 'updateScheduleError', notifications: 'updateNotificationsError', statistics: 'updateStatisticsError' }[configName];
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

    default:
      return ok();
  }
};

// ── Response (от NodeRED) ───────────────────────────────────────────────
const handleResponse = async (clientId, data) => {
  if (data?.request !== 'config' || !data.payload) return;
  try {
    const dID        = data.name;
    const configName = Object.keys(data.payload)[0];
    const configData = data.payload[configName];
    if (!dID || !configName) throw new Error('handleResponse: нет dID или имени конфига');

    const { exists, filePath } = await namedConfigExists(dID, configName);
    if (exists) {
      wsManager.sendToConnection('nRED_connections', clientId, 'response', 'configExists', dID, {
        config: configName, exists: true, filePath,
      });
      return;
    }
    await saveNamedConfig(dID, configName, configData);
    wsManager.sendToConnection('nRED_connections', clientId, 'response', 'configSaved', dID, {
      config: configName, filePath,
    });
  } catch (error) {
    logger.logErrorMessage(`[messageHandlers] - handleResponse: ${error.message}`);
    wsManager.sendToConnection('nRED_connections', clientId, 'error', 'configError', data.name, {
      message: error.message, code: error.code || 'FILE_ERROR',
    });
  }
};

module.exports = {
  LOCAL_ONLY_POST,
  handlePostNodeRED,
  handleAuth,
  handleGet,
  handlePost,
  handleResponse,
};
