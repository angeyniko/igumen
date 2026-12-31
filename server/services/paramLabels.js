// services/paramLabels.js
// Подписи параметров объекта (docs/param-titles.md, раздел «Подписи по умолчанию»):
//   server/paramLabels.json — { "<room>|<section>|<item>": { title, values: { "<значение>": "<подпись>" } } }
//
// Файл локальный: его правят на объекте, в git его нет (.gitignore), обновление программы его не затирает.
// Подписи по умолчанию — образец server/paramLabels.example.json (в git, обновляется с программой);
// рабочий файл — только свои правки поверх образца. Нет файла — создаётся пустой (с подсказкой).
// Файл перечитывается, когда изменился (по времени изменения): перезапуск сервера не нужен.
//
// title  — название плашки вместо стандартного по префиксу ключа (dStatus → «Статус»);
//          своё название пользователя (paramTitleService, уровень 3) важнее.
// values — подписи значений: «1» → «Включено», «0» → «Лето». Плашка показывает подпись вместо числа,
//          уведомления и сценарии предлагают выбор из них. Для вкл/выкл ключи «1» и «0».
// icons  — иконка плашки по значению: { "<значение>": { icon?, state?, spin? } }
//          icon  — имя иконки спрайта (client/src/components/SensorIconSprite.vue, без «si-»);
//          state — цвет: ok (зелёный), standby (оранжевый), cold (синий), warn (жёлтый), alarm (красный), off (серый);
//          spin  — иконка вращается (работа системы).
//
// Образец — подписи по умолчанию: рабочий файл накладывается на него по полям записи (title, values,
// icons). Новые записи и поля из обновлённого образца действуют, пока в рабочем файле нет своих.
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
const ICON_RE = /^[a-z0-9-]{1,32}$/;
const OWN_COMMENT = 'Свои подписи поверх образца paramLabels.example.json (docs/param-titles.md): запись '
  + '«комната|раздел|параметр»: { title, values, icons } — указанные поля заменяют поля образца.';
const ICON_STATES = ['ok', 'standby', 'cold', 'warn', 'alarm', 'off'];

function normalizeIcons(raw) {
  const icons = {};
  for (const [v, spec] of Object.entries(raw)) {
    if (!Number.isFinite(Number(v)) || !isObj(spec)) continue;
    const item = {};
    if (typeof spec.icon === 'string' && ICON_RE.test(spec.icon)) item.icon = spec.icon;
    if (ICON_STATES.includes(spec.state)) item.state = spec.state;
    if (spec.spin === true) item.spin = true;
    if (Object.keys(item).length) icons[String(Number(v))] = item;
  }
  return icons;
}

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
    if (isObj(entry.icons)) {
      const icons = normalizeIcons(entry.icons);
      if (Object.keys(icons).length) item.icons = icons;
    }
    if (Object.keys(item).length) out[key] = item;
  }
  return out;
}

function createParamLabels({ file = FILE, example = EXAMPLE } = {}) {
  let cache = { mtimeMs: -1, labels: {} };

  // Рабочий файл — только свои правки: полная копия образца перекрыла бы его обновления (новые иконки, названия)
  function ensureFile() {
    if (fs.existsSync(file)) return;
    try {
      fs.writeFileSync(file, `${JSON.stringify({ _comment: OWN_COMMENT }, null, 2)}\n`);
      logger.logInfoMessage(`[paramLabels] - создан ${path.basename(file)} для своих подписей (по умолчанию — образец)`);
    } catch (e) {
      logger.logErrorMessage(`[paramLabels] - ❌ не удалось создать ${file}: ${e.message}`);
    }
  }

  const mtime = (f) => {
    try {
      return fs.statSync(f).mtimeMs;
    } catch {
      return null;
    }
  };
  const read = (f) => normalize(JSON.parse(fs.readFileSync(f, 'utf8')), path.basename(f));

  // { "<room>|<section>|<item>": { title?, values?, icons? } }: образец, поверх него — рабочий файл
  // (по полям записи). Нет рабочего файла — {}; он неверный — подписи не применяются вовсе.
  function get() {
    ensureFile();
    const fileTime = mtime(file);
    if (fileTime === null) return {};
    const exampleTime = mtime(example);
    if (fileTime === cache.mtimeMs && exampleTime === cache.exampleMs) return cache.labels;
    let labels = {};
    try {
      const own = read(file);
      let base = {};
      try {
        if (exampleTime !== null) base = read(example);
      } catch (e) {
        logger.logErrorMessage(`[paramLabels] - ❌ образец ${path.basename(example)}: ${e.message}`);
      }
      labels = { ...base };
      for (const [key, entry] of Object.entries(own)) labels[key] = { ...(base[key] || {}), ...entry };
      logger.logInfoMessage(`[paramLabels] - подписи параметров: ${Object.keys(labels).length}`);
    } catch (e) {
      logger.logErrorMessage(`[paramLabels] - ❌ ${path.basename(file)}: ${e.message} — подписи не применяются`);
    }
    cache = { mtimeMs: fileTime, exampleMs: exampleTime, labels };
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
