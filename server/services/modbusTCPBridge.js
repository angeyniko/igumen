// services/modbusTCPBridge.js
// Мост между ModBusTCPManager и существующим потоком сообщений сервера.
//
//  Modbus slave --poll--> decode --> {type:'post', ...} --> addMessageToQueue (запись в config-файл)
//                                                       \-> broadcast (VUE / NodeRED)
//  VUE 'post' --> handleCommand --> encode --> Modbus write --> publish (подтверждение всем VUE)
//
// Формат сообщений полностью совпадает с тем, что присылает NodeRED,
// поэтому VUE и handlePostNodeRED ничего не знают про Modbus.
//
// Конфигурация (conf.env):
//   MODBUS_DID      — dID пользователя, в чей файл <DATA_DIR>/<dID>.json пишем.
//   MODBUS_DEVICE   — id устройства из MODBUS_DEVICES, к которому привязана карта.
//   MODBUS_MAP_FILE — путь к карте тегов (по умолчанию <DATA_DIR>/modbusMap.json).
//
// Формат публикации:
//   item_type приводится к VUE-контракту:
//     dTemp|dHum|xStatus -> 'num'
//     dBool              -> 'bool'
//   Так VUE-компонент MainBody корректно отображает значения (иначе getSensorValue
//   возвращает null для неизвестных типов, и карточка остаётся без значения).

'use strict';

const fs = require('fs');
const path = require('path');
const modbusManager = require('../classes/modBusTCPManager');
const wsManager = require('../classes/wsManager');
const { addMessageToQueue } = require('./messageStore.js');
const { updateConfig } = require('./configStore');
const climateMap = require('./climateMap.js');
const logger = require('./logger.js');

const BRIDGE_ID = 'modbus-bridge';

const TABLES = {
  coil:     { read: 'readCoils',            bits: true,  maxSpan: 1000, writable: true  },
  discrete: { read: 'readDiscreteInputs',   bits: true,  maxSpan: 1000, writable: false },
  holding:  { read: 'readHoldingRegisters', bits: false, maxSpan: 100,  writable: true  },
  input:    { read: 'readInputRegisters',   bits: false, maxSpan: 100,  writable: false }
};
const WIDTH = { bool: 1, uint16: 1, int16: 1, uint32: 2, int32: 2, float32: 2 };

let cfg = { pollInterval: 1000, republishMs: 60000, maxGap: 0 };
let broadcastFn = null;
let broadcastTargets;
const tagIndex = new Map();
const blocks = new Map();
const pollErrors = new Map();

// ---------------------------------------------------------------------------
// Конвертация item_type -> VUE-тип ('num' | 'bool')
// ---------------------------------------------------------------------------
// VUE-компоненты (MainBody → getSensorValue) распознают только 'num' и 'bool'.
// Всё остальное они возвращают как null (карточка без значения).
// Здесь приводим физические типы тегов к контракту VUE.
function toVueType(itemType) {
  switch (itemType) {
    case 'dTemp':
    case 'dHum':
    case 'xStatus':
    case 'sTemp':
    case 'sHum':
      return 'num';
    case 'dBool':
      return 'bool';
    default:
      // Если тег уже в формате VUE ('num'/'bool'/...) — оставляем как есть
      return itemType;
  }
}

// ---------------------------------------------------------------------------
// Теги
// ---------------------------------------------------------------------------
const tagKey = (dID, request, room, item) => `${dID}|${request}|${room}|${item}`;

