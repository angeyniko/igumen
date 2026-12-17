// tests/unit/messageStore.test.js
jest.mock('../../services/messageHandlers.js', () => ({
  handlePostNodeRED: jest.fn(),
}));

const { handlePostNodeRED } = require('../../services/messageHandlers.js');
const store = require('../../services/messageStore');

const msg = (value, item = 'dTemp1') => ({
  type: 'post',
  name: 'd1',
  request: 'sensors',
  payload: { room: 'room1', item_name: item, item_value: value },
});

// Каждая следующая попытка — после RETRY_DELAY_MS.
let t = 1_000_000;
async function runAttempts(n) {
  const now = jest.spyOn(Date, 'now');
  for (let i = 0; i < n; i++) {
    t += store.RETRY_DELAY_MS + 1;
    now.mockReturnValue(t);
    await store.processAllQueues();
  }
  now.mockRestore();
}

beforeEach(() => {
  store.messageQueue.clear();
});

test('одинаковые сообщения схлопываются, остаётся последнее значение', () => {
  store.addMessageToQueue('d1', msg(1));
  store.addMessageToQueue('d1', msg(2));
  const queue = store.messageQueue.get('d1');
  expect(queue.size).toBe(1);
  expect([...queue.values()][0].message.payload.item_value).toBe(2);
});

test('успешно обработанное сообщение удаляется из очереди', async () => {
  handlePostNodeRED.mockResolvedValue('ok');
  store.addMessageToQueue('d1', msg(1));
  await runAttempts(1);
  expect(store.messageQueue.has('d1')).toBe(false);
});

test('сообщение, которое бросает исключение, удаляется после MAX_RETRIES попыток', async () => {
  handlePostNodeRED.mockRejectedValue(new Error('boom'));
  store.addMessageToQueue('d1', msg(1));

  await runAttempts(store.MAX_RETRIES - 1);
  expect(store.messageQueue.get('d1').size).toBe(1);

  await runAttempts(1);
  expect(store.messageQueue.has('d1')).toBe(false);
  expect(handlePostNodeRED).toHaveBeenCalledTimes(store.MAX_RETRIES);
});

test('сообщение с результатом не "ok" тоже удаляется после MAX_RETRIES попыток', async () => {
  handlePostNodeRED.mockResolvedValue('error');
  store.addMessageToQueue('d1', msg(1));
  await runAttempts(store.MAX_RETRIES);
  expect(store.messageQueue.has('d1')).toBe(false);
});

test('ошибка одного сообщения не мешает обработке остальных', async () => {
  handlePostNodeRED.mockImplementation(async (id, m) => {
    if (m.payload.item_name === 'bad') throw new Error('boom');
    return 'ok';
  });
  store.addMessageToQueue('d1', msg(1, 'bad'));
  store.addMessageToQueue('d1', msg(1, 'good'));
  await runAttempts(1);
  const keys = [...store.messageQueue.get('d1').keys()];
  expect(keys).toHaveLength(1);
  expect(keys[0]).toContain('bad');
});
