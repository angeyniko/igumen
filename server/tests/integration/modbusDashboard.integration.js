// tests/integration/modbusDashboard.integration.js
// Сквозной обмен Modbus TCP ↔ сервер ↔ приложение через настоящие сокеты:
//   устройство (tests/helpers/modbusSlaveMock.js, Modbus TCP в процессе теста)
//     ⇄ serverapp.js (отдельный процесс, tests/helpers/testServer.js; MODBUS_DEVICES → эмулятор, modbusMap.json)
//     ⇄ WebSocket приложения (tests/helpers/wsClient.js — сообщения в формате client/src/store)
//
// Проверяется: значения опроса доходят до окон объекта, NodeRED и в <dID>.json; deadband; уставка и
// команда из приложения пишутся в устройство и подтверждаются всем окнам; лимит уставки; тег только
// для чтения; устройство не отвечает / отвечает исключением; уведомление и сценарий по значению
// с устройства (сценарий пишет в устройство); восстановление связи с устройством.
'use strict';

const { startTestServer } = require('../helpers/testServer');
const { connectClient, login } = require('../helpers/wsClient');
const ModbusSlaveMock = require('../helpers/modbusSlaveMock');

jest.setTimeout(30000);

const DID = 'igumen';
const DEVICE = 'plc1';
const USERS = [
  { username: 'boris', password: 'boris-pass-1', level: 2, dID: DID },
  { username: 'vera', password: 'vera-pass-1', level: 1, dID: DID },
];
const pass = (name) => USERS.find((u) => u.username === name).password;

// Регистры эмулятора: holding 100 — температура (×0.1), 101 — уставка (×0.1), 102 — давление (только чтение),
// coil 0 — вентилятор
const MAP = {
  pollInterval: 100,
  republishMs: 60000,
  deviceId: DEVICE,
  dID: DID,
  tags: [
    { room: 'room01', request: 'sensors', item_name: 'dTemp01', item_type: 'dTemp', table: 'holding', address: 100, dataType: 'int16', scale: 0.1, decimals: 1, deadband: 0.05 },
    { room: 'room01', request: 'setpoints', item_name: 'sTemp01', item_type: 'sTemp', table: 'holding', address: 101, dataType: 'int16', scale: 0.1, decimals: 1, writable: true },
    { room: 'room01', request: 'sensors', item_name: 'dPress01', item_type: 'xStatus', table: 'holding', address: 102, dataType: 'uint16' },
    { room: 'room01', request: 'system', item_name: 'aFan01', item_type: 'dBool', table: 'coil', address: 0, dataType: 'bool', writable: true },
  ],
};

const CONFIG = {
  init: { title: 'Игумен', limits: { Temp: { low: 5, high: 35 }, Default: { low: 0, high: 100 } } },
  room01: { id: 1, title: 'Котельная' },
};

const post = (request, payload) => ({ type: 'post', request, name: DID, payload });
const value = (item, v) => (m) => m.type === 'post' && m.payload?.item_name === item && m.payload?.item_value === v;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let device;
let srv;
let nodeRed;
const clients = [];

async function openAs(username) {
  const c = await connectClient(srv.url);
  clients.push(c);
  await c.expect((m) => m.request === 'serverConnected');
  await login(c, username, pass(username));
  return c;
}

async function waitFor(pred, timeout = 6000) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeout) throw new Error('waitFor: условие не выполнилось');
    await sleep(25);
  }
}

const fileValue = (section, item) => srv.readJson(`${DID}.json`)?.room01?.[section]?.[item]?.value;

// get config (сервер перед выдачей дописывает очередь значений в файл) → room01
async function serverRoom(c) {
  const res = await c.request({ type: 'get', request: 'config', name: DID, payload: {} }, (m) => m.request === 'config');
  return res.payload.room01;
}

beforeAll(async () => {
  device = new ModbusSlaveMock();
  const port = await device.start();
  device.setHoldingRegisters(100, [215, 220, 3]); // 21.5 °C, уставка 22.0, давление 3
  device.coils.set(0, false);

  srv = await startTestServer({
    users: USERS,
    configs: { [DID]: CONFIG },
    files: { 'modbusMap.json': MAP },
    env: {
      MODBUS_ENABLED: 'true',
      MODBUS_DEVICES: JSON.stringify([{ id: DEVICE, host: '127.0.0.1', port, unitId: 1 }]),
      MODBUS_TIMEOUT: '500',
      MODBUS_RECONNECT_MIN: '200',
      MODBUS_RECONNECT_MAX: '1000',
    },
  });
  nodeRed = await connectClient(srv.redUrl);
  clients.push(nodeRed);
  // NodeRED привязывается к dID первым сообщением
  nodeRed.send({ type: 'post', request: 'sensors', name: DID, payload: { room: 'room01', item_name: 'dHeartbeat', item_value: 1, item_type: 'num' } });
});

