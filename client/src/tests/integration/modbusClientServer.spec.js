// Обмен Modbus TCP ↔ сервер ↔ приложение со стороны настоящего store клиента:
// эмулятор устройства (server/tests/helpers/modbusSlaveMock.js) ⇄ настоящий сервер ⇄ store приложения.
// Протокол той же цепочки со стороны сервера — server/tests/integration/modbusDashboard.integration.js.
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
  { username: 'boris', password: 'boris-pass-1', level: 2, dID: DID },
  { username: 'vera', password: 'vera-pass-1', level: 1, dID: DID },
];
const pass = (name) => USERS.find((u) => u.username === name).password;

const MAP = {
  pollInterval: 100,
  republishMs: 60000,
  deviceId: 'plc1',
  dID: DID,
  tags: [
    { room: 'room01', request: 'sensors', item_name: 'dTemp01', item_type: 'dTemp', table: 'holding', address: 100, dataType: 'int16', scale: 0.1, decimals: 1, deadband: 0.05 },
    { room: 'room01', request: 'setpoints', item_name: 'sTemp01', item_type: 'sTemp', table: 'holding', address: 101, dataType: 'int16', scale: 0.1, decimals: 1, writable: true },
  ],
};
const CONFIG = {
  init: { title: 'Игумен', limits: { Temp: { low: 5, high: 35 } } },
  room01: { id: 1, title: 'Котельная' },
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

const room = (store) => store.getters['config/getConfig'](DID).room01 || {};

// Как MainBody (выбор плашки уставки) + SetpointScreen → MainView.sendChangedData
async function sendSetpoint(store, value) {
  await store.dispatch('updatePayloadData', { value: room(store).setpoints.sTemp01.value, param: 'dTemp01', key: 'Temp', setKey: 'sTemp01', id: 1, room: 'room01' });
  await store.dispatch('updateSettingsData', { field: 'request', value: 'setpoints' });
  await store.dispatch('updatePayloadData', { value });
  await store.dispatch('config/updateSetpointServer');
}

beforeAll(async () => {
  device = new ModbusSlaveMock();
  const port = await device.start();
  device.setHoldingRegisters(100, [215, 220]);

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
  for (const s of stores) s.state.websocket.socket?.close();
  if (srv) {
    await srv.stop();
    srv.cleanup();
  }
  if (device) await device.stop();
});

test('после входа в store — значения, прочитанные с устройства', async () => {
  const store = await openApp('vera');
  // если окно открылось раньше первого опроса — значения придут сообщениями сразу после него
  await waitFor(() => room(store).sensors?.dTemp01?.value === 21.5 && room(store).setpoints?.sTemp01?.value === 22);
});

test('изменение на устройстве обновляет store без перезагрузки', async () => {
  const store = await openApp('vera');
  device.setHoldingRegisters(100, [237]);
  await waitFor(() => room(store).sensors.dTemp01.value === 23.7);
});

test('уставка из приложения записана в устройство, другое окно видит подтверждённое значение', async () => {
  const author = await openApp('boris');
  const viewer = await openApp('vera');
  await sendSetpoint(author, 24.5);
  await waitFor(() => device.getHoldingRegisters(101, 1)[0] === 245);
  await waitFor(() => room(viewer).setpoints.sTemp01.value === 24.5);
  await waitFor(() => room(author).setpoints.sTemp01.value === 24.5);
});

test('окно, открытое сразу после изменения, получает новое значение (не устаревшее из файла)', async () => {
  const author = await openApp('boris');
  await sendSetpoint(author, 25.5);
  await waitFor(() => device.getHoldingRegisters(101, 1)[0] === 255);
  await waitFor(() => room(author).setpoints.sTemp01.value === 25.5);
  const fresh = await openApp('vera'); // очередь значений на диск ещё не разобрана таймером
  expect(room(fresh).setpoints.sTemp01.value).toBe(25.5);
  await sendSetpoint(author, 24.5);
  await waitFor(() => room(author).setpoints.sTemp01.value === 24.5);
});

test('уставка вне лимита: сообщение пользователю, устройство не меняется', async () => {
  const author = await openApp('boris');
  await sendSetpoint(author, 50);
  await waitFor(() => author.getters['popup/popupIsVisible']);
  expect(author.getters['popup/popupMessage']).toContain('50');
  expect(device.getHoldingRegisters(101, 1)[0]).toBe(245);
});

test('устройство отказало в записи: пользователь видит ошибку, значение в store прежнее', async () => {
  const author = await openApp('boris');
  device.exceptionOnce = { fc: 0x06, code: 0x02 };
  await sendSetpoint(author, 20);
  await waitFor(() => author.getters['popup/popupIsVisible']);
  expect(author.getters['popup/popupMessage']).toBeTruthy();
  expect(device.getHoldingRegisters(101, 1)[0]).toBe(245);
  expect(room(author).setpoints.sTemp01.value).toBe(24.5);
});