function normalizeTag(raw, i, { scale: defaultScale = 1, offset: defaultOffset = 0 } = {}, defaultDID, defaultDeviceId) {
  const t = {
    request: 'sensors', dataType: null, decimals: 3,
    deadband: 0, writable: false, wordOrder: 'BE', item_type: '', title: '', group: '',
    ...raw
  };
  t.scale  = raw.scale  ?? defaultScale;
  t.offset = raw.offset ?? defaultOffset;
  t.dID      = raw.dID      ?? defaultDID;
  t.deviceId = raw.deviceId ?? defaultDeviceId;

  const fail = (msg) => {
    logger.logErrorMessage(`[modbusBridge] - тег #${i} (${raw?.item_name}): ${msg}`);
    return null;
  };

  for (const f of ['deviceId', 'dID', 'room', 'item_name', 'table']) {
    if (!t[f]) return fail(`не задано поле "${f}"`);
  }
  const tbl = TABLES[t.table];
  if (!tbl) return fail(`неизвестная table "${t.table}" (coil|discrete|holding|input)`);
  if (!Number.isInteger(t.address) || t.address < 0 || t.address > 0xffff) return fail('некорректный address');

  if (!t.dataType) t.dataType = tbl.bits ? 'bool' : 'uint16';
  if (!(t.dataType in WIDTH)) return fail(`неизвестный dataType "${t.dataType}"`);
  if (tbl.bits !== (t.dataType === 'bool')) return fail('bool допустим только для coil/discrete');
  if (t.writable && !tbl.writable) return fail(`таблица "${t.table}" только для чтения`);
  if (!Number.isFinite(t.scale) || t.scale === 0) return fail(`scale должен быть ненулевым числом, получено: ${t.scale}`);
  if (!Number.isFinite(t.offset)) return fail(`offset должен быть числом, получено: ${t.offset}`);
  // Кондиционер, варианты значения, диапазон, уровень доступа (services/climateMap.js)
  const fieldError = climateMap.validateTagFields(raw);
  if (fieldError) return fail(fieldError);
  // Подпись для сообщений об ошибках записи: роль кондиционера («Режим») или имя тега
  t.label = raw.label || (t.climate ? climateMap.ROLE_TITLES[t.climate.role] : '');

  if (t.request === 'setpoints') {
    // VUE ищет уставку через 's' + clearKey (startsWith). Для dTemp01 → sTemp → sTemp01.
    // Ключ setpoints должен начинаться с 's' и типа уставки.
    if (!/^s[A-Za-z_][A-Za-z0-9_]*$/.test(t.item_name)) {
      logger.logErrorMessage(
        `[modbusBridge] - тег #${i}: для setpoints item_name должен начинаться с "s" + тип ` +
        `(например "sTemp01"), получено "${t.item_name}"`
      );
    }
  }

  t.width = WIDTH[t.dataType];
  t._last = null;
  logger.logDevMessage(
    `[modbusBridge] - тег #${i} нормализован: ${t.deviceId}/${t.table}[${t.address}] -> ` +
    `${t.dID}/${t.request}/${t.room}/${t.item_name} ` +
    `(type=${t.item_type || t.dataType}, vueType=${toVueType(t.item_type)}, scale=${t.scale}, offset=${t.offset})`
  );
  return t;
}

// ---------------------------------------------------------------------------
// Кодирование / декодирование (без изменений)
// ---------------------------------------------------------------------------
function decode(tag, regs) {
  if (tag.dataType === 'bool') return Boolean(regs[0]);

  const buf = Buffer.alloc(tag.width * 2);
  const words = tag.wordOrder === 'LE' ? [...regs].reverse() : regs;
  words.forEach((w, i) => buf.writeUInt16BE(w, i * 2));

  let raw;
  switch (tag.dataType) {
    case 'uint16':  raw = buf.readUInt16BE(0); break;
    case 'int16':   raw = buf.readInt16BE(0); break;
    case 'uint32':  raw = buf.readUInt32BE(0); break;
    case 'int32':   raw = buf.readInt32BE(0); break;
    case 'float32': raw = buf.readFloatBE(0); break;
  }

  if (!Number.isFinite(raw)) return null;

  if (tag.item_type === 'dBool') {
    return raw !== 0;
  }

  return Number((raw * tag.scale + tag.offset).toFixed(tag.decimals));
}

function encode(tag, value) {
  let raw = (value - tag.offset) / tag.scale;
  if (tag.dataType !== 'float32') raw = Math.round(raw);

  const buf = Buffer.alloc(tag.width * 2);
  try {
    switch (tag.dataType) {
      case 'uint16':  buf.writeUInt16BE(raw, 0); break;
      case 'int16':   buf.writeInt16BE(raw, 0); break;
      case 'uint32':  buf.writeUInt32BE(raw, 0); break;
      case 'int32':   buf.writeInt32BE(raw, 0); break;
      case 'float32': buf.writeFloatBE(raw, 0); break;
    }
  } catch {
    throw new Error(`Значение ${value} вне диапазона типа ${tag.dataType}`);
  }
  const words = [];
  for (let i = 0; i < tag.width; i++) words.push(buf.readUInt16BE(i * 2));
  return tag.wordOrder === 'LE' ? words.reverse() : words;
}

const toBool = (v) => v === true || v === 1 || v === '1' || v === 'true' || v === 'on';

