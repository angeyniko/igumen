// auth.js
'use strict';

const jwt = require('jsonwebtoken');
const cfg = require('./authConfig');
const userStore = require('./userStore');
const logger = require('./logger.js');

// ── Сессии, привязанные к clientId WS-соединения ────────────────────────
const sessions = new Map();
// clientId -> { userId, username, dID, level, tokenVersion, mustChangePassword, lastActivity }

// ── Rate-limit ──────────────────────────────────────────────────────────
const loginAttempts = new Map(); // "u:<username>" -> { count, until }
const ipAttempts    = new Map(); // "i:<ip>"       -> { count, until }

// ── JWT ─────────────────────────────────────────────────────────────────
function issueToken(user) {
  return jwt.sign(
    { sub: user.id, username: user.username, dID: user.dID, tv: user.tokenVersion || 0 },
    cfg.JWT_SECRET,
    { expiresIn: cfg.JWT_EXPIRES, issuer: cfg.JWT_ISSUER }
  );
}

function verifyToken(token) {
  if (!token) throw new Error('No token provided');
  return jwt.verify(token, cfg.JWT_SECRET, { issuer: cfg.JWT_ISSUER });
}

// ── Сессии ──────────────────────────────────────────────────────────────
const getSession   = (clientId) => sessions.get(clientId) || null;
const clearSession = (clientId) => sessions.delete(clientId);
const setSession   = (clientId, s) => sessions.set(clientId, { ...s, lastActivity: Date.now() });
const touchSession = (clientId) => { const s = sessions.get(clientId); if (s) s.lastActivity = Date.now(); };

function isSessionTimedOut(clientId) {
  if (!cfg.AUTH_TIMEOUT_MS) return false;
  const s = sessions.get(clientId);
  if (!s) return false;
  return Date.now() - s.lastActivity > cfg.AUTH_TIMEOUT_MS;
}

function cleanupSessions() {
  // 1. Протухшие сессии
  let n = 0;
  if (cfg.AUTH_TIMEOUT_MS) {
    const now = Date.now();
    for (const [id, s] of sessions) {
      if (now - s.lastActivity > cfg.AUTH_TIMEOUT_MS) { sessions.delete(id); n++; }
    }
  }

  // 2. Rate-limit: снимаем протухшие записи (иначе карты растут вечно)
  const now = Date.now();
  for (const map of [loginAttempts, ipAttempts]) {
    for (const [k, v] of map) {
      if (isCounterExpired(v, now)) map.delete(k);
    }
  }

  if (n) logger.logInfoMessage(`[auth] - cleanupSessions: удалено сессий ${n}`);
  return n;
}

// ── Rate-limit helpers ──────────────────────────────────────────────────
function checkLoginLock(username, ip) {
  const now = Date.now();
  const u = loginAttempts.get(`u:${username}`);
  const i = ipAttempts.get(`i:${ip}`);
  if (u && u.count >= cfg.LOGIN_MAX_ATTEMPTS && u.until > now) {
    return { locked: true, retryAfter: Math.ceil((u.until - now) / 1000) };
  }
  if (i && i.count >= cfg.LOGIN_IP_MAX_ATTEMPTS && i.until > now) {
    return { locked: true, retryAfter: Math.ceil((i.until - now) / 1000) };
  }
  return { locked: false };
}

// Счётчик неудачных попыток. Сбрасывается, когда истекла блокировка
// или с первой попытки прошло больше LOGIN_WINDOW_MS.
function isCounterExpired(cur, now) {
  if (cur.until) return cur.until <= now;
  return now - cur.first > cfg.LOGIN_WINDOW_MS;
}

function bumpCounter(map, key, max, now) {
  let cur = map.get(key);
  if (!cur || isCounterExpired(cur, now)) cur = { count: 0, until: 0, first: now };
  cur.count++;
  if (cur.count >= max) cur.until = now + cfg.LOGIN_LOCK_MS;
  map.set(key, cur);
}

function recordLoginFailure(username, ip) {
  const now = Date.now();
  bumpCounter(loginAttempts, `u:${username}`, cfg.LOGIN_MAX_ATTEMPTS, now);
  bumpCounter(ipAttempts,    `i:${ip}`,       cfg.LOGIN_IP_MAX_ATTEMPTS, now);
}

function clearLoginFailures(username, ip) {
  loginAttempts.delete(`u:${username}`);
  ipAttempts.delete(`i:${ip}`);
}

