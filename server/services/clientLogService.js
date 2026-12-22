// services/clientLogService.js — журнал ошибок приложения (клиента).
//
//   post/clientLog { level, source, message, route, version } ─▶ add() ─▶ буфер в памяти
//   таймер раз в CLIENT_LOG_FLUSH_SEC (по умолчанию 300 с) ─▶ flush() ─▶ дозапись в CLIENT_LOG_FILE
//   остановка сервера ─▶ stop() ─▶ flush() сразу
//
// Редкая запись бережёт SD-карту. Файл — JSON Lines (одна запись — одна строка):
//   {"time":"…","level":"error","user":"ivan","dID":"…","source":"vue","route":"/","version":"3.0.0","message":"…"}
// Защита от переполнения: не больше MAX_PER_SESSION записей от одного соединения за период
// и не больше MAX_BUFFER в буфере; отброшенные считаются и пишутся строкой {"dropped": N}.
// Файл больше CLIENT_LOG_MAX_KB — переименовывается в <файл>.1 (предыдущая копия удаляется).
'use strict';

require('./env');
const fs = require('fs');
const path = require('path');
const logger = require('./logger.js');

const LEVELS = new Set(['error', 'warn']);
const SOURCES = new Set(['vue', 'window', 'promise', 'store', 'websocket']);
const MAX_MESSAGE = 1000;
const MAX_FIELD = 200;
const MAX_BUFFER = 500;
const MAX_PER_SESSION = 20;

const clamp = (v, min, max, def) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.max(min, Math.min(max, n)) : def;
};

// Управляющие символы убираются, длина ограничивается
function cleanText(value, max) {
  if (value === undefined || value === null) return '';
  const s = String(value).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function createClientLog({
  filePath,
  flushMs,
  maxBytes,
  maxBuffer = MAX_BUFFER,
  maxPerSession = MAX_PER_SESSION,
  fsp = fs.promises,
  now = () => new Date(),
}) {
  let buffer = [];
  let dropped = 0;
  let perSession = new Map();
  let timer = null;
  let flushing = Promise.resolve();

  // session — сессия соединения (auth.getSession); key — идентификатор соединения
  function add(key, session, payload = {}) {
    const message = cleanText(payload.message, MAX_MESSAGE);
    if (!message) return false;
    const count = perSession.get(key) || 0;
    if (count >= maxPerSession || buffer.length >= maxBuffer) {
      dropped += 1;
      return false;
    }
    perSession.set(key, count + 1);
    const entry = {
      time: now().toISOString(),
      level: LEVELS.has(payload.level) ? payload.level : 'error',
      user: session?.username || '',
      dID: session?.dID || '',
      source: SOURCES.has(payload.source) ? payload.source : 'other',
      route: cleanText(payload.route, MAX_FIELD),
      version: cleanText(payload.version, MAX_FIELD),
      message,
    };
    buffer.push(entry);
    logger.logDevMessage(`[clientLog] - ${entry.user}: ${entry.source}: ${message}`);
    return true;
  }

  async function rotateIfNeeded() {
    try {
      const { size } = await fsp.stat(filePath);
      if (size < maxBytes) return;
      await fsp.rm(`${filePath}.1`, { force: true });
      await fsp.rename(filePath, `${filePath}.1`);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }

  async function writeOut() {
    const entries = buffer;
    const lost = dropped;
    buffer = [];
    dropped = 0;
    perSession = new Map();
    if (!entries.length && !lost) return 0;
    const lines = entries.map((e) => JSON.stringify(e));
    if (lost) lines.push(JSON.stringify({ time: now().toISOString(), dropped: lost }));
    try {
      await fsp.mkdir(path.dirname(filePath), { recursive: true });
      await rotateIfNeeded();
      await fsp.appendFile(filePath, `${lines.join('\n')}\n`, 'utf8');
      return entries.length;
    } catch (e) {
      // Не записалось — вернём в буфер (в пределах лимита), повторим в следующий раз
      buffer = entries.concat(buffer).slice(-maxBuffer);
      dropped += lost;
      logger.logErrorMessage(`[clientLog] - запись ${filePath}: ${e.message}`);
      return 0;
    }
  }

  // Записи идут по очереди: таймер и остановка не пишут одновременно
  function flush() {
    flushing = flushing.then(writeOut, writeOut);
    return flushing;
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => { flush(); }, flushMs);
    timer.unref?.();
  }

  async function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    return flush();
  }

  const pending = () => buffer.length;

  return { add, flush, start, stop, pending };
}

let instance = null;

function get() {
  if (!instance) {
    const dataDir = path.resolve(process.env.DATA_DIR || './configData');
    instance = createClientLog({
      filePath: path.resolve(process.env.CLIENT_LOG_FILE || path.join(dataDir, 'logs', 'client.log')),
      flushMs: clamp(process.env.CLIENT_LOG_FLUSH_SEC, 15, 3600, 300) * 1000,
      maxBytes: clamp(process.env.CLIENT_LOG_MAX_KB, 16, 102400, 1024) * 1024,
    });
  }
  return instance;
}

module.exports = { createClientLog, get };
