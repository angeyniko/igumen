// services/messageStore.js
// Очередь входящих post-сообщений (NodeRED / Modbus) для записи в конфиг dID.
// Одинаковые сообщения (type|name|request|room|item_name) схлопываются —
// в очереди остаётся самое свежее значение. Очередь разбирается по таймеру (serverapp.js,
// QUEUE_PROCESS_INTERVAL_MS), при остановке сервера и перед выдачей конфигурации (flushClientQueue):
// иначе окно, открытое до разбора, получило бы из файла устаревшее значение и не узнало бы о новом,
// пока устройство его не изменит.
'use strict';

const { handlePostNodeRED } = require('./messageHandlers.js');
const logger = require('./logger.js');

const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 5000;

const messageQueue = new Map();
const running = new Map(); // clientId -> Promise идущего разбора очереди

function messageKey(message) {
  const p = message.payload || {};
  return `${message.type}|${message.name}|${message.request}|${p.room}|${p.item_name}`;
}

function addMessageToQueue(clientId, message) {
  if (!messageQueue.has(clientId)) messageQueue.set(clientId, new Map());

  const queue = messageQueue.get(clientId);
  const key = messageKey(message);

  if (!queue.has(key)) {
    queue.set(key, { message, timestamp: Date.now(), retryCount: 0, lastAttempt: 0 });
    logger.logDevMessage(`[messageStore] - добавлено в очередь ${clientId}: ${key}`);
  } else {
    const existing = queue.get(key);
    existing.message = message;
    existing.retryCount = 0;
    existing.lastAttempt = 0; // новое значение — не повтор: пауза RETRY_DELAY_MS только после ошибки
    logger.logDevMessage(`[messageStore] - обновлено в очереди ${clientId}: ${key}`);
  }
}

async function processEntry(clientId, entry) {
  switch (entry?.message?.type) {
    case 'post':
      return handlePostNodeRED(clientId, entry.message);
    default:
      throw new Error(`Неизвестный тип сообщения: ${entry?.message?.type}`);
  }
}

// Разбор уже идёт — возвращается тот же промис (одновременно не разбираем)
function processClientQueue(clientId) {
  if (running.has(clientId)) return running.get(clientId);
  if (!messageQueue.has(clientId)) return Promise.resolve();
  const run = runClientQueue(clientId).finally(() => running.delete(clientId));
  running.set(clientId, run);
  return run;
}

// Дописать в файл всё, что накопилось для clientId (dID): дождаться идущего разбора и разобрать снова —
// значения, пришедшие во время него, тоже попадут в файл
async function flushClientQueue(clientId) {
  if (running.has(clientId)) await running.get(clientId);
  await processClientQueue(clientId);
}

async function runClientQueue(clientId) {
  const clientQueue = messageQueue.get(clientId);
  const now = Date.now();

  try {
    for (const [key, entry] of [...clientQueue.entries()]) {
      if (now - entry.lastAttempt < RETRY_DELAY_MS) continue;
      entry.lastAttempt = now;
      const message = entry.message;

      let failure = null;
      try {
        const result = await processEntry(clientId, entry);
        if (result !== 'ok') failure = `результат ${result}`;
      } catch (error) {
        failure = error.message;
      }

      // Пока шла обработка, сообщение могло обновиться более свежим значением —
      // тогда его оставляем в очереди.
      const stillSame = clientQueue.get(key) === entry && entry.message === message;

      if (!failure) {
        if (stillSame) clientQueue.delete(key);
        logger.logDevMessage(`[messageStore] - обработано: ${key}`);
        continue;
      }

      logger.logErrorMessage(`[messageStore] - ошибка обработки ${key}: ${failure}`);
      if (!stillSame) continue;
      entry.retryCount++;
      if (entry.retryCount >= MAX_RETRIES) {
        clientQueue.delete(key);
        logger.logErrorMessage(`[messageStore] - ${key} удалено после ${MAX_RETRIES} неудачных попыток`);
      }
    }
  } finally {
    if (clientQueue.size === 0 && messageQueue.get(clientId) === clientQueue) {
      messageQueue.delete(clientId);
    }
  }
}

async function processAllQueues() {
  if (messageQueue.size === 0) return;
  await Promise.all([...messageQueue.keys()].map(processClientQueue));
}

module.exports = {
  MAX_RETRIES,
  RETRY_DELAY_MS,
  messageQueue,
  addMessageToQueue,
  processAllQueues,
  flushClientQueue,
};
