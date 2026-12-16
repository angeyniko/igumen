// validate.js
// Валидация входящих WebSocket-сообщений.
//
//   1. validType  — «грубый» фильтр по полю type (для каждого входящего сообщения).
//   2. validPost  — каркас post-сообщения: type, request, name, payload (object).
//                   Поля внутри payload зависят от request и проверяются в handlePost.
//   3. isSafeKey / assertSafeKeys — ключи, которые используются как имена свойств
//                   объектов конфигурации (room, param, item_name, …). Запрещают
//                   __proto__/constructor/prototype (prototype pollution).
//   4. checkSetpointValue — проверка значения уставки по init.limits конфигурации.
//   5. redactMessage — копия сообщения без паролей и токенов, для логов.
'use strict';

const Joi = require('joi');
const logger = require('./logger.js');

// ─────────────────────────────────────────────────────────────────────────
// 1. validType
// ─────────────────────────────────────────────────────────────────────────
const schemaType = Joi.object({
  type: Joi.string()
    .valid('response', 'config', 'post', 'get', 'req', 'set', 'init', 'auth', 'log')
    .required()
}).unknown(true);

function validType(message) {
  const { error, value } = schemaType.validate(message);
  if (error) {
    logger.logDevMessage(`[validate] - Ошибка валидации type: ${error.message}`);
    return { error };
  }
  return { value };
}

// ─────────────────────────────────────────────────────────────────────────
// 2. validPost
// ─────────────────────────────────────────────────────────────────────────
const postSchema = Joi.object({
  type:    Joi.string().valid('post').required(),
  request: Joi.string().min(1).max(64).required(),
  name:    Joi.string().min(1).max(64).required(),
  // Пустой объект допустим: wsConnect, sensors приходят без полезной нагрузки.
  payload: Joi.object().required()
}).unknown(true);

function validPost(message) {
  const { error, value } = postSchema.validate(message);
  if (error) {
    logger.logDevMessage(`[validate] - Ошибка валидации POST: ${error.message}`);
    return { error };
  }
  return { status: 'ok', value };
}

function validConfig() {
  return 'ok';
}

// ─────────────────────────────────────────────────────────────────────────
// 3. Безопасные ключи объектов
// ─────────────────────────────────────────────────────────────────────────
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_KEY_LEN = 128;

function isSafeKey(key) {
  return typeof key === 'string'
    && key.length > 0
    && key.length <= MAX_KEY_LEN
    && !FORBIDDEN_KEYS.has(key);
}

// Проверяет все переданные ключи. undefined/null пропускаются — обязательность
// полей проверяет вызывающий код.
function assertSafeKeys(keys) {
  for (const [name, key] of Object.entries(keys)) {
    if (key === undefined || key === null) continue;
    if (!isSafeKey(key)) {
      const e = new Error(`Недопустимое значение поля ${name}`);
      e.code = 'BAD_KEY';
      throw e;
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────
// 4. Значение уставки
// ─────────────────────────────────────────────────────────────────────────
// Лимиты ищутся так же, как на клиенте (sortParams.setLimits):
//   config.init.limits[key] → config.init.limits.Default.
// Булевы значения допустимы всегда (переключатели). Числовые — только в
// пределах [low, high]. Если подходящих числовых лимитов нет — проверяется
// только то, что значение — конечное число.
function checkSetpointValue(config, key, value) {
  if (typeof value === 'boolean') return { ok: true, value };

  const num = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof num !== 'number' || !Number.isFinite(num)) {
    return { ok: false, code: 'BAD_VALUE', message: 'Значение уставки должно быть числом' };
  }

  const all = config?.init?.limits || {};
  const lim = (key !== undefined && Object.prototype.hasOwnProperty.call(all, key)) ? all[key] : all.Default;
  const low = Number(lim?.low);
  const high = Number(lim?.high);
  if (Number.isFinite(low) && Number.isFinite(high) && (num < low || num > high)) {
    return {
      ok: false,
      code: 'OUT_OF_RANGE',
      message: `Значение ${num} вне допустимого диапазона [${low}; ${high}]`,
    };
  }
  return { ok: true, value: num };
}

// ─────────────────────────────────────────────────────────────────────────
// 5. Маскирование секретов для логов
// ─────────────────────────────────────────────────────────────────────────
const SECRET_FIELDS = new Set(['password', 'oldPassword', 'newPassword', 'token']);

function redact(value, depth = 0) {
  if (depth > 5 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SECRET_FIELDS.has(k) ? '***' : redact(v, depth + 1);
  }
  return out;
}

// Принимает объект, строку или Buffer. Возвращает строку для логов.
function redactMessage(message) {
  let obj = message;
  if (Buffer.isBuffer(message) || typeof message === 'string') {
    try {
      obj = JSON.parse(message.toString('utf8'));
    } catch {
      return '<не JSON>';
    }
  }
  try {
    return JSON.stringify(redact(obj));
  } catch {
    return '<не сериализуется>';
  }
}

module.exports = {
  validType,
  validConfig,
  validPost,
  isSafeKey,
  assertSafeKeys,
  checkSetpointValue,
  redact,
  redactMessage,
};
