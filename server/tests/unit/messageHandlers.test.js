// tests/unit/messageHandlers.test.js
jest.mock('../../classes/wsManager', () => ({
  sendToConnection: jest.fn(),
  updateConnection: jest.fn(),
  VUE_connections: new Map(),
}));

const fs = require('fs');
const wsManager = require('../../classes/wsManager');
const auth = require('../../services/auth');
const { fileCache, readFileSafely } = require('../../services/configStore');
const {
  handlePost,
  handleGet,
  handleAuth,
  handlePostNodeRED,
} = require('../../services/messageHandlers');

const DID = 'home_1';
const CLIENT = 'c1';

const post = (request, payload) => ({ type: 'post', request, name: DID, payload });
const sent = () => wsManager.sendToConnection.mock.calls.map(([, , type, request, , payload]) => ({ type, request, payload }));

async function seedConfig() {
  await handlePostNodeRED('nodered', {
    type: 'post', name: DID, request: 'setpoints',
    payload: { room: 'room1', item_name: 'sTemp', item_value: 20, item_type: 'num' },
  });
  await handlePostNodeRED('nodered', {
    type: 'post', name: DID, request: 'system',
    payload: { room: 'room1', item_name: 'pump', item_value: 0, item_type: 'xStatus' },
  });
}

beforeEach(async () => {
  fileCache.clear();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  await seedConfig();
  wsManager.sendToConnection.mockClear();
  delete Object.prototype.polluted;
});

afterAll(() => {
  delete Object.prototype.polluted;
});

describe('handlePost — setpoints', () => {
  test('значение в пределах лимита сохраняется и пересылается', async () => {
    const res = await handlePost(CLIENT, post('setpoints', { room: 'room1', key: 'Temp', setKey: 'sTemp', value: 22 }));
    expect(res).toEqual({ ok: true, forward: true });
    const { data } = await readFileSafely(DID, 'config');
    expect(data.room1.setpoints.sTemp.value).toBe(22);
    expect(sent()).toContainEqual(expect.objectContaining({ type: 'response', request: 'config' }));
  });

  test('значение вне лимита отклоняется, файл не меняется, пересылки нет', async () => {
    const res = await handlePost(CLIENT, post('setpoints', { room: 'room1', key: 'Temp', setKey: 'sTemp', value: 99 }));
    expect(res).toEqual({ ok: false, forward: false });
    const { data } = await readFileSafely(DID, 'config');
    expect(data.room1.setpoints.sTemp.value).toBe(20);
    expect(sent()).toContainEqual(expect.objectContaining({
      type: 'error', request: 'setpointError', payload: expect.objectContaining({ code: 'OUT_OF_RANGE' }),
    }));
  });

  test('нечисловое значение отклоняется', async () => {
    const res = await handlePost(CLIENT, post('setpoints', { room: 'room1', key: 'Temp', setKey: 'sTemp', value: 'abc' }));
    expect(res.ok).toBe(false);
  });
});

describe('prototype pollution', () => {
  test.each([
    ['addschedules', { room: '__proto__', param: 'polluted', configData: { id: 1 } }],
    ['addnotifications', { room: 'room1', param: '__proto__', configData: { id: 1 } }],
    ['updateschedules', { room: 'room1', param: 'p', id: 1, value_name: '__proto__', value: { polluted: 1 } }],
    ['setpoints', { room: '__proto__', key: 'Temp', setKey: 'polluted', value: 20 }],
    ['system', { room: 'room1', item_name: '__proto__', value: 1 }],
  ])('%s с опасным ключом отклоняется', async (request, payload) => {
    const res = await handlePost(CLIENT, post(request, payload));
    expect(res.ok).toBe(false);
    expect({}.polluted).toBeUndefined();
    expect(Object.prototype.polluted).toBeUndefined();
  });

  test('NodeRED-сообщение с опасным ключом отклоняется', async () => {
    await expect(handlePostNodeRED('nodered', {
      type: 'post', name: DID, request: '__proto__',
      payload: { room: 'room1', item_name: 'polluted', item_value: 1 },
    })).rejects.toMatchObject({ code: 'BAD_KEY' });
    expect({}.polluted).toBeUndefined();
  });
});