// ── Логин ───────────────────────────────────────────────────────────────
async function loginUser(clientId, username, password, ip = 'unknown') {
  const uname = String(username || '').trim();
  if (!uname || !password) return { error: 'Не указан логин или пароль', code: 'MISSING_FIELDS' };

  const lock = checkLoginLock(uname, ip);
  if (lock.locked) {
    return { error: `Слишком много попыток. Повторите через ${lock.retryAfter} сек.`, code: 'LOCKED' };
  }

  let user;
  try {
    user = await userStore.verifyCredentials(uname, password);
  } catch (e) {
    // очередь проверок паролей переполнена (перебор) — не ошибка сервера
    if (e.code === 'PASSWORD_BUSY') return { error: 'Сервер занят, повторите вход через несколько секунд', code: 'BUSY' };
    throw e;
  }
  if (!user) {
    recordLoginFailure(uname, ip);
    return { error: 'Неверный логин или пароль', code: 'BAD_CREDENTIALS' };
  }

  clearLoginFailures(uname, ip);
  if (user.disabled) return { error: 'Учётная запись отключена', code: 'ACCOUNT_DISABLED' };
  userStore.recordLogin(user.username).catch((e) => logger.logErrorMessage(`[auth] - recordLogin: ${e.message}`));
  const token = issueToken(user);
  setSession(clientId, {
    userId: user.id,
    username: user.username,
    dID: user.dID,
    level: user.permissionLevel,
    tokenVersion: user.tokenVersion || 0,
    mustChangePassword: !!user.mustChangePassword,
  });

  logger.logInfoMessage(`[auth] - loginUser: ${uname} (${user.dID}, level=${user.permissionLevel})`);
  return {
    token,
    username: user.username,
    userlevel: user.permissionLevel,
    dID: user.dID,
    mustChangePassword: !!user.mustChangePassword,
    profile: userStore.toPublic(user),
  };
}

// ── Resume ──────────────────────────────────────────────────────────────
async function resumeSession(clientId, token) {
  try {
    const payload = verifyToken(token);
    const user = await userStore.findUser(payload.username);
    if (!user) return { error: 'Пользователь не найден', code: 'NO_USER' };
    if (user.disabled) return { error: 'Учётная запись отключена', code: 'ACCOUNT_DISABLED' };
    if ((user.tokenVersion || 0) !== (payload.tv || 0)) {
      return { error: 'Токен отозван', code: 'TOKEN_REVOKED' };
    }
    setSession(clientId, {
      userId: user.id,
      username: user.username,
      dID: user.dID,
      level: user.permissionLevel,
      tokenVersion: user.tokenVersion || 0,
      mustChangePassword: !!user.mustChangePassword,
    });
    return {
      token,
      username: user.username,
      userlevel: user.permissionLevel,
      dID: user.dID,
      mustChangePassword: !!user.mustChangePassword,
      profile: userStore.toPublic(user),
    };
  } catch (e) {
    return { error: 'Недействительный токен', code: 'BAD_TOKEN' };
  }
}

// ── Logout ──────────────────────────────────────────────────────────────
function logout(clientId) {
  const s = sessions.get(clientId);
  if (s) logger.logInfoMessage(`[auth] - logout: ${s.username}`);
  clearSession(clientId);
}

// ── Change own password ─────────────────────────────────────────────────
async function changeOwnPassword(clientId, oldPassword, newPassword) {
  const s = getSession(clientId);
  if (!s) return { error: 'Нет активной сессии', code: 'NO_SESSION' };
  try {
    const updated = await userStore.changePassword(s.username, oldPassword, newPassword);
    const token = issueToken(updated);
    s.tokenVersion = updated.tokenVersion || 0;
    s.mustChangePassword = false;
    return { token, message: 'Пароль изменён' };
  } catch (e) {
    return { error: e.message, code: e.code || 'CHANGE_ERROR' };
  }
}

// ── Сброс своего пароля (кнопка в профиле) ──────────────────────────────
// Пароль, заданный пользователем, удаляется — остаётся пароль по умолчанию (заданный
// администратором); при входе его нужно сменить или оставить. Сессии пользователя
// (включая текущую) завершает вызывающий после ответа клиенту.
async function resetOwnPassword(clientId) {
  const s = getSession(clientId);
  if (!s) return { error: 'Нет активной сессии', code: 'NO_SESSION' };
  try {
    await userStore.resetPassword(s.username);
    logger.logInfoMessage(`[auth] - resetOwnPassword: ${s.username}`);
    return { username: s.username, message: 'Пароль сброшен к паролю по умолчанию' };
  } catch (e) {
    const message = e.code === 'NO_DEFAULT_PASSWORD'
      ? 'Пароля по умолчанию нет — попросите администратора задать временный пароль'
      : e.message;
    return { error: message, code: e.code || 'RESET_ERROR' };
  }
}

