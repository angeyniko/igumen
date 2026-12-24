// tests/integration/climate.integration.js
// Кондиционер (docs/climate.md) через настоящие сокеты:
//   эмулятор ПЛК (tests/helpers/modbusSlaveMock.js) ⇄ serverapp.js (отдельный процесс) ⇄ WebSocket приложения.
//
// Проверяется: описание кондиционера в конфигурации (config.climate); питание, режим и скорость пишет
// пользователь уровня 3, уставку — с уровня 1; значения вне вариантов, диапазона и шага в ПЛК не уходят;
// изменение «с пульта» (ПЛК меняет регистр) доходит до всех окон; признак автоуправления; сценарий
// уровня 2 не может управлять питанием.
'use strict';

const { startTestServer } = require('../helpers/testServer');
const { connectClient, login } = require('../helpers/wsClient');
const ModbusSlaveMock = require('../helpers/modbusSlaveMock');

jest.setTimeout(30000);

const DID = 'igumen';
const DEVICE = 'plc1';
const USERS = [
  { username: 'admin', password: 'admin-pass-1', level: 3, dID: DID },
  { username: 'boris', password: 'boris-pass-1', level: 2, dID: DID },
  { username: 'vera', password: 'vera-pass-1', level: 1, dID: DID },
];
const pass = (name) => USERS.find((u) => u.username === name).password;

const MODE = [
  { value: 0, label: 'Авто' }, { value: 1, label: 'Обогрев' }, { value: 2, label: 'Осушение' },
  { value: 3, label: 'Вентиляция' }, { value: 4, label: 'Охлаждение' },
];
const FAN = [{ value: 0, label: 'Авто' }, { value: 1, label: 'Низкая' }, { value: 2, label: 'Средняя' }, { value: 3, label: 'Высокая' }];

// Регистры ПЛК (holding, int16) — как сетевые переменные K1 в server/modbusMap.json:
//   200 статус, 201 режим, 202 скорость, 203 уставка (°C), 204 температура, 205 связь, 206 автоуправление
const climate = (role) => ({ unit: 'K1', role });
const reg = (item_name, address, extra) => ({
  room: 'room01', request: 'system', item_name, item_type: 'num', table: 'holding', address, dataType: 'int16', ...extra,
});
const MAP = {
  pollInterval: 100,
  republishMs: 60000,
  deviceId: DEVICE,
  dID: DID,
  climateUnits: { K1: 'Кондиционер в гостиной' },
  tags: [
    reg('dStatus06', 200, { item_type: 'bool', writable: true, level: 3, climate: climate('power') }),
    reg('dMode07', 201, { writable: true, level: 3, options: MODE, climate: climate('mode') }),
    reg('dFanSp08', 202, { writable: true, level: 3, options: FAN, climate: climate('fan') }),
    reg('dCurSetpoint02', 203, { request: 'sensors', writable: true, min: 16, max: 30, step: 1, climate: climate('setpoint') }),
    reg('dTemp01', 204, { request: 'sensors', climate: climate('temp') }),
    reg('dConnect09', 205, { item_type: 'bool', climate: climate('link') }),
    reg('dAutoMng17', 206, { item_type: 'bool', climate: climate('auto') }),
  ],
};

const CONFIG = {
  init: { title: 'Игумен', limits: { Default: { low: 0, high: 100 } } },
  room01: { id: 1, title: 'Гостиная' },
};

const post = (request, payload) => ({ type: 'post', request, name: DID, payload });
const command = (request, item, v) => post(request, { room: 'room01', item_name: item, item_value: v });
const value = (item, v) => (m) => m.type === 'post' && m.payload?.item_name === item && m.payload?.item_value === v;
const writeError = (code) => (m) => m.type === 'error' && m.request === 'modbusWriteError' && m.payload?.code === code;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const holding = (address) => device.getHoldingRegisters(address, 1)[0];

let device;
let srv;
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

async function getConfig(c) {
  const res = await c.request({ type: 'get', request: 'config', name: DID, payload: {} }, (m) => m.request === 'config');
  return res.payload;
}

beforeAll(async () => {
  device = new ModbusSlaveMock();
  const port = await device.start();
  // выключен, охлаждение, скорость 2, уставка 24, в помещении 26, связь есть, автоуправление выключено
  device.setHoldingRegisters(200, [0, 4, 2, 24, 26, 1, 0]);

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
});

afterAll(async () => {
  await Promise.all(clients.map((c) => c.close().catch(() => {})));
  if (srv) {
    await srv.stop();
    srv.cleanup();
  }
  if (device) await device.stop();
});

