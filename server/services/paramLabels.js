// services/paramLabels.js
// Подписи параметров объекта (docs/param-titles.md, раздел «Подписи по умолчанию»):
//   server/paramLabels.json — { "<room>|<section>|<item>": { title, values: { "<значение>": "<подпись>" } } }
//
// Файл локальный: его правят на объекте, в git его нет (.gitignore), обновление программы его не затирает.
// Нет файла — при первом чтении он создаётся из образца server/paramLabels.example.json.
// Файл перечитывается, когда изменился (по времени изменения): перезапуск сервера не нужен.
//
// title  — название плашки вместо стандартного по префиксу ключа (dStatus → «Статус»);
//          своё название пользователя (paramTitleService, уровень 3) важнее.
// values — подписи значений: «1» → «Включено», «0» → «Лето». Плашка показывает подпись вместо числа,
//          уведомления и сценарии предлагают выбор из них. Для вкл/выкл ключи «1» и «0».
'use strict';

const fs = require('fs');
const path = require('path');
const logger = require('./logger.js');

// PARAM_LABELS_FILE — другой путь к рабочему файлу (тесты, нестандартная установка)
const FILE = process.env.PARAM_LABELS_FILE || path.join(__dirname, '..', 'paramLabels.json');
const EXAMPLE = path.join(__dirname, '..', 'paramLabels.example.json');
const KEY_RE = /^[A-Za-z0-9_-]{1,64}\|(sensors|system|setpoints)\|[\p{L}\p{N}_-]{1,64}$/u;
const MAX_TITLE = 60;
const MAX_LABEL = 40;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Проверка содержимого файла: неверные записи пропускаются (с сообщением), остальные действуют
function normalize(raw, source = 'paramLabels.json') {
  const out = {};
  if (!isObj(raw)) {
    logger.logErrorMessage(`[paramLabels] - ❌ ${source}: ожидается объект { "<комната>|<раздел>|<параметр>": { title, values } }`);
    return out;
  }
  for (const [key, entry] of Object.entries(raw)) {
    if (key.startsWith('_')) continue; // _comment и другие служебные поля
    if (!KEY_RE.test(key) || !isObj(entry)) {
      logger.logErrorMessage(`[paramLabels] - ❌ ${source}: «${key}» пропущен (ключ — «комната|раздел|параметр», значение — объект)`);
      continue;
    }
    const item = {};
    if (typeof entry.title === 'string' && entry.title.trim()) item.title = entry.title.trim().slice(0, MAX_TITLE);
    if (isObj(entry.values)) {
      const values = {};
      for (const [v, label] of Object.entries(entry.values)) {
        if (Number.isFinite(Number(v)) && typeof label === 'string' && label.trim()) {
          values[String(Number(v))] = label.trim().slice(0, MAX_LABEL);
        }
      }
      if (Object.keys(values).length) item.values = values;
    }
    if (Object.keys(item).length) out[key] = item;
  }
  return out;
}

function createParamLabels({ file = FILE, example = EXAMPLE } = {}) {
  let cache = { mtimeMs: -1, labels: {} };

  function ensureFile() {
    if (fs.existsSync(file) || !fs.existsSync(example)) return;
    try {
      fs.copyFileSync(example, file);
      logger.logInfoMessage(`[paramLabels] - подписей параметров не было: создан ${path.basename(file)} из образца`);
    } catch (e) {
      logger.logErrorMessage(`[paramLabels] - ❌ не удалось создать ${file}: ${e.message}`);
    }
  }

  // { "<room>|<section>|<item>": { title?, values? } }; нет файла или он неверный — {}
  function get() {
    ensureFile();
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      return {};
    }
    if (stat.mtimeMs === cache.mtimeMs) return cache.labels;
    let labels = {};
    try {
      labels = normalize(JSON.parse(fs.readFileSync(file, 'utf8')), path.basename(file));
      logger.logInfoMessage(`[paramLabels] - подписи параметров: ${Object.keys(labels).length}`);
    } catch (e) {
      logger.logErrorMessage(`[paramLabels] - ❌ ${path.basename(file)}: ${e.message} — подписи не применяются`);
    }
    cache = { mtimeMs: stat.mtimeMs, labels };
    return labels;
  }

  return { get };
}

let instance = null;
function get() {
  if (!instance) instance = createParamLabels();
  return instance.get();
}

module.exports = { createParamLabels, normalize, get, FILE, EXAMPLE };