// ---------------------------------------------------------------------------
// Публикация в существующий поток сообщений (item_type приводим к VUE-контракту)
// ---------------------------------------------------------------------------
function publish(tag, value, { toClients = true } = {}) {
  tag._last = { value, ts: Date.now() };

  const vueType = toVueType(tag.item_type);

  const message = {
    type: 'post',
    request: tag.request,
    name: tag.dID,
    payload: {
      room: tag.room,
      item_name: tag.item_name,
      item_value: value,
      item_type: vueType,          // ← маппинг dTemp/dBool/xStatus -> num/bool
      title: tag.title,
      group: tag.group
    }
  };

  logger.logDevMessage(
    `[modbusBridge] - 📬 публикация ${tag.dID}/${tag.request}/${tag.room}/${tag.item_name} = ${value} ` +
    `(type=${vueType}, toClients=${toClients})`
  );

  try {
    addMessageToQueue(tag.dID, message);
    if (toClients && broadcastFn) {
      broadcastFn(BRIDGE_ID, tag.dID, { ...message, payload: { ...message.payload } }, broadcastTargets);
    }
  } catch (err) {
    logger.logErrorMessage(`[modbusBridge] - ❌ publish ${tag.item_name}: ${err.message}`);
  }
}

function publishIfNeeded(tag, value) {
  const last = tag._last;
  if (!last) return publish(tag, value);

  const changed = typeof value === 'boolean'
    ? value !== last.value
    : Math.abs(value - last.value) > tag.deadband;

  if (changed) return publish(tag, value);
  if (Date.now() - last.ts >= cfg.republishMs) publish(tag, value, { toClients: false });
}

// ---------------------------------------------------------------------------
// Опрос (без изменений)
// ---------------------------------------------------------------------------
function onData({ deviceId, name, values }) {
  const key = `${deviceId}:${name}`;
  const block = blocks.get(key);
  if (!block) return;
  pollErrors.delete(key);

  logger.logDevMessage(`[modbusBridge] - 📊 блок ${key} получен: [${values}], тегов к разбору: ${block.tags.length}`);

  for (const tag of block.tags) {
    const i = tag.address - block.start;
    const slice = values.slice(i, i + tag.width);
    if (slice.length < tag.width) continue;
    const value = decode(tag, slice);
    if (value !== null) publishIfNeeded(tag, value);
    else logger.logErrorMessage(`[modbusBridge] - ❌ не удалось декодировать ${tag.item_name} из блока ${key}`);
  }
}

function onPollError({ deviceId, name, error }) {
  const key = `${deviceId}:${name}`;
  if (pollErrors.get(key) === error.message) return;
  pollErrors.set(key, error.message);
  logger.logErrorMessage(`[modbusBridge] - ❌ ошибка опроса ${key}: ${error.message}`);
}

function buildBlocks() {
  const groups = new Map();
  for (const tag of tagIndex.values()) {
    const interval = tag.interval || cfg.pollInterval;
    const gk = `${tag.deviceId}|${tag.table}|${interval}`;
    if (!groups.has(gk)) groups.set(gk, []);
    groups.get(gk).push(tag);
  }

  for (const [gk, tags] of groups) {
    const [deviceId, table, intervalStr] = gk.split('|');
    const maxSpan = TABLES[table].maxSpan;
    tags.sort((a, b) => a.address - b.address);

    let cur = null;
    for (const tag of tags) {
      const end = tag.address + tag.width - 1;
      const gap = cur ? tag.address - cur.end - 1 : 0;
      if (!cur || end - cur.start + 1 > maxSpan || gap > cfg.maxGap) {
        cur = { deviceId, table, interval: Number(intervalStr), start: tag.address, end, tags: [] };
        const name = `blk_${table}_${cur.start}`;
        cur.name = name;
        blocks.set(`${deviceId}:${name}`, cur);
      }
      cur.end = Math.max(cur.end, end);
      cur.tags.push(tag);
    }
  }

  logger.logInfoMessage(`[modbusBridge] - собрано блоков опроса: ${blocks.size} (maxGap=${cfg.maxGap})`);

  for (const b of blocks.values()) {
    if (!modbusManager.hasDevice(b.deviceId)) {
      logger.logErrorMessage(`[modbusBridge] - ❌ устройство "${b.deviceId}" не найдено в MODBUS_DEVICES, опрос ${b.name} пропущен`);
      continue;
    }
    modbusManager.startPoll(b.deviceId, b.name, {
      method: TABLES[b.table].read,
      address: b.start,
      quantity: b.end - b.start + 1,
      interval: b.interval
    });
    logger.logInfoMessage(`[modbusBridge] - ${b.deviceId}/${b.name}: ${b.table} ${b.start}..${b.end} каждые ${b.interval} мс, тегов: ${b.tags.length}`);
  }
}