describe('описание и значения', () => {
  test('config.climate: точки кондиционера, варианты, диапазон уставки и уровни записи', async () => {
    const c = await openAs('vera');
    let cfg = await getConfig(c);
    const start = Date.now();
    while (cfg.room01?.system?.dAutoMng17?.value === undefined) {
      if (Date.now() - start > 6000) throw new Error(`нет значений с ПЛК: ${JSON.stringify(cfg.room01)}`);
      await sleep(100);
      cfg = await getConfig(c);
    }
    const k1 = cfg.climate.K1;
    expect(k1).toMatchObject({ title: 'Кондиционер в гостиной', room: 'room01' });
    expect(k1.points.power).toEqual({ room: 'room01', section: 'system', item: 'dStatus06', writable: true, level: 3 });
    expect(k1.points.mode).toMatchObject({ item: 'dMode07', writable: true, level: 3, options: MODE });
    expect(k1.points.fan).toMatchObject({ item: 'dFanSp08', options: FAN, level: 3 });
    expect(k1.points.setpoint).toEqual({
      room: 'room01', section: 'sensors', item: 'dCurSetpoint02', writable: true, level: 1, min: 16, max: 30, step: 1,
    });
    expect(k1.points.auto).toEqual({ room: 'room01', section: 'system', item: 'dAutoMng17', writable: false });

    expect(cfg.room01.system.dStatus06.value).toBe(0);
    expect(cfg.room01.system.dMode07.value).toBe(4);
    expect(cfg.room01.sensors.dCurSetpoint02.value).toBe(24);
    expect(cfg.room01.system.dAutoMng17.value).toBe(0);
  });

  test('изменение с пульта или меню ПЛК (регистр меняется в ПЛК) доходит до всех окон', async () => {
    const a = await openAs('vera');
    const b = await openAs('admin');
    device.setHoldingRegisters(201, [1]); // обогрев
    await a.expect(value('dMode07', 1));
    await b.expect(value('dMode07', 1));
    device.setHoldingRegisters(206, [1]); // ПЛК включил автоуправление
    await a.expect(value('dAutoMng17', 1));
    expect((await getConfig(a)).room01.system.dAutoMng17.value).toBe(1);
    device.setHoldingRegisters(206, [0]);
    await a.expect(value('dAutoMng17', 0));
  });
});

describe('команды из приложения', () => {
  test('уровень 3: питание, режим и скорость пишутся в ПЛК и приходят всем окнам', async () => {
    const admin = await openAs('admin');
    const viewer = await openAs('vera');
    admin.send(command('system', 'dStatus06', true));
    await waitFor(() => holding(200) === 1);
    await viewer.expect(value('dStatus06', 1));

    admin.send(command('system', 'dMode07', 4));
    await waitFor(() => holding(201) === 4);
    await viewer.expect(value('dMode07', 4));

    admin.send(command('system', 'dFanSp08', 3));
    await waitFor(() => holding(202) === 3);
    await viewer.expect(value('dFanSp08', 3));

    admin.send(command('system', 'dStatus06', false));
    await waitFor(() => holding(200) === 0);
    await viewer.expect(value('dStatus06', 0));
  });

  test('уровни 1 и 2: питание, режим и скорость — FORBIDDEN, ПЛК не меняется', async () => {
    const boris = await openAs('boris');
    const vera = await openAs('vera');
    boris.send(command('system', 'dMode07', 0));
    const err = await boris.expect(writeError('FORBIDDEN'));
    expect(err.payload).toMatchObject({ room: 'room01', item_name: 'dMode07', message: expect.stringContaining('уровня 3') });
    vera.send(command('system', 'dStatus06', true));
    await vera.expect(writeError('FORBIDDEN'));
    vera.send(command('system', 'dFanSp08', 1));
    await vera.expect(writeError('FORBIDDEN'));
    await sleep(300);
    expect([holding(200), holding(201), holding(202)]).toEqual([0, 4, 3]);
  });

  test('уровень 1: уставка кондиционера пишется в ПЛК', async () => {
    const vera = await openAs('vera');
    const other = await openAs('admin');
    vera.send(command('sensors', 'dCurSetpoint02', 22));
    await waitFor(() => holding(203) === 22);
    await other.expect(value('dCurSetpoint02', 22));
  });

  test('значения вне вариантов, диапазона и шага не уходят в ПЛК', async () => {
    const admin = await openAs('admin');
    admin.send(command('system', 'dMode07', 7));
    const bad = await admin.expect(writeError('BAD_OPTION'));
    expect(bad.payload.message).toContain('«Режим»');
    admin.send(command('sensors', 'dCurSetpoint02', 31));
    await admin.expect(writeError('OUT_OF_RANGE'));
    admin.send(command('sensors', 'dCurSetpoint02', 22.5));
    await admin.expect(writeError('BAD_STEP'));
    await sleep(300);
    expect([holding(201), holding(203)]).toEqual([4, 22]);
  });
});

describe('сценарии', () => {
  const scenario = (id) => ({
    id, title: 'Кондиционер ночью',
    when: { point: { room: 'room01', item: 'dTemp01' }, op: 'gt', value: 50 },
    then: [{ set: { room: 'room01', item: 'dStatus06' }, value: true }],
  });

  test('уровень 2 не может сохранить сценарий, включающий кондиционер; уровень 3 — может', async () => {
    const boris = await openAs('boris');
    boris.send(post('scenarios', { action: 'create', configData: scenario('night') }));
    const err = await boris.expect((m) => m.request === 'scenariosError');
    expect(err.payload).toMatchObject({ code: 'FORBIDDEN_POINT', action: 'create' });

    const admin = await openAs('admin');
    await admin.request(post('scenarios', { action: 'create', configData: scenario('night') }), (m) => m.request === 'scenariosSuccess');
  });
});
