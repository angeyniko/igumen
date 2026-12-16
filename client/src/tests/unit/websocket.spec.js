// src/tests/unit/websocket.spec.js
import { createStore } from 'vuex';
import flushPromises from 'flush-promises';

// Модуль хранит служебное состояние вне Vuex (pending, таймеры),
// поэтому для каждого теста загружаем его заново.
function makeStore({ token = '' } = {}) {
  let websocket;
  jest.isolateModules(() => {
    websocket = require('@/store/modules/websocket').default;
  });

  const actions = {
    handleConfigResponse: jest.fn(),
    handleValueUpdate: jest.fn(),
    refreshConfig: jest.fn(),
    handleAccessError: jest.fn(),
    resume: jest.fn().mockResolvedValue({ username: 'u' }),
  };

  const store = createStore({
    modules: {
      websocket,
      config: { namespaced: true, actions: { handleConfigResponse: actions.handleConfigResponse, handleValueUpdate: actions.handleValueUpdate, refreshConfig: actions.refreshConfig } },
      auth: { namespaced: true, state: () => ({ token }), actions: { handleAccessError: actions.handleAccessError, resume: actions.resume } },
      log: { namespaced: true, actions: { addError: jest.fn() } },
    },
    getters: { dID: () => 'USER123' },
  });
  return { store, actions };
}

async function connect(store) {
  const promise = store.dispatch('websocket/connect');
  jest.advanceTimersByTime(0);
  await flushPromises();
  return promise;
}

const receive = (store, msg) => store.dispatch('websocket/handleMessage', { data: JSON.stringify(msg) });

describe('Vuex WebSocket module', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test('connect открывает сокет по адресу из VUE_APP_EXP:VUE_APP_PORT', async () => {
    const { store } = makeStore();
    const socket = await connect(store);
    expect(socket.url).toBe('ws://localhost:1234');
    expect(store.getters['websocket/isConnected']).toBe(true);
    expect(store.state.websocket.reconnectAttempts).toBe(0);
  });

  test('параллельные connect используют одно соединение', async () => {
    const { store } = makeStore();
    const a = store.dispatch('websocket/connect');
    const b = store.dispatch('websocket/connect');
    jest.advanceTimersByTime(0);
    await flushPromises();
    expect(await a).toBe(await b);
  });

  test('auth-запрос ждёт ответа сервера', async () => {
    const { store } = makeStore();
    const socket = await connect(store);

    const promise = store.dispatch('websocket/send', { type: 'auth', request: 'login', payload: {} });
    await flushPromises();
    expect(JSON.parse(socket.send.mock.calls[0][0])).toMatchObject({ type: 'auth', request: 'login' });

    await receive(store, { type: 'response', request: 'loginSuccess', payload: { token: 't' } });
    await expect(promise).resolves.toMatchObject({ request: 'loginSuccess' });
  });

  test('ошибка auth-запроса приходит с кодом сервера', async () => {
    const { store } = makeStore();
    await connect(store);
    const promise = store.dispatch('websocket/send', { type: 'auth', request: 'login', payload: {} });
    await flushPromises();
    await receive(store, { type: 'error', request: 'loginError', payload: { code: 'BAD_CREDENTIALS', message: 'bad' } });
    await expect(promise).rejects.toMatchObject({ code: 'BAD_CREDENTIALS', message: 'bad' });
  });

  test('auth-запрос без ответа завершается TIMEOUT', async () => {
    const { store } = makeStore();
    await connect(store);
    const promise = store.dispatch('websocket/send', { type: 'auth', request: 'refresh', payload: {} });
    await flushPromises();
    jest.advanceTimersByTime(15000);
    await expect(promise).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  test('обычные сообщения отправляются без ожидания ответа', async () => {
    const { store } = makeStore();
    const socket = await connect(store);
    await expect(store.dispatch('websocket/send', { type: 'get', request: 'config', name: 'USER123' })).resolves.toBeNull();
    expect(socket.send).toHaveBeenCalledTimes(1);
  });

  test('обрыв соединения отклоняет ожидающие запросы и планирует переподключение', async () => {
    const { store } = makeStore();
    const socket = await connect(store);
    const promise = store.dispatch('websocket/send', { type: 'auth', request: 'login', payload: {} });
    await flushPromises();

    socket.mockClose();
    await expect(promise).rejects.toMatchObject({ code: 'NO_CONNECTION' });
    expect(store.getters['websocket/isConnected']).toBe(false);
    expect(store.state.websocket.reconnectAttempts).toBe(1);
  });

  test('переподключение без сессии не падает и не вызывает resume', async () => {
    const { store, actions } = makeStore({ token: '' });
    const socket = await connect(store);
    socket.mockClose();
    jest.advanceTimersByTime(2000);
    await flushPromises();
    jest.advanceTimersByTime(0);
    await flushPromises();
    expect(store.getters['websocket/isConnected']).toBe(true);
    expect(actions.resume).not.toHaveBeenCalled();
  });

  test('после переподключения с сессией вызывается resume и refreshConfig', async () => {
    const { store, actions } = makeStore({ token: 'jwt' });
    const socket = await connect(store);
    socket.mockClose();
    jest.advanceTimersByTime(2000);
    await flushPromises();
    jest.advanceTimersByTime(0);
    await flushPromises();
    expect(actions.resume).toHaveBeenCalled();
    expect(actions.refreshConfig).toHaveBeenCalled();
  });

  test('accessError передаётся в auth/handleAccessError', async () => {
    const { store, actions } = makeStore();
    await receive(store, { type: 'error', request: 'accessError', payload: { code: 'FORBIDDEN_DID' } });
    expect(actions.handleAccessError).toHaveBeenCalledWith(expect.anything(), { code: 'FORBIDDEN_DID' });
  });

  test('post обрабатывается только для своего dID', async () => {
    const { store, actions } = makeStore();
    await receive(store, { type: 'post', request: 'sensors', name: 'OTHER', payload: { a: 1 } });
    expect(actions.handleValueUpdate).not.toHaveBeenCalled();
    await receive(store, { type: 'post', request: 'sensors', name: 'USER123', payload: { a: 1 } });
    expect(actions.handleValueUpdate).toHaveBeenCalledWith(expect.anything(), { dID: 'USER123', payload: { a: 1 }, type: 'sensors' });
  });

  test('response передаётся в config/handleConfigResponse', async () => {
    const { store, actions } = makeStore();
    await receive(store, { type: 'response', request: 'config', name: 'USER123', payload: {} });
    expect(actions.handleConfigResponse).toHaveBeenCalled();
  });

  test('не-JSON сообщение игнорируется', async () => {
    const { store } = makeStore();
    await expect(store.dispatch('websocket/handleMessage', { data: 'oops' })).resolves.toBeUndefined();
  });
});
