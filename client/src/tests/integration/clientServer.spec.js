// Связка клиент ↔ сервер: настоящий store приложения (websocket, auth, config, modes, notifications,
// scenarios, paramTitles, log) работает с настоящим сервером, запущенным отдельным процессом.
// Если формат сообщений клиента и сервера разойдётся, упадёт этот тест, а не модульные (там сервер подменён).
// Значения датчиков присылаются через порт NodeRED — так же, как в работе.
// Запуск: pnpm test:integration (нужны зависимости сервера: cd ../server && pnpm install).
jest.mock('@/store/modules/logger', () => ({
  dev: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
  isDevEnabled: () => false, isInfoEnabled: () => false, isWarnEnabled: () => false, isErrorEnabled: () => false,
}));

const path = require('path');
const fs = require('fs');

const SERVER_DIR = path.resolve(__dirname, '../../../../server');
const { startTestServer } = require(path.join(SERVER_DIR, 'tests/helpers/testServer.js'));
const { connectClient } = require(path.join(SERVER_DIR, 'tests/helpers/wsClient.js'));
const { version: SERVER_VERSION } = require(path.join(SERVER_DIR, 'package.json'));

const DID = 'igumen';
const USERS = [
  { username: 'anna', password: 'anna-pass-1', level: 3, dID: DID },
  { username: 'boris', password: 'boris-pass-1', level: 2, dID: DID },
  { username: 'vera', password: 'vera-pass-1', level: 1, dID: DID },
  { username: 'temp', password: 'temp-pass-1', level: 1, dID: DID, temporary: true },
];
const pass = (name) => USERS.find((u) => u.username === name).password;

const CONFIG = {
  init: { title: 'Игумен', limits: { Default: { low: 5, high: 35 } } },
  room01: {
    id: 1,
    title: 'Гостиная',
    sensors: { dTemp01: { value: 21, type: 'num' }, dHum01: { value: 40, type: 'num' } },
    setpoints: { sTemp01: { value: 22, type: 'num' } },
    system: { aFan01: { value: false, type: 'bool' } },
  },
};

let srv;
let nodeRed;
const stores = [];

function sensor(item, value, section = 'sensors') {
  nodeRed.send({ type: 'post', request: section, name: DID, payload: { room: 'room01', item_name: item, item_value: value, item_type: 'num' } });
}

async function waitFor(pred, timeout = 8000) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeout) throw new Error('waitFor: условие не выполнилось');
    await new Promise((r) => setTimeout(r, 25));
  }
}

// Отдельный экземпляр приложения (store со своим соединением) — как отдельная вкладка браузера
async function openApp() {
  let store;
  jest.isolateModules(() => { store = require('@/store/index.js').default; });
  stores.push(store);
  await store.dispatch('initializeStore');
  await store.dispatch('websocket/connect');
  await store.dispatch('websocket/whenSessionReady');
  return store;
}

async function loginApp(username) {
  localStorage.clear();
  const store = await openApp();
  await store.dispatch('auth/login', { username, password: pass(username) });
  return store;
}

// То, что делает App.vue после входа (sessionReady)
async function loadData(store) {
  await Promise.all([store.dispatch('modes/request'), store.dispatch('paramTitles/request')]);
  await store.dispatch('initializeSetpointsManager');
  await store.dispatch('config/initialize');
}

beforeAll(async () => {
  process.env.VUE_APP_EXP = '127.0.0.1';
  srv = await startTestServer({ users: USERS, configs: { [DID]: CONFIG } });
  process.env.VUE_APP_PORT = String(srv.dashPort);
  nodeRed = await connectClient(srv.redUrl);
  sensor('dTemp01', 21);
});

afterAll(async () => {
  for (const s of stores) s.state.websocket.socket?.close();
  await nodeRed?.close().catch(() => {});
  if (srv) {
    await srv.stop();
    srv.cleanup();
  }
});

