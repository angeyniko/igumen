// src/tests/unit/sessionRestore.spec.js
// Восстановление сессии после открытия сокета (websocket/onConnected)
// и обработка accessError (auth/handleAccessError).

jest.mock('@/store/modules/logger', () => ({
  info: jest.fn(), dev: jest.fn(), warn: jest.fn(), error: jest.fn(),
  isInfoEnabled: () => false, isDevEnabled: () => false, isErrorEnabled: () => false,
}));

import websocket from '@/store/modules/websocket';
import auth from '@/store/modules/auth';

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('websocket/onConnected', () => {
  function makeContext({ token = 'jwt', resumeResult = { username: 'u' }, config = {}, mustChangePassword = false } = {}) {
    const rootState = { auth: { token } };
    const dispatch = jest.fn(async (action) => {
      if (action === 'auth/resume') {
        if (!resumeResult) rootState.auth.token = '';
        return resumeResult;
      }
      return undefined;
    });
    return {
      rootState,
      dispatch,
      rootGetters: { dID: 'igumen', 'config/getConfig': () => config, 'auth/mustChangePassword': mustChangePassword },
    };
  }

  test('без токена ничего не делает', async () => {
    const ctx = makeContext({ token: '' });
    await expect(websocket.actions.onConnected(ctx, {})).resolves.toBeNull();
    expect(ctx.dispatch).not.toHaveBeenCalled();
  });

  test('первое подключение: resume и загрузка конфигурации, если её ещё нет', async () => {
    const ctx = makeContext();
    await websocket.actions.onConnected(ctx, { isReconnect: false });
    await flush();
    expect(ctx.dispatch).toHaveBeenCalledWith('auth/resume', null, { root: true });
    expect(ctx.dispatch).toHaveBeenCalledWith('initializeSetpointsManager', null, { root: true });
    expect(ctx.dispatch).toHaveBeenCalledWith('config/initialize', null, { root: true });
  });

  test('после восстановления сессии — режимы и свои названия параметров; камер и журнала сообщений нет', async () => {
    const ctx = makeContext();
    await websocket.actions.onConnected(ctx, {});
    expect(ctx.dispatch).toHaveBeenCalledWith('modes/request', null, { root: true });
    expect(ctx.dispatch).toHaveBeenCalledWith('paramTitles/request', null, { root: true });
    const actions = ctx.dispatch.mock.calls.map(([a]) => a);
    expect(actions.some((a) => /^(video|messages)\//.test(a))).toBe(false);
  });

  test('временный пароль: сессия восстановлена, данные не запрашиваются (их загрузит App.vue после смены)', async () => {
    const ctx = makeContext({ mustChangePassword: true });
    await expect(websocket.actions.onConnected(ctx, {})).resolves.toEqual({ username: 'u' });
    expect(ctx.dispatch).toHaveBeenCalledWith('auth/resume', null, { root: true });
    expect(ctx.dispatch).toHaveBeenCalledTimes(1);
  });

  test('конфигурация уже загружена: перезапрос вместо полной инициализации', async () => {
    const ctx = makeContext({ config: { room01: {} } });
    await websocket.actions.onConnected(ctx, { isReconnect: true });
    expect(ctx.dispatch).toHaveBeenCalledWith('config/refreshConfig', null, { root: true });
    expect(ctx.dispatch).not.toHaveBeenCalledWith('config/initialize', null, { root: true });
  });

  test('сервер отверг токен: переход на вход', async () => {
    const ctx = makeContext({ resumeResult: null });
    await websocket.actions.onConnected(ctx, {});
    expect(ctx.dispatch).toHaveBeenCalledWith('auth/redirectToLogin', null, { root: true });
  });

  test('нет связи при resume (токен сохранён): без выхода и без загрузки данных', async () => {
    const ctx = makeContext();
    ctx.dispatch.mockImplementation(async () => null); // resume вернул null, токен на месте
    await websocket.actions.onConnected(ctx, {});
    expect(ctx.dispatch).not.toHaveBeenCalledWith('auth/redirectToLogin', null, { root: true });
    expect(ctx.dispatch).not.toHaveBeenCalledWith('config/initialize', null, { root: true });
  });

  test('main.js ждёт результат через whenSessionReady', async () => {
    await expect(websocket.actions.whenSessionReady()).resolves.toBeNull();
  });
});

describe('auth/handleAccessError', () => {
  function makeContext({ token = 'jwt', resume } = {}) {
    const state = { token };
    const dispatch = jest.fn(async (action) => {
      if (action === 'resume') return resume(state);
      return undefined;
    });
    return { state, dispatch };
  }

  test('NO_SESSION: сначала resume, при успехе остаёмся в системе и перезапрашиваем данные', async () => {
    const ctx = makeContext({ resume: () => ({ username: 'u' }) });
    await auth.actions.handleAccessError(ctx, { code: 'NO_SESSION' });
    expect(ctx.dispatch).toHaveBeenCalledWith('resume');
    expect(ctx.dispatch).toHaveBeenCalledWith('config/refreshConfig', null, { root: true });
    expect(ctx.dispatch).not.toHaveBeenCalledWith('redirectToLogin');
  });

  test('NO_SESSION и отказ resume: выход на /login', async () => {
    const ctx = makeContext({ resume: (state) => { state.token = ''; return null; } });
    await auth.actions.handleAccessError(ctx, { code: 'NO_SESSION' });
    expect(ctx.dispatch).toHaveBeenCalledWith('redirectToLogin');
  });

  test('NO_SESSION и обрыв связи (токен сохранён): без выхода', async () => {
    const ctx = makeContext({ resume: () => null });
    await auth.actions.handleAccessError(ctx, { code: 'NO_SESSION' });
    expect(ctx.dispatch).not.toHaveBeenCalledWith('redirectToLogin');
  });

  test.each(['TIMEOUT', 'TOKEN_REVOKED'])('%s: выход сразу, без resume (таймаут бездействия не обходится)', async (code) => {
    const ctx = makeContext({ resume: () => ({}) });
    await auth.actions.handleAccessError(ctx, { code });
    expect(ctx.dispatch).not.toHaveBeenCalledWith('resume');
    expect(ctx.dispatch).toHaveBeenCalledWith('redirectToLogin');
  });

  test('без токена ошибка сессии игнорируется', async () => {
    const ctx = makeContext({ token: '', resume: () => ({}) });
    await auth.actions.handleAccessError(ctx, { code: 'NO_SESSION' });
    expect(ctx.dispatch).not.toHaveBeenCalled();
  });

  test.each([
    ['FORBIDDEN', 'Недостаточно прав'],
    ['FORBIDDEN_DID', 'Нет доступа к этому источнику данных'],
  ])('%s: сообщение пользователю', async (code, message) => {
    const ctx = makeContext({ resume: () => ({}) });
    await auth.actions.handleAccessError(ctx, { code, message });
    expect(ctx.dispatch).toHaveBeenCalledWith('popup/show', expect.objectContaining({ message, type: 'error' }), { root: true });
  });

  test.each(['modes', 'scenarios', 'paramTitles'])('FORBIDDEN на post/%s: ожидающая правка отклоняется сразу (handleError модуля)', async (request) => {
    const ctx = makeContext({ resume: () => ({}) });
    await auth.actions.handleAccessError(ctx, { code: 'FORBIDDEN', message: 'Недостаточно прав', type: 'post', request });
    expect(ctx.dispatch).toHaveBeenCalledWith(`${request}/handleError`, { code: 'FORBIDDEN', message: 'Недостаточно прав' }, { root: true });
    expect(ctx.dispatch).not.toHaveBeenCalledWith('popup/show', expect.anything(), expect.anything());
  });

  test('FORBIDDEN на get/scenarios — просто сообщение (ожидающей правки нет)', async () => {
    const ctx = makeContext({ resume: () => ({}) });
    await auth.actions.handleAccessError(ctx, { code: 'FORBIDDEN', type: 'get', request: 'scenarios' });
    expect(ctx.dispatch).toHaveBeenCalledWith('popup/show', expect.objectContaining({ type: 'error' }), { root: true });
  });
});
