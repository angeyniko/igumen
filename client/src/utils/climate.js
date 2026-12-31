// src/utils/climate.js
// Кондиционеры объекта: описание из конфигурации (config.climate, его собирает сервер по карте Modbus,
// server/docs/climate.md) и значения их точек.
//
//   config.climate = { K1: { title, room, points: { power, mode, fan, setpoint, temp, link, auto, errStatus, errCode,
//                                                    syncErr, source } } }
//   точка: { room, section, item, writable, level?, options?: [{ value, label }], min?, max?, step? }
//
// Записывать можно только точки writable; уровень пользователя — не ниже point.level
// (сервер проверяет то же самое и отвечает modbusWriteError с кодом FORBIDDEN).

export const CLIMATE_KEY = 'climate';

// Роли точек на панели (порядок блоков) и их подписи
export const CONTROL_ROLES = ['auto', 'power', 'setpoint', 'mode', 'fan'];
export const ROLE_TITLES = {
  power: 'Статус',
  setpoint: 'Уставка',
  mode: 'Режим',
  fan: 'Скорость вентилятора',
  temp: 'Температура',
  link: 'Связь',
  auto: 'Автоуправление',
  errStatus: 'Статус ошибки',
  errCode: 'Код ошибки',
  syncErr: 'Не принятые команды',
  source: 'Последнее изменение',
};

// Маска «кондиционер не принял команду ПЛК» (роль syncErr, функция ПЛК REJ_MASK): бит → параметр
export const SYNC_ERR_BITS = [[1, 'статус'], [2, 'режим'], [4, 'скорость'], [8, 'уставка']];
// Кто последним менял режим (роль source, выход HVAC_SYNC.uSource)
export const SOURCE_LABELS = { 1: 'пульт кондиционера', 2: 'меню ПЛК', 3: 'приложение', 4: 'автоматика ПЛК' };

const ROOM_KEY_RE = /^room\d+$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Ключ точки для поиска и ожидания подтверждения: room|item
export const pointKey = (point) => `${point.room}|${point.item}`;

// Установки объекта: [{ id, title, room, points }] (точки без room/section/item отбрасываются)
export function climateUnits(config) {
  const block = config?.[CLIMATE_KEY];
  if (!isObj(block)) return [];
  const units = [];
  for (const [id, raw] of Object.entries(block)) {
    if (!isObj(raw) || !isObj(raw.points)) continue;
    const points = {};
    for (const [role, p] of Object.entries(raw.points)) {
      if (isObj(p) && ROOM_KEY_RE.test(String(p.room)) && p.section && p.item) points[role] = p;
    }
    if (!Object.keys(points).length) continue;
    units.push({ id, title: raw.title || `Кондиционер ${id}`, room: raw.room, points });
  }
  return units;
}

export function findUnit(config, id) {
  return climateUnits(config).find((u) => u.id === id) || null;
}

// Точка room|section|item → { unitId, role, point } (плашки главного экрана открывают по ней панель)
export function climateIndex(config) {
  const index = {};
  for (const unit of climateUnits(config)) {
    for (const [role, point] of Object.entries(unit.points)) {
      index[`${point.room}|${point.section}|${point.item}`] = { unitId: unit.id, role, point };
    }
  }
  return index;
}

// Точка room|item → { role, point } (сценарии и уведомления: выбор из вариантов, уровень записи)
export function climatePoints(config) {
  const out = {};
  for (const unit of climateUnits(config)) {
    for (const [role, point] of Object.entries(unit.points)) out[pointKey(point)] = { role, point };
  }
  return out;
}

// Текущее значение точки из конфигурации (undefined — значения ещё нет)
export function pointValue(config, point) {
  const entry = point ? config?.[point.room]?.[point.section]?.[point.item] : undefined;
  return isObj(entry) ? entry.value : entry;
}

// Вкл/выкл: с ПЛК приходит 1/0, из других источников — true/false или 'ON'/'OFF'
export function isOn(value) {
  if (value === true || value === 'ON') return true;
  if (value === false || value === 'OFF' || value === null || value === undefined || value === '') return false;
  return Number(value) !== 0 && !Number.isNaN(Number(value));
}

// Подпись варианта (режим, скорость); нет варианта — само значение
export function optionLabel(point, value) {
  if (value === null || value === undefined || value === '') return '—';
  const option = (point?.options || []).find((o) => o.value === Number(value));
  return option ? option.label : String(value);
}

// Совпадает ли значение точки с ожидаемым (ПЛК отдаёт 1/0 вместо true/false, числа — строкой)
export function sameValue(role, a, b) {
  if (a === undefined || a === null || b === undefined || b === null) return false;
  if (role === 'power') return isOn(a) === isOn(b);
  // Параметр общих настроек: вкл/выкл может прийти как true/false или 'ON'/'OFF'
  const flag = (v) => typeof v === 'boolean' || v === 'ON' || v === 'OFF';
  if (role === 'control' && (flag(a) || flag(b))) return isOn(a) === isOn(b);
  return Number(a) === Number(b);
}

// Можно ли пользователю этого уровня менять точку
export function canWrite(point, level) {
  return Boolean(point?.writable) && (Number(level) || 0) >= (point.level || 1);
}

// Параметры, которые кондиционер не принял: ['режим', 'скорость']; маски нет или 0 — []
export function syncErrList(value) {
  const mask = Number(value);
  if (!Number.isFinite(mask) || mask <= 0) return [];
  return SYNC_ERR_BITS.filter(([bit]) => (mask & bit) !== 0).map(([, name]) => name);
}

// Сводка установки для плашки «Состояние K1» (вкладка «Состояние устройств»), по важности:
// нет связи → ошибка кондиционера → не принял команду → включён / выключен.
// tone — 'alarm' (нет связи, ошибка), 'warning' (не принял команду) или '';
// state — цвет иконки плашки: alarm (красный), warn (жёлтый), ok (включён — зелёный), standby (выключен — оранжевый).
export function unitSummary(config, unit) {
  const value = (role) => pointValue(config, unit?.points?.[role]);
  const link = value('link');
  if (unit?.points?.link && link !== undefined && link !== null && !isOn(link)) return { text: 'Нет связи', tone: 'alarm', state: 'alarm' };
  const err = value('errStatus');
  if (err !== undefined && err !== null && Number(err) !== 0) {
    const code = value('errCode');
    return { text: code !== undefined && code !== null && Number(code) !== 0 ? `Ошибка ${code}` : 'Ошибка', tone: 'alarm', state: 'alarm' };
  }
  if (syncErrList(value('syncErr')).length) return { text: 'Не принял команду', tone: 'warning', state: 'warn' };
  const power = value('power');
  if (power === undefined || power === null) return { text: '—', tone: '', state: '' };
  return isOn(power)
    ? { text: 'Включён', tone: '', state: 'ok' }
    : { text: 'Выключен', tone: '', state: 'standby' };
}