describe('вход и сессия', () => {
  test('auth/login: сессия подтверждена сервером, версия и длина пароля из loginSuccess', async () => {
    const store = await loginApp('boris');
    expect(store.getters['auth/isAuthenticated']).toBe(true);
    expect(store.getters.dID).toBe(DID);
    expect(store.getters['auth/serverVersion']).toBe(SERVER_VERSION);
    expect(store.getters['auth/passwordMinLength']).toBe(8);
    expect(store.getters['auth/confirmedAt']).toBeGreaterThanOrEqual(store.getters['websocket/connectedAt']);
  });

  test('неверный пароль — ошибка с текстом сервера', async () => {
    localStorage.clear();
    const store = await openApp();
    await expect(store.dispatch('auth/login', { username: 'anna', password: 'wrong-pass-1' }))
      .rejects.toThrow('Неверный логин или пароль');
    expect(store.getters['auth/isAuthenticated']).toBe(false);
  });

  test('перезагрузка страницы: сессия восстанавливается по сохранённому токену (resume)', async () => {
    await loginApp('vera');
    const reloaded = await openApp(); // authSession в localStorage остался от входа
    expect(reloaded.getters['auth/isAuthenticated']).toBe(true);
    expect(reloaded.getters.user).toBe('vera');
    expect(reloaded.getters['auth/confirmedAt']).toBeGreaterThanOrEqual(reloaded.getters['websocket/connectedAt']);
  });

  test('временный пароль: вход с пометкой, «оставить текущий» её снимает', async () => {
    const store = await loginApp('temp');
    expect(store.getters['auth/mustChangePassword']).toBe(true);
    await store.dispatch('auth/changePassword', { oldPassword: pass('temp'), newPassword: pass('temp') });
    expect(store.getters['auth/mustChangePassword']).toBe(false);
    await loadData(store);
    expect(store.getters['config/getConfig'](DID).room01).toBeTruthy();
  });

  test('profile: данные учётной записи', async () => {
    const store = await loginApp('vera');
    const profile = await store.dispatch('auth/fetchProfile');
    expect(profile).toMatchObject({ username: 'vera' });
  });
});

describe('данные', () => {
  test('загрузка конфигурации, режимов и названий после входа', async () => {
    const store = await loginApp('vera');
    await loadData(store);
    expect(store.getters['config/getConfig'](DID).room01.setpoints.sTemp01.value).toBe(22);
    expect(store.getters['modes/loaded']).toBe(true);
    expect(store.getters['modes/active']).toEqual(expect.any(Array));
  });

  test('значение от NodeRED появляется в store', async () => {
    const store = await loginApp('vera');
    await loadData(store);
    sensor('dTemp01', 23.5);
    await waitFor(() => store.getters['config/getConfig'](DID).room01.sensors.dTemp01.value === 23.5);
  });

  test('уставка: отправка как с экрана, значение у другого окна и в файле сервера', async () => {
    const author = await loginApp('boris');
    await loadData(author);
    const other = await loginApp('anna');
    await loadData(other);

    // как MainBody.singleClickAction + SetpointScreen → MainView.sendChangedData
    await author.dispatch('updatePayloadData', { value: 22, param: 'dTemp01', key: 'Temp', setKey: 'sTemp01', id: 1, room: 'room01' });
    await author.dispatch('updateSettingsData', { field: 'request', value: 'setpoints' });
    await author.dispatch('updatePayloadData', { value: 25 });
    await author.dispatch('config/updateSetpointServer');

    await waitFor(() => author.getters['config/getConfig'](DID).room01.setpoints.sTemp01.value === 25);
    await waitFor(() => other.getters['config/getConfig'](DID).room01.setpoints.sTemp01.value === 25);
    expect(srv.readJson(`${DID}.json`).room01.setpoints.sTemp01.value).toBe(25);
  });

  test('уставка вне лимита: сервер отклоняет, пользователь видит сообщение', async () => {
    const author = await loginApp('boris');
    await loadData(author);
    await author.dispatch('updatePayloadData', { value: 25, param: 'dTemp01', key: 'Temp', setKey: 'sTemp01', id: 1, room: 'room01' });
    await author.dispatch('updateSettingsData', { field: 'request', value: 'setpoints' });
    await author.dispatch('updatePayloadData', { value: 99 });
    await author.dispatch('config/updateSetpointServer');
    await waitFor(() => author.getters['popup/popupIsVisible']);
    expect(author.getters['popup/popupMessage']).toContain('99');
    expect(srv.readJson(`${DID}.json`).room01.setpoints.sTemp01.value).toBe(25);
  });
});

