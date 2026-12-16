'use strict';

require('./env');

// Уровни по возрастанию «тишины»: dev < info < warn < error < silent.
// Ошибки печатаются на всех уровнях, кроме silent.
const LEVELS = { dev: 0, info: 1, warn: 2, error: 3, silent: 4 };
const ALIASES = { debug: 'dev', production: 'info', prod: 'info' };

let current = LEVELS.info;

function resolveLevel(raw) {
  const name = String(raw || 'info').toLowerCase();
  return LEVELS[ALIASES[name] ?? name] ?? LEVELS.info;
}

function initLogging(level = process.env.LOG_LEVEL) {
  current = resolveLevel(level);
}

const enabled = (name) => current <= LEVELS[name];

function logDevMessage(message, ...args) {
  if (enabled('dev')) console.log(`[DEV] ${message}`, ...args);
}

function logInfoMessage(message, ...args) {
  if (enabled('info')) console.log(`${message}`, ...args);
}

function logWarnMessage(message, ...args) {
  if (enabled('warn')) console.warn(`[WARN] ${message}`, ...args);
}

function logErrorMessage(message, ...args) {
  if (enabled('error')) console.error(`[ERROR] ${message}`, ...args);
}

initLogging();

module.exports = {
  LEVELS,
  initLogging,
  resolveLevel,
  logDev: () => enabled('dev'),
  logInfo: () => enabled('info'),
  logWarn: () => enabled('warn'),
  logError: () => enabled('error'),
  logDevMessage,
  logInfoMessage,
  logWarnMessage,
  logErrorMessage,
};