afterAll(async () => {
  await Promise.all(clients.map((c) => c.close().catch(() => {})));
  if (srv) {
    await srv.stop();
    srv.cleanup();
  }
  if (device) await device.stop();
});

describe('устройство → сервер → приложение', () => {
  test('опрос: значения с устройства в конфигурации и в <dID>.json с типом для приложения', async () => {
    const c = await openAs('vera');
    let r = {};
    const start = Date.now();
    while (!(r.sensors?.dTemp01?.value === 21.5 && r.setpoints?.sTemp01?.value === 22
      && r.sensors?.dPress01?.value === 3 && r.system?.aFan01?.value === false)) {
      if (Date.now() - start > 6000) throw new Error(`нет значений с устройства: ${JSON.stringify(r)}`);
      await sleep(100);
      r = await serverRoom(c);
    }
    expect(fileValue('sensors', 'dTemp01')).toBe(21.5);
    const cfg = srv.readJson(`${DID}.json`);
    expect(cfg.room01.sensors.dTemp01.type).toBe('num');
    expect(cfg.room01.system.aFan01.type).toBe('bool');
  });

  test('изменение на устройстве доходит до всех окон объекта и до NodeRED', async () => {
    const a = await openAs('vera');
    const b = await openAs('boris');
    device.setHoldingRegisters(100, [234]);
    const msg = await a.expect(value('dTemp01', 23.4));
    expect(msg).toMatchObject({ request: 'sensors', name: DID, payload: { room: 'room01', item_type: 'num' } });
    await b.expect(value('dTemp01', 23.4));
    await nodeRed.expect(value('dTemp01', 23.4));
    expect((await serverRoom(a)).sensors.dTemp01.value).toBe(23.4);
    expect(fileValue('sensors', 'dTemp01')).toBe(23.4);
  });

  test('без изменения значения (в пределах deadband) повторных сообщений нет', async () => {
    const a = await openAs('vera');
    await sleep(300);
    await a.expectNone((m) => m.payload?.item_name === 'dTemp01', 400);
  });

  test('get config отдаёт значения, полученные с устройства', async () => {
    const a = await openAs('vera');
    const res = await a.request({ type: 'get', request: 'config', name: DID, payload: {} }, (m) => m.request === 'config');
    expect(res.payload.room01.sensors.dTemp01.value).toBe(23.4);
  });
});

