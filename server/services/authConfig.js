// services/authConfig.js
// Единая точка: загрузка conf.env, константы авторизации, таблица прав, проверка dID.
// conf.env загружается через ./env до чтения process.env.
'use strict';

require('./env');
const crypto = require('crypto');
const logger = require('./logger.js');

const env = process.env;
const int = (v, d) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : d;
};

const isProd = env.LOG_LEVEL === 'production';
const OLD_DEFAULT_SECRET = 'default-poDDysecret-key';

// ── JWT-секрет: в production без нормального секрета сервер не стартует ──
function resolveJwtSecret() {
  const s = env.JWT_SECRET;
  if (s && s !== OLD_DEFAULT_SECRET) {
    if (s.length < 32) {
      if (isProd) throw new Error('[authConfig] JWT_SECRET должен быть не короче 32 символов');
      logger.logWarnMessage('[authConfig] ⚠️ JWT_SECRET короче 32 символов. Сгенерируйте: openssl rand -hex 32');
    }
    return s;
  }
  if (isProd) throw new Error('[authConfig] JWT_SECRET не задан (или равен старому значению по умолчанию)');
  logger.logWarnMessage('[authConfig] ⚠️ JWT_SECRET не задан — создан временный. Токены перестанут действовать после перезапуска.');
  return crypto.randomBytes(48).toString('hex');
}

// ── dID: используется в именах файлов, поэтому строго ограничиваем алфавит ──
const DID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const isValidDID = (v) => typeof v === 'string' && DID_RE.test(v);

// ── Таблица прав ────────────────────────────────────────────────────────
// Минимальный permissionLevel для каждого type → request.
// Уровни: 1 — просмотр/управление, 2 — настройки (расписания, уведомления, сценарии, режимы),
//         3 — администратор объекта (свои названия параметров).
// Стартовые значения взяты из meta.requiredLevel в router/routes.js.
// Неизвестный request получает _default.
const REQUIRED_LEVEL = {
  get: {
    _default: 1,
    config: 1,
    statistics: 1,
    schedules: 2,
    modes: 1,               // режимы работы (docs/modes.md)
    paramTitles: 1,         // свои названия параметров (docs/param-titles.md)
    notification: 1,        // уведомления по условиям (docs/notifications.md)
    notificationStatus: 1,
    scenarios: 2,           // сценарии (docs/scenarios.md)
    scenarioLog: 2,         // журнал движка сценариев
  },
  post: {
    _default: 1,
    setpoints: 1,
    system: 1,
    sensors: 1,
    wsConnect: 1,
    clientLog: 1,           // ошибки приложения в журнал сервера
    addschedules: 2,
    delschedules: 2,
    updateschedules: 2,
    addstatistics: 2,
    delstatistics: 2,
    updatestatistics: 2,
    modes: 2,
    notification: 2,
    scenarios: 2,
    paramTitles: 3,
  },
};

module.exports = {
  isProd,
  JWT_SECRET: resolveJwtSecret(),
  JWT_EXPIRES: env.JWT_EXPIRES || '7d',          // срок жизни токена
  JWT_ISSUER: env.JWT_ISSUER || 'myhome',

  BCRYPT_ROUNDS: int(env.AUTH_BCRYPT_ROUNDS, 10), // bcryptjs на Raspberry Pi: 10 — разумный максимум
  MIN_PASSWORD_LEN: int(env.AUTH_MIN_PASSWORD_LEN, 8),
  MAX_PASSWORD_LEN: 72,                           // лимит bcrypt

  LOGIN_MAX_ATTEMPTS: int(env.AUTH_LOGIN_MAX_ATTEMPTS, 5),
  LOGIN_IP_MAX_ATTEMPTS: int(env.AUTH_LOGIN_IP_MAX_ATTEMPTS, 20),
  LOGIN_WINDOW_MS: int(env.AUTH_LOGIN_WINDOW_MS, 15 * 60 * 1000),
  LOGIN_LOCK_MS: int(env.AUTH_LOGIN_LOCK_MS, 15 * 60 * 1000),

  // Сессия закрывается после стольких мс без активности (0 — не закрывать)
  AUTH_TIMEOUT_MS: int(env.AUTH_TIMEOUT_MS, 60 * 60 * 1000),


  DID_RE,
  isValidDID,

  ADMIN_LEVEL: 3,                                 // администратор объекта
  MAX_LEVEL: 3,                                   // старший уровень доступа

  REQUIRED_LEVEL,
  DASH_ALLOWED_TYPES: ['auth', 'get', 'post'],        // что вообще принимаем от Vue
  PUBLIC_AUTH_REQUESTS: new Set(['login', 'resume']), // доступны без сессии
};
