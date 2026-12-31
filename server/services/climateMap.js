// services/climateMap.js
// Кондиционеры (и другие климатические установки) из карты Modbus TCP (docs/climate.md).
//
//   Тег карты может принадлежать установке: "climate": { "unit": "K1", "role": "mode" }.
//   По этим тегам сервер собирает описание установок и кладёт его в <dID>.json → config.climate:
//     climate: { K1: { title, room, points: { power: { room, section, item, writable, level }, mode: { …, options }, … } } }
//   Приложение строит по нему панель кондиционера, сервер — проверяет команды записи.
//
//   Поля тега, которые проверяются при записи из приложения и сценариев (любой тег, не только климат):
//     options  — [{ value, label }]: допустимы только эти значения (режим, скорость)
//     min, max — диапазон значения; step — шаг от min (уставка в целых градусах — step 1)
//     level    — минимальный уровень пользователя для записи из приложения (по умолчанию 1)
'use strict';

// Роли тегов установки. Записывать из приложения можно только WRITE_ROLES.
// syncErr — маска команд, которые кондиционер не принял (бит 0 статус, 1 режим, 2 скорость, 3 уставка);
// source — кто последним менял режим (1 пульт, 2 меню ПЛК, 3 приложение, 4 автоматика ПЛК)
const ROLES = ['power', 'mode', 'fan', 'setpoint', 'temp', 'link', 'auto', 'errStatus', 'errCode', 'syncErr', 'source'];
const WRITE_ROLES = ['auto', 'power', 'mode', 'fan', 'setpoint'];
// Подписи ролей — для сообщений об ошибках записи
const ROLE_TITLES = {
  power: 'Статус', mode: 'Режим', fan: 'Скорость вентилятора', setpoint: 'Уставка',
  temp: 'Температура', link: 'Связь', auto: 'Автоуправление', errStatus: 'Статус ошибки', errCode: 'Код ошибки',
  syncErr: 'Не принятые команды', source: 'Последнее изменение',
};
const UNIT_RE = /^[A-Za-z0-9_-]{1,32}$/;
const EPS = 1e-6;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// Проверка полей тега карты. Возвращает текст ошибки или null; тег с ошибкой мост пропускает.
function validateTagFields(raw) {
  if (raw.climate !== undefined) {
    const c = raw.climate;
    if (!c || typeof c !== 'object' || !UNIT_RE.test(String(c.unit || ''))) {
      return 'climate.unit — латиница, цифры, «_» или «-» (до 32 символов)';
    }
    if (!ROLES.includes(c.role)) return `climate.role — одно из: ${ROLES.join(', ')}`;
  }
  if (raw.options !== undefined) {
    if (!Array.isArray(raw.options) || !raw.options.length) return 'options — непустой список { value, label }';
    const seen = new Set();
    for (const o of raw.options) {
      if (!o || !isNum(o.value) || typeof o.label !== 'string' || !o.label.trim()) {
        return 'options — элементы { value: число, label: текст }';
      }
      if (seen.has(o.value)) return `options — значение ${o.value} повторяется`;
      seen.add(o.value);
    }
  }
  for (const f of ['min', 'max', 'step']) {
    if (raw[f] !== undefined && !isNum(raw[f])) return `${f} — число`;
  }
  if (isNum(raw.min) && isNum(raw.max) && raw.min > raw.max) return 'min больше max';
  if (raw.step !== undefined && raw.step <= 0) return 'step — больше нуля';
  if (raw.level !== undefined && ![1, 2, 3].includes(raw.level)) return 'level — 1, 2 или 3';
  return null;
}

