// configStore — файловое хранилище конфигураций пользователей (dID).
//
// Файлы: <DATA_DIR>/<dID>.json (config) и <DATA_DIR>/<dID>_<type>.json,
// type — из CONFIG_TYPES (расписания, статистика, уведомления и их статусы,
// сценарии, режимы, свои названия параметров).
//
// Гарантии:
//   • dID и имя конфигурации проверяются (DID_RE), итоговый путь обязан
//     лежать внутри DATA_DIR — выйти за пределы каталога нельзя;
//   • readFileSafely и readFileIfExists отдают КОПИЮ данных: изменение результата не трогает кэш;
//   • readFileIfExists не создаёт файл: нет файла — null;
//   • кэш обновляется только после успешной записи на диск;
//   • updateConfig выполняет чтение → изменение → запись под блокировкой файла,
//     поэтому параллельные изменения одного файла не теряются;
//   • повреждённый JSON не затирается молча: файл сохраняется рядом как
//     <file>.corrupt-<timestamp>, после чего создаётся файл по умолчанию.
'use strict';

require('./env');
const fs = require('fs').promises;
const path = require('path');
const logger = require('./logger.js');
const { isValidDID } = require('./authConfig');

const CONFIG_TYPES = new Set([
  'config',               // <dID>.json — значения и уставки
  'schedules',            // расписания
  'statistics',           // аналитика
  'notification',         // уведомления по условиям (docs/notifications.md)
  'notification_status',  // их статусы, пишет только notificationService
  'scenarios',            // сценарии (docs/scenarios.md)
  'modes',                // режимы работы (docs/modes.md)
  'titles',               // свои названия параметров (docs/param-titles.md)
]);

const fileCache = new Map();
const fileLocks = new Map();

function getDataDir() {
  return path.resolve(process.env.DATA_DIR || './configData');
}

function badRequest(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// Путь к файлу конфигурации. Бросает ошибку при недопустимом dID / имени
// и при любой попытке выйти за пределы DATA_DIR.
function resolveConfigPath(dID, typeConfig) {
  if (!isValidDID(dID)) throw badRequest('BAD_DID', 'Недопустимый dID');
  if (!CONFIG_TYPES.has(typeConfig)) throw badRequest('BAD_CONFIG_NAME', 'Недопустимое имя конфигурации');

  const dataDir = getDataDir();
  const suffix = typeConfig === 'config' ? '' : `_${typeConfig}`;
  const filePath = path.resolve(dataDir, `${dID}${suffix}.json`);
  assertInsideDataDir(filePath, dataDir);
  return filePath;
}

function assertInsideDataDir(filePath, dataDir = getDataDir()) {
  const rel = path.relative(dataDir, path.resolve(filePath));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw badRequest('BAD_PATH', 'Путь вне каталога данных');
  }
}

function defaultData(dID, typeConfig) {
  if (typeConfig !== 'config') return {};
  return {
    init: {
      title: '',
      dID,
      limits: {
        Default: { low: 8, high: 36, step: 1 },
        Temp: { low: 8, high: 36, step: 0.5 },
        CurSetpoint: { low: 8, high: 36, step: 0.5 },
        Hum: { low: 14, high: 60, step: 1 },
        Actuator: { low: 0, high: 100, step: 0.1 },
        Bool: { low: false, high: true, step: 1 },
        Switch: { high: 1, low: 0, step: 1 },
        Status: { low: 0, high: 10, step: 1 },
        hours: { low: 0, high: 23, step: 1 },
        minutes: { low: 0, high: 59, step: 1 },
      },
    },
  };
}

const clone = (data) => JSON.parse(JSON.stringify(data));

// Последовательное выполнение операций над одним файлом.
function withFileLock(filePath, fn) {
  const prev = fileLocks.get(filePath) || Promise.resolve();
  const run = prev.then(fn);
  const tail = run.catch(() => {});
  fileLocks.set(filePath, tail);
  tail.then(() => {
    if (fileLocks.get(filePath) === tail) fileLocks.delete(filePath);
  });
  return run;
}

async function ensureDataDir() {
  await fs.mkdir(getDataDir(), { recursive: true });
}

async function writeFileSafely(filePath, content) {
  assertInsideDataDir(filePath);
  const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
  const parsed = JSON.parse(text);

  logger.logDevMessage(`[ConfigStore] - writeFileSafely - ${filePath}`);
  await ensureDataDir();
  const tempPath = `${filePath}.tmp`;
  await fs.writeFile(tempPath, text);
  await fs.rename(tempPath, filePath);
  fileCache.set(filePath, parsed);
}

// Читает файл без блокировки. Возвращает внутренний объект — только для этого модуля.
async function loadRaw(dID, typeConfig) {
  const filePath = resolveConfigPath(dID, typeConfig);
  if (fileCache.has(filePath)) return { data: fileCache.get(filePath), filePath };

  await ensureDataDir();
  let text;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    logger.logInfoMessage(`[ConfigStore] - ${filePath} отсутствует, создаём файл по умолчанию`);
    const initData = defaultData(dID, typeConfig);
    await writeFileSafely(filePath, initData);
    return { data: fileCache.get(filePath), filePath };
  }

  try {
    const data = JSON.parse(text);
    fileCache.set(filePath, data);
    return { data, filePath };
  } catch (error) {
    const backup = `${filePath}.corrupt-${Date.now()}`;
    logger.logErrorMessage(
      `[ConfigStore] - повреждён ${filePath}: ${error.message}. Копия сохранена в ${backup}`
    );
    await fs.rename(filePath, backup);
    await writeFileSafely(filePath, defaultData(dID, typeConfig));
    return { data: fileCache.get(filePath), filePath };
  }
}

async function readFileSafely(dID, typeConfig) {
  const filePath = resolveConfigPath(dID, typeConfig);
  return withFileLock(filePath, async () => {
    const { data } = await loadRaw(dID, typeConfig);
    return { data: clone(data), dataDir: getDataDir(), filePath };
  });
}

// Как readFileSafely, но отсутствующий файл не создаётся: результат null.
async function readFileIfExists(dID, typeConfig) {
  const filePath = resolveConfigPath(dID, typeConfig);
  return withFileLock(filePath, async () => {
    if (!fileCache.has(filePath)) {
      try {
        await fs.access(filePath);
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    }
    const { data } = await loadRaw(dID, typeConfig);
    return { data: clone(data), dataDir: getDataDir(), filePath };
  });
}

// Чтение → mutator(data) → запись, под блокировкой файла.
// mutator получает копию данных и может вернуть произвольный результат.
// Если mutator бросает исключение или возвращает { skipWrite: true }, файл не меняется.
async function updateConfig(dID, typeConfig, mutator) {
  const filePath = resolveConfigPath(dID, typeConfig);
  return withFileLock(filePath, async () => {
    const { data: current } = await loadRaw(dID, typeConfig);
    const draft = clone(current);
    const result = await mutator(draft);
    if (result && result.skipWrite) return { data: clone(current), filePath, result, written: false };
    await writeFileSafely(filePath, draft);
    return { data: clone(draft), filePath, result, written: true };
  });
}

module.exports = {
  CONFIG_TYPES,
  writeFileSafely,
  readFileSafely,
  readFileIfExists,
  updateConfig,
  fileCache,
  resolveConfigPath,
};
