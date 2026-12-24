// Кондиционер со стороны настоящего store клиента (server/docs/climate.md):
// эмулятор ПЛК (server/tests/helpers/modbusSlaveMock.js) ⇄ настоящий сервер ⇄ store приложения (store/modules/climate.js).
// Протокол той же цепочки со стороны сервера — server/tests/integration/climate.integration.js.
// Запуск: pnpm test:integration (нужны зависимости сервера).
jest.mock('@/store/modules/logger', () => ({
  dev: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
  isDevEnabled: () => false, isInfoEnabled: () => false, isWarnEnabled: () => false, isErrorEnabled: () => false,
}));

const path = require('path');

const SERVER_DIR = path.resolve(__dirname, '../../../../server');
const { startTestServer } = require(path.join(SERVER_DIR, 'tests/helpers/testServer.js'));
const ModbusSlaveMock = require(path.join(SERVER_DIR, 'tests/helpers/modbusSlaveMock.js'));

const DID = 'igumen';
const USERS = [
  { username: 'admin', password: 'admin-pass-1', level: 3, dID: DID },
  { username: 'vera', password: 'vera-pass-1', level: 1, dID: DID },
];
const pass = (name) => USERS.find((u) => u.username === name).password;

const MODE = [
  { value: 0, label: 'Авто' }, { value: 1, label: 'Обогрев' }, { value: 2, label: 'Осушение' },
  { value: 3, label: 'Вентиляция' }, { value: 4, label: 'Охлаждение' },
];
const FAN = [{ value: 0, label: 'Авто' }, { value: 1, label: 'Низкая' }, { value: 2, label: 'Средняя' }, { value: 3, label: 'Высокая' }];
const climate = (role) => ({ unit: 'K1', role });
const reg = (item_name, address, extra) => ({
  room: 'room01', request: 'system', item_name, item_type: 'num', table: 'holding', address, dataType: 'int16', ...extra,
});
// Регистры ПЛК: 200 статус, 201 режим, 202 скорость, 203 уставка, 204 температура, 205 связь, 206 автоуправление
const MAP = {
  pollInterval: 100,
  republishMs: 60000,
  deviceId: 'plc1',
  dID: DID,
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

let device;
let srv;
const stores = [];

async function waitFor(pred, timeout = 8000) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeout) throw new Error('waitFor: условие не выполнилось');
    await new Promise((r) => setTimeout(r, 25));
  }
}

// Окно приложения: вход и загрузка данных, как App.vue
async function openApp(username) {
  localStorage.clear();
  let store;
  jest.isolateModules(() => { store = require('@/store/index.js').default; });
  stores.push(store);
  await store.dispatch('initializeStore');
  await store.dispatch('websocket/connect');
  await store.dispatch('auth/login', { username, password: pass(username) });
  await store.dispatch('initializeSetpointsManager');
  await store.dispatch('config/initialize');
  return store;
}

const config = (store) => store.getters['config/getConfig'](DID);
const value = (store, section, item) => config(store).room01?.[section]?.[item]?.value;
const holding = (address) => device.getHoldingRegisters(address, 1)[0];
const point = (store, role) => config(store).climate.K1.points[role];
// Как ClimateScreen: команда точки кондиционера
const send = (store, role, v) => store.dispatch('climate/send', { role, point: point(store, role), value: v });

beforeAll(async () => {
  device = new ModbusSlaveMock();
  const port = await device.start();
  device.setHoldingRegisters(200, [0, 4, 2, 24, 26, 1, 0]);

  process.env.VUE_APP_EXP = '127.0.0.1';
  srv = await startTestServer({
    users: USERS,
    configs: { [DID]: CONFIG },
    files: { 'modbusMap.json': MAP },
    env: {
      MODBUS_ENABLED: 'true',
      MODBUS_DEVICES: JSON.stringify([{ id: 'plc1', host: '127.0.0.1', port, unitId: 1 }]),
      MODBUS_TIMEOUT: '500',
      MODBUS_RECONNECT_MIN: '200',
      MODBUS_RECONNECT_MAX: '1000',
    },
  });
  process.env.VUE_APP_PORT = String(srv.dashPort);
});

afterAll(async () => {
  for (const s of stores) {
    s.commit('climate/RESET');
    s.state.websocket.socket?.close();
  }
  if (srv) {
    await srv.stop();
    srv.cleanup();
  }
  if (device) await device.stop();
});

test('после входа в store — описание кондиционера и его значения с ПЛК', async () => {
  const store = await openApp('vera');
  expect(config(store).climate.K1.points.mode).toMatchObject({ item: 'dMode07', options: MODE, level: 3 });
  await waitFor(() => value(store, 'system', 'dMode07') === 4 && value(store, 'sensors', 'dCurSetpoint02') === 24);
});

test('уровень 3: режим и питание из панели записаны в ПЛК, ожидание снято, другое окно видит значение', async () => {
  const admin = await openApp('admin');
  const viewer = await openApp('vera');
  await send(admin, 'mode', 1);
  expect(admin.getters['climate/pendingOf'](point(admin, 'mode'))).not.toBeNull();
  await waitFor(() => holding(201) === 1);
  await waitFor(() => admin.getters['climate/pendingOf'](point(admin, 'mode')) === null);
  await waitFor(() => value(viewer, 'system', 'dMode07') === 1);

  await send(admin, 'power', true);
  await waitFor(() => holding(200) === 1);
  await waitFor(() => value(viewer, 'system', 'dStatus06') === 1);
});

test('уровень 1: уставка записана; режим — отказ сервера, ожидание снято, ПЛК не меняется', async () => {
  const vera = await openApp('vera');
  await send(vera, 'setpoint', 22);
  await waitFor(() => holding(203) === 22);
  await waitFor(() => value(vera, 'sensors', 'dCurSetpoint02') === 22);

  await send(vera, 'mode', 0);
  await waitFor(() => vera.getters['popup/popupIsVisible']);
  expect(vera.getters['popup/popupMessage']).toContain('уровня 3');
  expect(vera.getters['climate/pendingOf'](point(vera, 'mode'))).toBeNull();
  expect(holding(201)).toBe(1);
});

test('изменение с пульта (ПЛК меняет регистр) — store обновляется без перезагрузки', async () => {
  const store = await openApp('vera');
  device.setHoldingRegisters(202, [3]);
  await waitFor(() => value(store, 'system', 'dFanSp08') === 3);
  device.setHoldingRegisters(206, [1]);
  await waitFor(() => value(store, 'system', 'dAutoMng17') === 1);
  device.setHoldingRegisters(206, [0]);
});
