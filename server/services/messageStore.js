// services/messageStore.js
// Очередь входящих post-сообщений (NodeRED / Modbus) для записи в конфиг dID.
// Одинаковые сообщения (type|name|request|room|item_name) схлопываются —
// в очереди остаётся самое свежее значение.
'use strict';

const { handlePostNodeRED } = require('./messageHandlers.js');
const logger = require('./logger.js');

const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 5000;

const messageQueue = new Map();
const clientLocks = new Set();
let isProcessing = false;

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
    logger.logDevMessage(`[messageStore] - обновлено в очереди ${clientId}: ${key}`);
  }
}

function getAllQueueMessages() {
  const result = {};
  messageQueue.forEach((queue, clientId) => {
    result[clientId] = [...queue.entries()].map(([key, entry]) => ({
      key,
      message: entry.message,
      retryCount: entry.retryCount,
    }));
  });
  return result;
}

async function processEntry(clientId, entry) {
  switch (entry?.message?.type) {
    case 'post':
      return handlePostNodeRED(clientId, entry.message);
    default:
      throw new Error(`Неизвестный тип сообщения: ${entry?.message?.type}`);
  }
}

async function processClientQueue(clientId) {
  if (!messageQueue.has(clientId) || clientLocks.has(clientId)) return;

  clientLocks.add(clientId);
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
    clientLocks.delete(clientId);
  }
}

async function processAllQueues() {
  if (messageQueue.size === 0) return;
  await Promise.all([...messageQueue.keys()].map(processClientQueue));
}

async function triggerQueueProcessing() {
  if (isProcessing) return;
  isProcessing = true;
  try {
    await processAllQueues();
  } finally {
    isProcessing = false;
  }
}

function removeFromQueue(clientId, key) {
  const clientQueue = messageQueue.get(clientId);
  if (!clientQueue || !clientQueue.delete(key)) return;
  logger.logDevMessage(`[messageStore] - удалено из очереди: ${key}`);
  if (clientQueue.size === 0) messageQueue.delete(clientId);
}

module.exports = {
  MAX_RETRIES,
  RETRY_DELAY_MS,
  messageQueue,
  addMessageToQueue,
  getAllQueueMessages,
  processAllQueues,
  processClientQueue,
  removeFromQueue,
  triggerQueueProcessing,
};