describe('режимы, названия, права', () => {
  test('modes/toggle: подтверждение сервера, состояние у другого окна', async () => {
    const author = await loginApp('boris');
    await loadData(author);
    const viewer = await loginApp('vera');
    await loadData(viewer);
    const res = await author.dispatch('modes/toggle', { mode: 'eco', on: true });
    expect(res.active).toContain('eco');
    await waitFor(() => viewer.getters['modes/active'].includes('eco'));
    await author.dispatch('modes/toggle', { mode: 'eco', on: false });
  });

  test('нет прав: правка режима отклоняется сразу (FORBIDDEN), без ожидания таймаута', async () => {
    const viewer = await loginApp('vera');
    await loadData(viewer);
    const started = Date.now();
    await expect(viewer.dispatch('modes/toggle', { mode: 'guard', on: true })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(Date.now() - started).toBeLessThan(3000);
  });

  test('paramTitles/save: своё название у всех окон dID', async () => {
    const admin = await loginApp('anna');
    await loadData(admin);
    const viewer = await loginApp('vera');
    await loadData(viewer);
    await admin.dispatch('paramTitles/save', { room: 'room01', section: 'sensors', item: 'dHum01', title: 'Влажность в зале' });
    await waitFor(() => JSON.stringify(viewer.state.paramTitles).includes('Влажность в зале'));
  });
});

describe('уведомления и сценарии', () => {
  test('уведомление: создание из приложения, событие ON по значению NodeRED, сброс', async () => {
    const author = await loginApp('boris');
    await loadData(author);
    const viewer = await loginApp('vera');
    await loadData(viewer);
    const id = 'room01:sensors:dTemp01';

    await author.dispatch('notifications/save', {
      action: 'create',
      configData: { room: 'room01', section: 'sensors', item: 'dTemp01', title: 'Температура', condition: { op: 'gt', value: 30 }, message: 'Жарко' },
    });
    await waitFor(() => Boolean(viewer.getters['notifications/itemOf'](id)));

    sensor('dTemp01', 31);
    await waitFor(() => viewer.getters['notifications/statusOf'](id)?.status === 'ON');
    expect(viewer.getters['notifications/isActive'](id)).toBe(true);

    sensor('dTemp01', 22);
    await waitFor(() => viewer.getters['notifications/statusOf'](id)?.status === 'OFF');
  });

  test('сценарий: сохранение, оповещение во всплывающем окне, журнал движка', async () => {
    const author = await loginApp('boris');
    await loadData(author);
    await author.dispatch('scenarios/request');
    await waitFor(() => author.getters['scenarios/loaded']);

    await author.dispatch('scenarios/save', {
      action: 'create',
      configData: {
        id: 'humid', title: 'Сырость',
        when: { point: { room: 'room01', item: 'dHum01' }, op: 'gt', value: 70 },
        then: [{ notify: 'Сырость в гостиной', severity: 'warning' }, { set: { room: 'room01', item: 'aFan01' }, value: true }],
      },
    });
    await waitFor(() => Boolean(author.getters['scenarios/byId']('humid')));

    sensor('dHum01', 80);
    await waitFor(() => author.getters['popup/popupIsVisible'] && author.getters['popup/popupMessage'].includes('Сырость в гостиной'));
    await waitFor(() => author.getters['config/getConfig'](DID).room01.system?.aFan01?.value === true);

    await author.dispatch('scenarios/requestLog');
    await waitFor(() => Boolean(author.getters['scenarios/log']));
    expect(JSON.stringify(author.getters['scenarios/log'])).toContain('humid');
  });
});

describe('журнал ошибок приложения', () => {
  test('log/addError доходит до сервера и записывается в файл при остановке', async () => {
    const store = await loginApp('vera');
    await store.dispatch('log/addError', { error: new TypeError('integration client error'), source: 'vue' });
    await new Promise((r) => setTimeout(r, 300));

    for (const s of stores) s.state.websocket.socket?.close();
    stores.length = 0;
    const exit = await srv.stop();
    expect(exit.code).toBe(0);

    const lines = fs.readFileSync(path.join(srv.dataDir, 'logs', 'client.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toContainEqual(expect.objectContaining({
      user: 'vera', dID: DID, source: 'vue', message: 'TypeError: integration client error',
    }));
  });
});