// Значение для записи в тег: { ok, value } или { ok: false, code, message }
function checkWriteValue(tag, input) {
  const name = tag.label || tag.item_name;
  if (typeof input === 'boolean') {
    if (tag.options || isNum(tag.min) || isNum(tag.max)) {
      return { ok: false, code: 'BAD_VALUE', message: `«${name}»: нужно число, а не вкл/выкл` };
    }
    return { ok: true, value: input };
  }
  const num = typeof input === 'string' && input.trim() !== '' ? Number(input) : input;
  if (!isNum(num)) return { ok: false, code: 'BAD_VALUE', message: `«${name}»: некорректное значение ${input}` };

  if (tag.options && !tag.options.some((o) => o.value === num)) {
    const list = tag.options.map((o) => `${o.value} — ${o.label}`).join(', ');
    return { ok: false, code: 'BAD_OPTION', message: `«${name}»: недопустимое значение ${num} (допустимы: ${list})` };
  }
  if ((isNum(tag.min) && num < tag.min - EPS) || (isNum(tag.max) && num > tag.max + EPS)) {
    return {
      ok: false,
      code: 'OUT_OF_RANGE',
      message: `«${name}»: значение ${num} вне диапазона [${tag.min ?? '−∞'}; ${tag.max ?? '+∞'}]`,
    };
  }
  if (isNum(tag.step)) {
    const steps = (num - (isNum(tag.min) ? tag.min : 0)) / tag.step;
    if (Math.abs(steps - Math.round(steps)) > EPS) {
      return { ok: false, code: 'BAD_STEP', message: `«${name}»: значение ${num} не кратно шагу ${tag.step}` };
    }
  }
  return { ok: true, value: num };
}

// Хватает ли уровня пользователя для записи в тег. level === null — команда сценария
// (уровень автора проверяется при сохранении сценария, см. scenarioService).
function levelAllows(tag, level) {
  if (level === null || level === undefined) return true;
  return level >= (tag.level || 1);
}

// Описание установок по нормализованным тегам: { [dID]: { [unit]: { title, room, points } } }
function buildClimate(tags, titles = {}) {
  const byDID = {};
  for (const t of tags) {
    if (!t.climate) continue;
    const { unit, role } = t.climate;
    const units = (byDID[t.dID] ||= {});
    const u = (units[unit] ||= { title: titles[unit] || `Кондиционер ${unit}`, room: t.room, points: {} });
    if (u.points[role]) continue; // одна роль — один тег (дубликат отмечает мост)
    const point = { room: t.room, section: t.request, item: t.item_name, writable: Boolean(t.writable) && WRITE_ROLES.includes(role) };
    if (point.writable) point.level = t.level || 1;
    if (t.options) point.options = t.options.map((o) => ({ value: o.value, label: o.label }));
    for (const f of ['min', 'max', 'step']) if (isNum(t[f])) point[f] = t[f];
    u.points[role] = point;
    // Комната установки — комната тега питания (или первого тега, если питания нет)
    if (role === 'power') u.room = t.room;
  }
  return byDID;
}

// Параметры, которые можно менять из приложения (кроме точек кондиционеров — они в описании установок):
// { [dID]: { "<room>|<section>|<item>": { level } } }. Приложение открывает по ним редактирование плашки
// (вкладка «Общие настройки»); проверку при записи всё равно делает мост (levelAllows, checkWriteValue).
function buildControls(tags) {
  const byDID = {};
  for (const t of tags) {
    if (!t.writable || t.climate) continue;
    (byDID[t.dID] ||= {})[`${t.room}|${t.request}|${t.item_name}`] = { level: t.level || 1 };
  }
  return byDID;
}

// Уровень для записи в точку room|item по описанию установок config.climate и записываемых
// параметров config.controls (для сценариев)
function requiredLevels(climate, controls) {
  const out = {};
  for (const u of Object.values(climate || {})) {
    for (const p of Object.values(u?.points || {})) {
      if (p && p.writable && p.level > 1) out[`${p.room}|${p.item}`] = p.level;
    }
  }
  for (const [key, c] of Object.entries(controls || {})) {
    const [room, , item] = key.split('|');
    if (room && item && c?.level > 1) out[`${room}|${item}`] = c.level;
  }
  return out;
}

module.exports = {
  ROLES, WRITE_ROLES, ROLE_TITLES, validateTagFields, checkWriteValue, levelAllows, buildClimate, buildControls, requiredLevels,
};