// ---------------------------------------------------------------------------
// Команды от VUE
// ---------------------------------------------------------------------------
// VUE отправляет setpoints с payload { key: 'Temp', setKey: 'sTemp01', ... }.
// Приоритет — setKey (полное имя уставки), затем item_name, и только потом
// fallback на 's' + key (для обратной совместимости с nodeRED).
function findTag(message) {
  const p = message?.payload || {};
  const room = Array.isArray(p.room) ? p.room[0] : p.room;

  let item;
  if (message.request === 'setpoints') {
    item = p.setKey ?? p.item_name ?? (p.key !== undefined ? `s${p.key}` : null);
  } else {
    item = p.item_name ?? p.key ?? null;
  }
  if (!item) return null;

  return tagIndex.get(tagKey(message.name, message.request, room, item));
}

function isModbusItem(message) {
  return Boolean(findTag(message));
}

// onResult({ ok, value?, error?, code? }) — результат записи для вызывающего (commandGateway).
// level — уровень пользователя-автора; null — команда сценария (без проверки уровня).
function handleCommand(clientId, message, { onResult = () => {}, level = null } = {}) {
  const tag = findTag(message);
  if (!tag) return false;

  const p = message.payload || {};
  const input = p.item_value ?? p.value;

  logger.logInfoMessage(`[modbusBridge] - 📥 команда от VUE (${clientId}): ${tag.deviceId}/${tag.item_name} <- ${input}`);

  const sendError = (msg, code) =>
    wsManager.sendToConnection('VUE_connections', clientId, 'error', 'modbusWriteError', message.name, {
      room: tag.room, item_name: tag.item_name, message: msg, code
    });

  if (!tag.writable) {
    logger.logErrorMessage(`[modbusBridge] - ❌ тег ${tag.item_name} только для чтения, запись отклонена`);
    sendError(`Тег ${tag.item_name} доступен только для чтения`, 'READ_ONLY');
    onResult({ ok: false, error: `Тег ${tag.item_name} доступен только для чтения`, code: 'READ_ONLY' });
    return true;
  }

  const reject = (msg, code) => {
    logger.logErrorMessage(`[modbusBridge] - ❌ запись ${tag.item_name} отклонена (${code}): ${msg}`);
    sendError(msg, code);
    onResult({ ok: false, error: msg, code });
    return true;
  };

  // Уровень доступа тега (level в карте): например, питание и режим кондиционера — с уровня 3
  if (!climateMap.levelAllows(tag, level)) {
    return reject(`Изменение «${tag.label || tag.item_name}» доступно с уровня ${tag.level}`, 'FORBIDDEN');
  }
  // Варианты значения (options), диапазон (min / max) и шаг (step) из карты
  const check = climateMap.checkWriteValue(tag, input);
  if (!check.ok) return reject(check.message, check.code);

  writeTag(tag, check.value)
    .then((value) => {
      logger.logInfoMessage(`[modbusBridge] - ✅ записано ${tag.deviceId}/${tag.item_name} = ${value}`);
      publish(tag, value);
      onResult({ ok: true, value });
    })
    .catch((err) => {
      logger.logErrorMessage(`[modbusBridge] - ❌ запись ${tag.deviceId}/${tag.item_name}: ${err.message}`);
      sendError(err.message, err.code || 'MODBUS_ERROR');
      onResult({ ok: false, error: err.message, code: err.code || 'MODBUS_ERROR' });
    });

  return true;
}

async function writeTag(tag, input) {
  if (tag.dataType === 'bool') {
    const v = toBool(input);
    logger.logDevMessage(`[modbusBridge] - кодирование ${tag.item_name}: ${input} -> coil ${v}`);
    await modbusManager.call(tag.deviceId, 'writeSingleCoil', tag.address, v);
    return v;
  }
  const num = Number(input);
  if (!Number.isFinite(num)) throw new Error(`Некорректное значение: ${input}`);

  const words = encode(tag, num);
  logger.logDevMessage(`[modbusBridge] - кодирование ${tag.item_name}: ${input} -> регистры [${words}]`);
  if (words.length === 1) {
    await modbusManager.call(tag.deviceId, 'writeSingleRegister', tag.address, words[0]);
  } else {
    await modbusManager.call(tag.deviceId, 'writeMultipleRegisters', tag.address, words);
  }
  return decode(tag, words);
}