describe('dID и путь к файлу', () => {
  test('handleGet с dID вне каталога данных отвечает ошибкой и ничего не читает', async () => {
    await handleGet(CLIENT, { type: 'get', request: 'config', name: '../package' });
    expect(sent()).toEqual([
      expect.objectContaining({ type: 'error', request: 'configError', payload: expect.objectContaining({ code: 'BAD_DID' }) }),
    ]);
  });

  test('handleGet игнорирует неизвестный request', async () => {
    await handleGet(CLIENT, { type: 'get', request: 'users', name: DID });
    expect(sent()).toEqual([]);
  });

  test('NodeRED не может записать файл вне каталога данных', async () => {
    await expect(handlePostNodeRED('nodered', {
      type: 'post', name: '../../evil', request: 'sensors',
      payload: { room: 'r', item_name: 'i', item_value: 1 },
    })).rejects.toMatchObject({ code: 'BAD_DID' });
  });
});

describe('schedules', () => {
  test('add / update / del', async () => {
    await handlePost(CLIENT, post('addschedules', { room: 'room1', param: 'p', configData: { id: 7, start: '08:00' } }));
    await handlePost(CLIENT, post('updateschedules', { room: 'room1', param: 'p', id: 7, value_name: 'start', value: '09:00', updated: 'now' }));
    let { data } = await readFileSafely(DID, 'schedules');
    expect(data.room1.p).toEqual([{ id: 7, start: '09:00', updatedAt: 'now' }]);

    const res = await handlePost(CLIENT, post('delschedules', { room: 'room1', param: 'p', Ids: [7] }));
    expect(res.ok).toBe(true);
    ({ data } = await readFileSafely(DID, 'schedules'));
    expect(data).toEqual({});
    expect(sent()).toContainEqual(expect.objectContaining({ request: 'delScheduleSuccess' }));
  });

  test('del без совпадений не пишет файл и отвечает NoMatch', async () => {
    await handlePost(CLIENT, post('addschedules', { room: 'room1', param: 'p', configData: { id: 1 } }));
    wsManager.sendToConnection.mockClear();
    await handlePost(CLIENT, post('delschedules', { room: 'room1', param: 'p', Ids: [99] }));
    expect(sent().map((m) => m.request)).toEqual(['delScheduleNoMatch']);
  });
});

describe('служебные и неизвестные запросы не пересылаются', () => {
  test('wsConnect → ok, forward: false', async () => {
    const res = await handlePost(CLIENT, post('wsConnect', {}));
    expect(res).toEqual({ ok: true, forward: false });
  });

  test.each(['createUser', 'linkUserToDataSource', 'userConfigRequest', 'userConfigEdit', 'anything'])(
    '%s → UNKNOWN_REQUEST, forward: false',
    async (request) => {
      const res = await handlePost(CLIENT, post(request, { password: 'secret' }));
      expect(res).toEqual({ ok: false, forward: false });
      expect(sent()).toContainEqual(expect.objectContaining({ request: 'unknownRequest' }));
    }
  );
});

describe('handleAuth', () => {
  test('login передаёт IP соединения в loginUser', async () => {
    wsManager.VUE_connections.set(CLIENT, { meta: { ip: '2001:db8::1' } });
    const spy = jest.spyOn(auth, 'loginUser').mockResolvedValue({ error: 'x', code: 'BAD_CREDENTIALS' });
    await handleAuth(CLIENT, { type: 'auth', request: 'login', payload: { username: 'u', password: 'p' } });
    expect(spy).toHaveBeenCalledWith(CLIENT, 'u', 'p', '2001:db8::1');
    spy.mockRestore();
  });
});
