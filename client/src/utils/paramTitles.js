// utils/paramTitles.js
// Названия и подписи значений параметров (server/docs/param-titles.md), ключ — "<room>|<section>|<item>":
//   labels — подписи по умолчанию из server/paramLabels.json:
//            { key: { title?, values?: { "1": "Включено" }, icons?: { "1": { icon?, state?, spin? } } } }
//   items  — свои названия пользователей (уровень 3): { key: title }; важнее подписи по умолчанию.
// Накладываются на конфигурацию объекта: room._meta["<section>|<item>"].title / .values / .icons — их читают плашки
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
      delete rest.icons;
      delete rest.customTitle;
      if (base.title !== undefined) rest.title = base.title;
      if (base.values !== undefined) rest.values = base.values;
      if (base.icons !== undefined) rest.icons = base.icons;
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
  const next = prev[OVERLAY] ? { ...prev } : { ...prev, [OVERLAY]: { title: prev.title, values: prev.values, icons: prev.icons } };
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
    if (isObj(label.icons) && Object.keys(label.icons).length) fields.icons = label.icons;
    if (Object.keys(fields).length) patch(config, key, fields);
  }
  for (const [key, title] of Object.entries(items || {})) {
    if (title) patch(config, key, { title, customTitle: true });
  }
  return config;
}

// Ключ значения в values / icons: вкл/выкл (ON/OFF, true/false) — «1» / «0», число — его запись
function valueKey(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value === 'ON' || value === true) return '1';
  if (value === 'OFF' || value === false) return '0';
  return String(Number(value));
}

// Подпись значения по meta.values; нет подписи — null
export function valueLabel(values, value) {
  const key = valueKey(value);
  if (!isObj(values) || key === null) return null;
  return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null;
}

// Иконка плашки по meta.icons: { icon?, state?, spin? }; нет — null
export function valueIcon(icons, value) {
  const key = valueKey(value);
  if (!isObj(icons) || key === null || !isObj(icons[key])) return null;
  return icons[key];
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