// ---------------------------------------------------------------------------
// Жизненный цикл
// ---------------------------------------------------------------------------
function init({ broadcast, targets, mapFile } = {}) {
  broadcastFn = broadcast;
  broadcastTargets = targets;

  const file = path.resolve(
    mapFile
    || process.env.MODBUS_MAP_FILE
    || path.join(process.env.DATA_DIR || './configData', 'modbusMap.json')
  );
  logger.logInfoMessage(`[modbusBridge] - читаем карту тегов: ${file}`);

  let map;
  try {
    map = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    logger.logErrorMessage(`[modbusBridge] - ❌ не удалось прочитать карту тегов ${file}: ${err.message}`);
    return 0;
  }

  const defaultDID      = process.env.MODBUS_DID    || map.dID      || null;
  const defaultDeviceId = process.env.MODBUS_DEVICE || map.deviceId || null;

  // Значения по умолчанию необязательны: dID и deviceId можно задать у каждого тега.
  // Тег без них отклоняется в normalizeTag.
  if (defaultDeviceId && !modbusManager.hasDevice(defaultDeviceId)) {
    logger.logErrorMessage(
      `[modbusBridge] - ❌ deviceId "${defaultDeviceId}" отсутствует в MODBUS_DEVICES — опрос не стартует`
    );
    return 0;
  }

  logger.logInfoMessage(`[modbusBridge] - дефолты: deviceId=${defaultDeviceId}, dID=${defaultDID}`);

  cfg = {
    pollInterval: Number(map.pollInterval) || cfg.pollInterval,
    republishMs: Number(map.republishMs) || cfg.republishMs,
    maxGap: Number.isInteger(map.maxGap) ? map.maxGap : cfg.maxGap
  };

  const scaling = { scale: map.defaultScale ?? 1, offset: map.defaultOffset ?? 0 };

  (map.tags || []).forEach((raw, i) => {
    const tag = normalizeTag(raw, i, scaling, defaultDID, defaultDeviceId);
    if (!tag) return;
    const key = tagKey(tag.dID, tag.request, tag.room, tag.item_name);
    if (tagIndex.has(key)) {
      logger.logErrorMessage(`[modbusBridge] - ❌ дубликат тега ${key}, пропущен`);
      return;
    }
    tagIndex.set(key, tag);
  });

  modbusManager.on('data', onData);
  modbusManager.on('pollError', onPollError);
  buildBlocks();
  saveClimate(map.climateUnits || {});

  logger.logInfoMessage(
    `[modbusBridge] - ✅ инициализация завершена: тегов ${tagIndex.size}, ` +
    `блоков опроса ${blocks.size}, deviceId=${defaultDeviceId}, dID=${defaultDID}`
  );
  return tagIndex.size;
}

// Описание кондиционеров и записываемых параметров → <dID>.json (config.climate, config.controls).
// Пишется при запуске, только если изменилось; блока нет в карте — он удаляется из конфигурации.
// Обычный тег записи не требует.
function saveClimate(titles) {
  const tags = [...tagIndex.values()];
  const seen = new Set();
  for (const t of tags) {
    if (!t.climate) continue;
    const k = `${t.dID}|${t.climate.unit}|${t.climate.role}`;
    if (seen.has(k)) logger.logErrorMessage(`[modbusBridge] - ❌ ${t.item_name}: у ${t.climate.unit} уже есть тег роли ${t.climate.role}, пропущен`);
    seen.add(k);
  }
  const blocks = {
    climate: climateMap.buildClimate(tags, titles),
    controls: climateMap.buildControls(tags),
  };
  const dIDs = new Set(tags.map((t) => t.dID));
  for (const dID of dIDs) {
    updateConfig(dID, 'config', (data) => {
      let changed = false;
      for (const [name, byDID] of Object.entries(blocks)) {
        const value = byDID[dID];
        if (!value) {
          if (Object.prototype.hasOwnProperty.call(data, name)) {
            delete data[name];
            changed = true;
          }
          continue;
        }
        if (JSON.stringify(data[name]) === JSON.stringify(value)) continue;
        data[name] = value;
        changed = true;
      }
      return changed ? undefined : { skipWrite: true };
    })
      .then(() => {
        const units = blocks.climate[dID];
        if (units) logger.logInfoMessage(`[modbusBridge] - ${dID}: кондиционеры ${Object.keys(units).join(', ')}`);
      })
      .catch((e) => logger.logErrorMessage(`[modbusBridge] - ❌ описание кондиционеров ${dID}: ${e.message}`));
  }
}

function stop() {
  logger.logInfoMessage('[modbusBridge] - остановка моста');
  modbusManager.removeListener('data', onData);
  modbusManager.removeListener('pollError', onPollError);
  for (const b of blocks.values()) modbusManager.stopPoll(b.deviceId, b.name);
  blocks.clear();
  tagIndex.clear();
  pollErrors.clear();
}

module.exports = { init, stop, isModbusItem, handleCommand };