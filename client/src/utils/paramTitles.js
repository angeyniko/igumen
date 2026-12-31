// utils/paramTitles.js
// Названия и подписи значений параметров (server/docs/param-titles.md), ключ — "<room>|<section>|<item>":
//   labels — подписи по умолчанию из server/paramLabels.json: { key: { title?, values?: { "1": "Включено" } } }
//   items  — свои названия пользователей (уровень 3): { key: title }; важнее подписи по умолчанию.
// Накладываются на конфигурацию объекта: room._meta["<section>|<item>"].title / .values — их читают плашки
// (MainBody), сценарии (scenarioModel.pointOptions) и экран уведомления. Наложение повторяется после
// каждой новой конфигурации и снимается без перезапроса: прежние title и values хранятся в _overlay.

export const titleKey = (room, section, item) => `${room}|${section}|${item}`;

const OVERLAY = '_overlay';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Снять прежнее наложение: вернуть title / values, которые были до него
function restore(config) {
  for (const room of Object.values(config)) {
    const meta = isObj(room) ? room._meta : null;
    if (!isObj(meta)) continue;
    for (const [k, m] of Object.entries(meta)) {
      if (!m?.[OVERLAY]) continue;
      const { [OVERLAY]: base, ...rest } = m;
      delete rest.title;
      delete rest.values;
      delete rest.customTitle;
      if (base.title !== undefined) rest.title = base.title;
      if (base.values !== undefined) rest.values = base.values;
      if (Object.keys(rest).length) meta[k] = rest;
      else delete meta[k];
    }
  }
}

function patch(config, key, fields) {
  const [roomKey, section, item] = String(key).split('|');
  const room = config[roomKey];
  if (!isObj(room) || !section || !item) return;
  if (!isObj(room._meta)) room._meta = {};
  const k = `${section}|${item}`;
  const prev = room._meta[k] || {};
  const next = prev[OVERLAY] ? { ...prev } : { ...prev, [OVERLAY]: { title: prev.title, values: prev.values } };
  room._meta[k] = Object.assign(next, fields);
}

// config меняется на месте (состояние Vuex — в мутации)
export function overlayTitles(config, items = {}, labels = {}) {
  if (!isObj(config)) return config;
  restore(config);
  for (const [key, label] of Object.entries(labels || {})) {
    if (!isObj(label)) continue;
    const fields = {};
    if (label.title) fields.title = label.title;
    if (isObj(label.values) && Object.keys(label.values).length) fields.values = label.values;
    if (Object.keys(fields).length) patch(config, key, fields);
  }
  for (const [key, title] of Object.entries(items || {})) {
    if (title) patch(config, key, { title, customTitle: true });
  }
  return config;
}

// Подпись значения по meta.values: вкл/выкл (ON/OFF, true/false) — ключи «1» / «0»; нет подписи — null
export function valueLabel(values, value) {
  if (!isObj(values) || value === null || value === undefined || value === '') return null;
  let key;
  if (value === 'ON' || value === true) key = '1';
  else if (value === 'OFF' || value === false) key = '0';
  else key = String(Number(value));
  return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null;
}

// Варианты значения для выбора (уведомления, сценарии, редактирование плашки): [{ value, label }]
export function valueOptions(values) {
  if (!isObj(values)) return null;
  const list = Object.entries(values)
    .map(([v, label]) => ({ value: Number(v), label }))
    .filter((o) => Number.isFinite(o.value) && o.label)
    .sort((a, b) => a.value - b.value);
  return list.length ? list : null;
}
