// tests/integration/dashboard.integration.js
// Связка клиент ↔ сервер через настоящий WebSocket: serverapp.js запущен отдельным процессом
// (tests/helpers/testServer.js), тест говорит с ним сообщениями в том же формате, что и приложение
// (client/src/store/modules/*), а значения датчиков присылает через порт NodeRED, как NodeRED.
//
// Проверяется протокол целиком: вход, временный пароль, восстановление сессии, права и dID,
// уставки (лимиты, рассылка, запись в файл), данные NodeRED, режимы, свои названия, уведомления
// (событие ON/OFF), сценарии (оповещение, команда, журнал), сброс своего пароля, журнал ошибок
// приложения (запись в файл при остановке сервера).
'use strict';

const path = require('path');
const fs = require('fs');
const { startTestServer } = require('../helpers/testServer');
const { connectClient, login } = require('../helpers/wsClient');
const { version: SERVER_VERSION } = require('../../package.json');

jest.setTimeout(30000);

const DID = 'igumen';
const OTHER_DID = 'dacha';

const USERS = [
  { username: 'anna', password: 'anna-pass-1', level: 3, dID: DID },
  { username: 'boris', password: 'boris-pass-1', level: 2, dID: DID },
  { username: 'vera', password: 'vera-pass-1', level: 1, dID: DID },
  { username: 'temp', password: 'temp-pass-1', level: 1, dID: DID, temporary: true },
  { username: 'gleb', password: 'gleb-pass-1', level: 2, dID: OTHER_DID },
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

const get = (request, name = DID) => ({ type: 'get', request, name, payload: {} });
const post = (request, payload, name = DID) => ({ type: 'post', request, name, payload });
const is = (type, request) => (m) => m.type === type && m.request === request;
const accessError = (code) => (m) => m.request === 'accessError' && m.payload?.code === code;

let srv;
const clients = [];

async function open() {
  const c = await connectClient(srv.url);
  clients.push(c);
  await c.expect(is('info', 'serverConnected'));
  return c;
}

async function openAs(username) {
  const c = await open();
  await login(c, username, pass(username));
  return c;
}

// NodeRED: значение датчика (порт без авторизации; dID привязывается по первому сообщению)
let nodeRed;
function sensor(item, value, section = 'sensors', room = 'room01') {
  nodeRed.send({ type: 'post', request: section, name: DID, payload: { room, item_name: item, item_value: value, item_type: typeof value === 'boolean' ? 'bool' : 'num' } });
}

beforeAll(async () => {
  srv = await startTestServer({ users: USERS, configs: { [DID]: CONFIG, [OTHER_DID]: { init: { title: 'Дача' } } } });
  nodeRed = await connectClient(srv.redUrl);
  clients.push(nodeRed);
  sensor('dTemp01', 21);
});

afterAll(async () => {
  await Promise.all(clients.map((c) => c.close().catch(() => {})));
  if (srv) {
    await srv.stop();
    srv.cleanup();
  }
});

describe('подключение и вход', () => {
  test('при подключении сервер присылает info/serverConnected', async () => {
    const c = await connectClient(srv.url);
    clients.push(c);
    await c.expect(is('info', 'serverConnected'));
  });

  test('без входа запрос данных отклоняется NO_SESSION', async () => {
    const c = await open();
    await c.request(get('config'), accessError('NO_SESSION'));
  });

  test('неверный пароль — loginError', async () => {
    const c = await open();
    const res = await c.request(
      { type: 'auth', request: 'login', name: '', payload: { username: 'anna', password: 'wrong-pass-1' } },
      is('error', 'loginError'),
    );
    expect(res.payload.code).toBe('BAD_CREDENTIALS');
  });

  test('loginSuccess: токен, уровень, dID, версия сервера, минимальная длина пароля', async () => {
    const c = await open();
    const p = await login(c, 'boris', pass('boris'));
    expect(p).toMatchObject({
      username: 'boris', userlevel: 2, dID: DID, mustChangePassword: false,
      serverVersion: SERVER_VERSION, passwordMinLength: 8,
    });
    expect(typeof p.token).toBe('string');
    expect(p.profile).toMatchObject({ username: 'boris' });
  });

  test('сообщения неизвестного типа сервер молча отбрасывает', async () => {
    const c = await openAs('vera');
    c.send({ type: 'error', request: 'error', name: DID, payload: { message: 'x' } });
    await c.expectNone(() => true, 300);
  });

  test('get config: конфигурация dID', async () => {
    const c = await openAs('vera');
    const res = await c.request(get('config'), is('response', 'config'));
    expect(res.name).toBe(DID);
    expect(res.payload.room01.setpoints.sTemp01).toMatchObject({ value: 22 });
  });
});

describe('временный пароль', () => {
  test('до смены — MUST_CHANGE_PASSWORD; «оставить текущий» снимает пометку', async () => {
    const c = await open();
    const p = await login(c, 'temp', pass('temp'));
    expect(p.mustChangePassword).toBe(true);
    await c.request(get('config'), accessError('MUST_CHANGE_PASSWORD'));

    const res = await c.request(
      { type: 'auth', request: 'changePassword', name: '', payload: { oldPassword: pass('temp'), newPassword: pass('temp') } },
      (m) => m.request === 'changePasswordSuccess' || m.request === 'changePasswordError',
    );
    expect(res.request).toBe('changePasswordSuccess');
    await c.request(get('config'), is('response', 'config'));
  });

  test('после снятия пометки тот же пароль снова не принимается (SAME_PASSWORD)', async () => {
    const c = await openAs('temp');
    const res = await c.request(
      { type: 'auth', request: 'changePassword', name: '', payload: { oldPassword: pass('temp'), newPassword: pass('temp') } },
      (m) => m.request === 'changePasswordSuccess' || m.request === 'changePasswordError',
    );
    expect(res.request).toBe('changePasswordError');
    expect(res.payload.code).toBe('SAME_PASSWORD');
  });
});

describe('сессия: resume, refresh, profile, logout', () => {
  test('новое соединение восстанавливает сессию по токену', async () => {
    const first = await open();
    const { token } = await login(first, 'vera', pass('vera'));

    const c = await open();
    const res = await c.request(
      { type: 'auth', request: 'resume', name: '', payload: { token } },
      (m) => m.request === 'loginSuccess' || m.request === 'resumeError',
    );
    expect(res.request).toBe('loginSuccess');
    expect(res.payload).toMatchObject({ username: 'vera', dID: DID, serverVersion: SERVER_VERSION });

    const refreshed = await c.request({ type: 'auth', request: 'refresh', name: '', payload: {} }, (m) => /^refresh/.test(m.request));
    expect(refreshed.request).toBe('refreshSuccess');

    const profile = await c.request({ type: 'auth', request: 'profile', name: '', payload: {} }, (m) => /^profile/.test(m.request));
    expect(profile.payload.profile).toMatchObject({ username: 'vera' });

    await c.request({ type: 'auth', request: 'logout', name: '', payload: {} }, (m) => m.request === 'logoutSuccess');
    await c.request(get('config'), accessError('NO_SESSION'));
  });

  test('неверный токен — resumeError', async () => {
    const c = await open();
    await c.request({ type: 'auth', request: 'resume', name: '', payload: { token: 'bad.token.x' } }, (m) => m.request === 'resumeError');
  });
});

describe('права и dID', () => {
  test('уровень 1: режимы менять и сценарии читать нельзя (FORBIDDEN)', async () => {
    const c = await openAs('vera');
    await c.request(post('modes', { mode: 'guard', on: true }), accessError('FORBIDDEN'));
    await c.request(get('scenarios'), accessError('FORBIDDEN'));
    await c.request(get('scenarioLog'), accessError('FORBIDDEN'));
  });

  test('уровень 2: свои названия менять нельзя (FORBIDDEN)', async () => {
    const c = await openAs('boris');
    await c.request(post('paramTitles', { room: 'room01', section: 'sensors', item: 'dTemp01', title: 'x' }), accessError('FORBIDDEN'));
  });

  test('чужой dID — FORBIDDEN_DID', async () => {
    const c = await openAs('anna');
    await c.request(get('config', OTHER_DID), accessError('FORBIDDEN_DID'));
  });

  test('неизвестный post — unknownRequest, в NodeRED не пересылается', async () => {
    const c = await openAs('boris');
    const res = await c.request(post('somethingNew', { a: 1 }), (m) => m.request === 'unknownRequest');
    expect(res.payload.code).toBe('UNKNOWN_REQUEST');
    await nodeRed.expectNone((m) => m.request === 'somethingNew', 300);
  });
});

describe('уставки', () => {
  test('в пределах лимита: файл, ответ автору, рассылка другим окнам dID и в NodeRED', async () => {
    const author = await openAs('boris');
    const other = await openAs('anna');
    const stranger = await openAs('gleb');

    const res = await author.request(
      post('setpoints', { room: 'room01', key: 'Temp', setKey: 'sTemp01', value: 24 }),
      is('response', 'config'),
    );
    expect(res.payload.room01.setpoints.sTemp01.value).toBe(24);
    await other.expect((m) => m.type === 'post' && m.request === 'setpoints' && m.payload?.value === 24);
    await nodeRed.expect((m) => m.type === 'post' && m.request === 'setpoints' && m.name === DID);
    await stranger.expectNone((m) => m.request === 'setpoints', 300);
    expect(srv.readJson(`${DID}.json`).room01.setpoints.sTemp01.value).toBe(24);
  });

  test('вне лимита: setpointError, файл не меняется, рассылки нет', async () => {
    const author = await openAs('boris');
    const other = await openAs('anna');
    const err = await author.request(
      post('setpoints', { room: 'room01', key: 'Temp', setKey: 'sTemp01', value: 99 }),
      is('error', 'setpointError'),
    );
    expect(err.payload.code).toBe('OUT_OF_RANGE');
    await other.expectNone((m) => m.request === 'setpoints' && m.payload?.value === 99, 300);
    expect(srv.readJson(`${DID}.json`).room01.setpoints.sTemp01.value).toBe(24);
  });
});

describe('данные NodeRED', () => {
  test('значение датчика доходит до окон dID и записывается в файл; чужой dID его не получает', async () => {
    const c = await openAs('vera');
    const stranger = await openAs('gleb');
    sensor('dTemp01', 23.5);
    const msg = await c.expect((m) => m.type === 'post' && m.request === 'sensors' && m.payload?.item_value === 23.5);
    expect(msg.payload).toMatchObject({ room: 'room01', item_name: 'dTemp01' });
    await stranger.expectNone((m) => m.request === 'sensors', 300);
    // Очередь на диск разбирается раз в 15 с, но выдача конфигурации её дописывает
    const cfg = await c.request(get('config'), is('response', 'config'));
    expect(cfg.payload.room01.sensors.dTemp01.value).toBe(23.5);
    expect(srv.readJson(`${DID}.json`).room01.sensors.dTemp01.value).toBe(23.5);
  });
});

describe('режимы', () => {
  test('включение режима: modesSuccess автору, состояние всем окнам dID, get modes', async () => {
    const author = await openAs('boris');
    const viewer = await openAs('vera');
    const res = await author.request(post('modes', { mode: 'guard', on: true }), is('response', 'modesSuccess'));
    expect(res.payload.active).toContain('guard');
    const pushed = await viewer.expect(is('response', 'modes'));
    expect(pushed.payload.active).toContain('guard');
    await nodeRed.expectNone((m) => m.request === 'modes', 200);

    const state = await viewer.request(get('modes'), is('response', 'modes'));
    expect(state.payload.active).toContain('guard');

    await author.request(post('modes', { mode: 'guard', on: false }), is('response', 'modesSuccess'));
  });
});

describe('свои названия параметров', () => {
  test('администратор меняет название — paramTitlesSuccess и рассылка окнам dID', async () => {
    const admin = await openAs('anna');
    const viewer = await openAs('vera');
    await admin.request(
      post('paramTitles', { room: 'room01', section: 'sensors', item: 'dTemp01', title: 'Температура в зале' }),
      is('response', 'paramTitlesSuccess'),
    );
    const pushed = await viewer.expect(is('response', 'paramTitles'));
    expect(JSON.stringify(pushed.payload.items)).toContain('Температура в зале');
    const list = await viewer.request(get('paramTitles'), is('response', 'paramTitles'));
    expect(JSON.stringify(list.payload)).toContain('Температура в зале');
  });
});

describe('уведомления по условиям', () => {
  test('создание, событие ON при выполнении условия, сброс OFF', async () => {
    const author = await openAs('boris');
    const viewer = await openAs('vera');
    const res = await author.request(post('notification', {
      action: 'create',
      configData: { room: 'room01', section: 'sensors', item: 'dTemp01', title: 'Температура', condition: { op: 'gt', value: 30 }, message: 'Жарко' },
    }), is('response', 'notificationSuccess'));
    expect(res.payload).toEqual({ action: 'create', id: 'room01:sensors:dTemp01' });
    await viewer.expect((m) => m.request === 'notification' && m.payload?.['room01:sensors:dTemp01']);

    sensor('dTemp01', 31);
    const on = await viewer.expect((m) => m.request === 'notificationEvent' && m.payload?.status === 'ON', 8000);
    expect(on.payload).toMatchObject({ id: 'room01:sensors:dTemp01', value: 31, message: 'Жарко' });
    expect(on.payload.eventId).toBeTruthy();
    await author.expect((m) => m.request === 'notificationEvent' && m.payload?.eventId === on.payload.eventId);

    const status = await viewer.request(get('notificationStatus'), is('response', 'notificationStatus'));
    expect(status.payload['room01:sensors:dTemp01']).toMatchObject({ status: 'ON', eventId: on.payload.eventId });

    sensor('dTemp01', 22);
    const off = await viewer.expect((m) => m.request === 'notificationEvent' && m.payload?.status === 'OFF', 8000);
    expect(off.payload.reason).toBe('condition');
  });

  test('get config присылает и конфигурацию уведомлений', async () => {
    const c = await openAs('vera');
    c.send(get('config'));
    await c.expect(is('response', 'config'));
    const list = await c.expect(is('response', 'notification'));
    expect(list.payload['room01:sensors:dTemp01']).toBeTruthy();
  });
});

describe('сценарии (выполняет сервер)', () => {
  test('условие выполнено — оповещение окнам и команда в систему, запись в журнал', async () => {
    const author = await openAs('boris');
    const editor = await openAs('anna');
    const viewer = await openAs('vera');
    const res = await author.request(post('scenarios', {
      action: 'create',
      configData: {
        id: 'humid', title: 'Сырость',
        when: { point: { room: 'room01', item: 'dHum01' }, op: 'gt', value: 70 },
        then: [
          { notify: 'Сырость в гостиной', severity: 'warning' },
          { set: { room: 'room01', item: 'aFan01' }, value: true },
        ],
      },
    }), is('response', 'scenariosSuccess'));
    expect(res.payload).toEqual({ action: 'create', id: 'humid' });
    // Набор сценариев — окнам с уровнем ≥ 2; уровень 1 его не получает
    await editor.expect((m) => m.request === 'scenarios' && m.payload?.scenarios?.humid);
    await viewer.expectNone((m) => m.request === 'scenarios', 200);

    sensor('dHum01', 80);
    const note = await viewer.expect((m) => m.request === 'scenarioNotify', 8000);
    expect(note.payload).toMatchObject({ message: 'Сырость в гостиной', severity: 'warning' });
    await viewer.expect((m) => m.type === 'post' && m.request === 'system' && m.payload?.item_name === 'aFan01', 8000);
    await waitForFile(() => srv.readJson(`${DID}.json`)?.room01?.system?.aFan01?.value === true);

    const log = await author.request(get('scenarioLog'), is('response', 'scenarioLog'));
    expect(log.payload.running).toBe(true);
    expect(JSON.stringify(log.payload.log)).toContain('humid');
  });

  test('неверный сценарий — scenariosError', async () => {
    const author = await openAs('boris');
    const err = await author.request(post('scenarios', { action: 'create', configData: { id: 'bad', title: 'x' } }), is('error', 'scenariosError'));
    expect(err.payload.message).toBeTruthy();
  });
});

describe('сброс своего пароля', () => {
  test('все сессии пользователя завершаются, вход — снова с временным паролем', async () => {
    const a = await open();
    const { token } = await login(a, 'gleb', pass('gleb'));
    const b = await openAs('gleb');

    await a.request({ type: 'auth', request: 'resetOwnPassword', name: '', payload: {} }, (m) => m.request === 'resetOwnPasswordSuccess');
    await b.request(get('config', OTHER_DID), accessError('NO_SESSION'));

    const c = await open();
    await c.request({ type: 'auth', request: 'resume', name: '', payload: { token } }, (m) => m.request === 'resumeError');
    const p = await login(c, 'gleb', pass('gleb'));
    expect(p.mustChangePassword).toBe(true);
  });
});

describe('журнал ошибок приложения', () => {
  test('post/clientLog без ответа и без пересылки; при остановке сервера журнал и очередь значений записаны', async () => {
    const c = await openAs('vera');
    c.send(post('clientLog', { level: 'error', source: 'vue', message: 'TypeError: integration', route: '/', version: '3.0.0' }));
    await c.expectNone(() => true, 300);
    await nodeRed.expectNone((m) => m.request === 'clientLog', 100);
    sensor('dHum01', 55.5); // сразу перед остановкой: должно попасть в файл при штатном завершении
    await c.expect((m) => m.request === 'sensors' && m.payload?.item_value === 55.5);

    await Promise.all(clients.map((x) => x.close().catch(() => {})));
    clients.length = 0;
    const exit = await srv.stop();
    expect(exit.code).toBe(0);

    const file = path.join(srv.dataDir, 'logs', 'client.log');
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toContainEqual(expect.objectContaining({
      user: 'vera', dID: DID, source: 'vue', message: 'TypeError: integration', version: '3.0.0',
    }));
    expect(srv.readJson(`${DID}.json`).room01.sensors.dHum01.value).toBe(55.5);
  });
});

async function waitForFile(pred, timeout = 5000) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeout) throw new Error('файл не обновился');
    await new Promise((r) => setTimeout(r, 50));
  }
}