describe('приложение → сервер → устройство', () => {
  test('уставка (как с экрана приложения) пишется в регистр и подтверждается всем окнам', async () => {
    const author = await openAs('boris');
    const viewer = await openAs('vera');
    author.send(post('setpoints', { room: 'room01', key: 'Temp', setKey: 'sTemp01', value: 24.5 }));
    await waitFor(() => device.getHoldingRegisters(101, 1)[0] === 245);
    await author.expect(value('sTemp01', 24.5));
    await viewer.expect(value('sTemp01', 24.5));
    expect((await serverRoom(viewer)).setpoints.sTemp01.value).toBe(24.5);
  });

  test('окно, открытое сразу после команды, получает новое значение, а не устаревшее из файла', async () => {
    const author = await openAs('boris');
    author.send(post('setpoints', { room: 'room01', key: 'Temp', setKey: 'sTemp01', value: 25.5 }));
    await author.expect(value('sTemp01', 25.5));
    const fresh = await openAs('vera');
    const res = await fresh.request({ type: 'get', request: 'config', name: DID, payload: {} }, (m) => m.request === 'config');
    expect(res.payload.room01.setpoints.sTemp01.value).toBe(25.5);

    author.send(post('setpoints', { room: 'room01', key: 'Temp', setKey: 'sTemp01', value: 24.5 }));
    await author.expect(value('sTemp01', 24.5));
  });

  test('уставка вне лимита: setpointError, в устройство не пишется', async () => {
    const author = await openAs('boris');
    const err = await author.request(
      post('setpoints', { room: 'room01', key: 'Temp', setKey: 'sTemp01', value: 50 }),
      (m) => m.request === 'setpointError',
    );
    expect(err.payload.code).toBe('OUT_OF_RANGE');
    await sleep(300);
    expect(device.getHoldingRegisters(101, 1)[0]).toBe(245);
  });

  test('команда «включить» пишется в катушку и подтверждается', async () => {
    const author = await openAs('boris');
    const viewer = await openAs('vera');
    author.send(post('system', { room: 'room01', item_name: 'aFan01', value: true }));
    await waitFor(() => device.coils.get(0) === true);
    await viewer.expect(value('aFan01', true));
    expect((await serverRoom(viewer)).system.aFan01.value).toBe(true);
  });

  test('тег только для чтения: modbusWriteError READ_ONLY, устройство не меняется', async () => {
    const author = await openAs('boris');
    const err = await author.request(
      post('sensors', { room: 'room01', item_name: 'dPress01', value: 7 }),
      (m) => m.request === 'modbusWriteError',
    );
    expect(err.payload).toMatchObject({ code: 'READ_ONLY', item_name: 'dPress01' });
    expect(device.getHoldingRegisters(102, 1)[0]).toBe(3);
  });

  test('устройство вернуло исключение: modbusWriteError автору, подтверждения нет', async () => {
    const author = await openAs('boris');
    const viewer = await openAs('vera');
    device.exceptionOnce = { fc: 0x06, code: 0x02 };
    const err = await author.request(
      post('setpoints', { room: 'room01', key: 'Temp', setKey: 'sTemp01', value: 20 }),
      (m) => m.request === 'modbusWriteError',
    );
    expect(err.payload).toMatchObject({ item_name: 'sTemp01' });
    expect(err.payload.message).toBeTruthy();
    expect(device.getHoldingRegisters(101, 1)[0]).toBe(245);
    await viewer.expectNone(value('sTemp01', 20), 300);
  });

  test('устройство перестало отвечать: ошибка записи автору; после восстановления связи всё работает', async () => {
    const author = await openAs('boris');
    const viewer = await openAs('vera');
    device.silentCount = Number.MAX_SAFE_INTEGER; // молчит на всё: и на опрос, и на запись
    const err = await author.request(
      post('setpoints', { room: 'room01', key: 'Temp', setKey: 'sTemp01', value: 21 }),
      (m) => m.request === 'modbusWriteError',
      8000,
    );
    expect(err.payload).toMatchObject({ item_name: 'sTemp01' });
    expect(err.payload.message).toBeTruthy();
    expect(device.getHoldingRegisters(101, 1)[0]).toBe(245);
    await viewer.expectNone(value('sTemp01', 21), 200);

    // Связь восстановилась: опрос снова приносит значения, команда проходит
    device.silentCount = 0;
    device.setHoldingRegisters(100, [236]);
    await viewer.expect(value('dTemp01', 23.6), 10000);
    author.send(post('setpoints', { room: 'room01', key: 'Temp', setKey: 'sTemp01', value: 21 }));
    await waitFor(() => device.getHoldingRegisters(101, 1)[0] === 210, 8000);
    await viewer.expect(value('sTemp01', 21), 8000);
  });
});

describe('автоматика по значениям с устройства', () => {
  test('уведомление срабатывает по значению с устройства и сбрасывается', async () => {
    const author = await openAs('boris');
    const viewer = await openAs('vera');
    await author.request(post('notification', {
      action: 'create',
      configData: { room: 'room01', section: 'sensors', item: 'dPress01', title: 'Давление', condition: { op: 'gt', value: 5 } },
    }), (m) => m.request === 'notificationSuccess');

    device.setHoldingRegisters(102, [8]);
    const on = await viewer.expect((m) => m.request === 'notificationEvent' && m.payload?.status === 'ON', 8000);
    expect(on.payload).toMatchObject({ id: 'room01:sensors:dPress01', value: 8 });

    device.setHoldingRegisters(102, [2]);
    await viewer.expect((m) => m.request === 'notificationEvent' && m.payload?.status === 'OFF', 8000);
  });

  test('сценарий по значению с устройства пишет команду в устройство', async () => {
    const author = await openAs('boris');
    const viewer = await openAs('vera');
    device.coils.set(0, false);
    await viewer.expect(value('aFan01', false), 8000);

    await author.request(post('scenarios', {
      action: 'create',
      configData: {
        id: 'overheat', title: 'Перегрев',
        when: { point: { room: 'room01', item: 'dTemp01' }, op: 'gt', value: 30 },
        then: [{ set: { room: 'room01', item: 'aFan01' }, value: true }, { notify: 'Перегрев котельной', severity: 'alarm' }],
        // вентилятор раньше включали вручную — без этого сценарий час не трогал бы точку
        options: { manualOverrideSec: 0 },
      },
    }), (m) => m.request === 'scenariosSuccess');

    device.setHoldingRegisters(100, [312]); // 31.2 °C
    const note = await viewer.expect((m) => m.request === 'scenarioNotify', 8000);
    expect(note.payload).toMatchObject({ message: 'Перегрев котельной', severity: 'alarm' });
    await waitFor(() => device.coils.get(0) === true, 8000);
    await viewer.expect(value('aFan01', true), 8000);
  });
});