// ── Refresh ─────────────────────────────────────────────────────────────
async function refresh(clientId) {
  const s = getSession(clientId);
  if (!s) return { error: 'Нет активной сессии', code: 'NO_SESSION' };
  const user = await userStore.findUser(s.username);
  if (!user) return { error: 'Пользователь не найден', code: 'NO_USER' };
  if (user.disabled || (user.tokenVersion || 0) !== s.tokenVersion) {
    clearSession(clientId);
    return { error: 'Токен отозван', code: 'TOKEN_REVOKED' };
  }
  touchSession(clientId);
  return { token: issueToken(user) };
}

// ── Профиль и сброс сессий ──────────────────────────────────────────────
async function getProfile(clientId) {
  const s = getSession(clientId);
  if (!s) return null;
  return userStore.toPublic(await userStore.findUser(s.username));
}

function invalidateUserSessions(username) {
  const n = String(username || '').trim().toLowerCase();
  let count = 0;
  for (const [id, s] of sessions) {
    if (String(s.username).toLowerCase() === n) {
      clearSession(id);
      count++;
    }
  }
  if (count) logger.logInfoMessage(`[auth] - invalidateUserSessions: ${username}, сессий ${count}`);
  return count;
}

// ── Права ───────────────────────────────────────────────────────────────
function requiredLevel(type, request) {
  const table = cfg.REQUIRED_LEVEL[type];
  if (!table) return null;
  return table[request] ?? table._default ?? null;
}

function hasLevel(clientId, type, request) {
  const s = getSession(clientId);
  if (!s) return false;
  const need = requiredLevel(type, request);
  if (need === null) return false;
  return s.level >= need;
}

// ── Главный middleware ──────────────────────────────────────────────────
// name — dID, указанный в сообщении. Для get/post он обязан совпадать с dID
// сессии: пользователь работает только с данными своего источника.
function checkMessageAccess(clientId, type, request, name) {
  // 1. Публичные auth-запросы
  if (type === 'auth' && cfg.PUBLIC_AUTH_REQUESTS.has(request)) return { ok: true };

  // 2. Остальные auth — нужна сессия
  if (type === 'auth') {
    const s = getSession(clientId);
    if (!s) return { ok: false, code: 'NO_SESSION', message: 'Не авторизован' };
    if (isSessionTimedOut(clientId)) {
      clearSession(clientId);
      return { ok: false, code: 'TIMEOUT', message: 'Сессия истекла' };
    }
    return { ok: true };
  }

  // 3. Остальное — сессия + уровень
  const s = getSession(clientId);
  if (!s) return { ok: false, code: 'NO_SESSION', message: 'Не авторизован' };
  if (isSessionTimedOut(clientId)) {
    clearSession(clientId);
    return { ok: false, code: 'TIMEOUT', message: 'Сессия истекла' };
  }
  // Пока временный пароль не сменён или не подтверждён (changePassword с тем же паролем),
  // доступны только auth-запросы (changePassword, logout, refresh, profile).
  if (s.mustChangePassword) {
    return { ok: false, code: 'MUST_CHANGE_PASSWORD', message: 'Необходимо сменить пароль' };
  }
  if (!hasLevel(clientId, type, request)) {
    logger.logErrorMessage(`[auth] - FORBIDDEN: ${s.username} (level=${s.level}) -> ${type}/${request}`);
    return { ok: false, code: 'FORBIDDEN', message: 'Недостаточно прав' };
  }
  if (name !== s.dID) {
    logger.logErrorMessage(`[auth] - FORBIDDEN_DID: ${s.username} (dID=${s.dID}) -> ${type}/${request} для dID=${name}`);
    return { ok: false, code: 'FORBIDDEN_DID', message: 'Нет доступа к этому источнику данных' };
  }
  touchSession(clientId);
  return { ok: true };
}

module.exports = {
  issueToken, verifyToken,
  loginUser, resumeSession, logout, refresh, changeOwnPassword, resetOwnPassword,
  getProfile, invalidateUserSessions,
  getSession, setSession, clearSession, touchSession, isSessionTimedOut, cleanupSessions,
  _loginAttempts: loginAttempts, _ipAttempts: ipAttempts,
  hasLevel, requiredLevel, checkMessageAccess,
};