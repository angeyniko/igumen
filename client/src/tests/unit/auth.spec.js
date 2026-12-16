// src/tests/unit/auth.spec.js
import { createStore } from 'vuex';
import authModule from '@/store/modules/auth';

// Мокаем WebSocket-модуль с namespace
jest.mock('@/store/modules/websocket', () => ({
  namespaced: true,
  actions: {
    connect: jest.fn(),
    send: jest.fn()
  }
}));

// handleAccessError делает динамический import роутера
const mockRouter = { push: jest.fn(), currentRoute: { value: { name: 'Home' } } };
jest.mock('@/router/routes.js', () => ({ __esModule: true, default: mockRouter }));

// clearSession сбрасывает данные других модулей — подставляем заглушки
const resetSessionData = jest.fn();
const configReset = jest.fn();
const dropdownHide = jest.fn();

const createVuexStore = () => {
  return createStore({
    mutations: { RESET_SESSION_DATA: resetSessionData },
    modules: {
      auth: authModule,
      websocket: require('@/store/modules/websocket'), // require, чтобы мок работал
      config: { namespaced: true, mutations: { RESET: configReset } },
      dropdown: { namespaced: true, actions: { hide: dropdownHide } },
    }
  });
};

describe('🛡️ Vuex Auth Module', () => {
  let store;

  beforeEach(() => {
    store = createVuexStore();
    localStorage.clear();
    jest.clearAllMocks();
  });

  test('AUTH_SUCCESS mutation sets state correctly', () => {
    const token = 'test-token';
    const user = { username: 'testuser' };
    const dID = 'test-did';
    const level = 1;

    store.commit('auth/AUTH_SUCCESS', { token, user, dID, level });

    expect(store.state.auth.token).toBe(token);
    expect(store.state.auth.user).toEqual(user);
    expect(store.state.auth.dID).toBe(dID);
    expect(store.state.auth.level).toBe(level);
    expect(store.state.auth.status).toBe('success');
  });

  test('AUTH_ERROR mutation sets error status', () => {
    store.commit('auth/AUTH_ERROR');
    expect(store.state.auth.status).toBe('error');
  });

  test('RESTORE_AUTH mutation restores state from data', () => {
    const restoreData = {
      token: 'restored-token',
      user: { username: 'restoredUser' },
      dID: 'restored-did',
      level: 9
    };

    store.commit('auth/RESTORE_AUTH', restoreData);

    expect(store.state.auth.token).toBe(restoreData.token);
    expect(store.state.auth.user).toEqual(restoreData.user);
    expect(store.state.auth.dID).toBe(restoreData.dID);
    expect(store.state.auth.level).toBe(restoreData.level);
    expect(store.state.auth.status).toBe('success');
  });

  test('login action successful', async () => {
    const mockResponse = {
      request: 'loginSuccess',
      name: 'testuser',
      payload: {
        token: 'test-token',
        username: 'testuser',
        userlevel: 1,
        dID: 'test-did',
        mustChangePassword: false,
      }
    };

    const websocket = require('@/store/modules/websocket');
    websocket.actions.send.mockResolvedValue(mockResponse);

    const localStore = createVuexStore();
    const result = await localStore.dispatch('auth/login', { username: 'testuser', password: 'testpass' });

    // Пароль не возвращается и не сохраняется
    expect(result).toEqual({ username: 'testuser', userlevel: 1, dID: 'test-did' });

    expect(websocket.actions.send).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      type: 'auth', request: 'login', payload: { username: 'testuser', password: 'testpass' },
    }));

    expect(localStore.state.auth.status).toBe('success');
    expect(localStore.state.auth.token).toBe('test-token');
    expect(localStore.state.auth.user.username).toBe('testuser');
    expect(localStore.state.auth.dID).toBe('test-did');
    expect(localStore.state.auth.level).toBe(1);

    const saved = JSON.parse(localStorage.getItem('authSession'));
    expect(saved).toEqual({
      token: 'test-token',
      user: { username: 'testuser', userlevel: 1, dID: 'test-did' },
      dID: 'test-did',
      level: 1,
      mustChangePassword: false,
    });
    expect(JSON.stringify(saved)).not.toContain('testpass');
  });

  test('login action rejects on error response', async () => {
    const websocket = require('@/store/modules/websocket');
    websocket.actions.send.mockResolvedValue({ request: 'loginError', payload: { message: 'Неверный логин или пароль' } });

    const localStore = createVuexStore();
    await expect(localStore.dispatch('auth/login', { username: 'u', password: 'p' }))
      .rejects.toThrow('Неверный логин или пароль');
    expect(localStore.state.auth.status).toBe('error');
    expect(localStorage.getItem('authSession')).toBeNull();
  });

  test('logout action clears state and storage', async () => {
    const websocket = require('@/store/modules/websocket');
    websocket.actions.send.mockResolvedValue({ request: 'logoutSuccess' });
    localStorage.setItem('authSession', '{"token":"test-token"}');
    localStorage.setItem('roomKey', 'room1');

    store.commit('auth/AUTH_SUCCESS', {
      token: 'test-token',
      user: { username: 'testuser' },
      dID: 'test-did',
      level: 1
    });

    await store.dispatch('auth/logout');

    expect(websocket.actions.send).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ request: 'logout' }));
    expect(store.state.auth.token).toBe('');
    expect(store.state.auth.user).toEqual({});
    expect(store.state.auth.dID).toBeNull();
    expect(store.state.auth.level).toBe(0); // 👈 теперь сбрасывается
    expect(store.state.auth.status).toBe('');
    expect(localStorage.getItem('authSession')).toBeNull();
    expect(localStorage.getItem('roomKey')).toBeNull();
    expect(resetSessionData).toHaveBeenCalled();
    expect(configReset).toHaveBeenCalled();
  });

  describe('handleAccessError: MUST_CHANGE_PASSWORD', () => {
    test('переводит на страницу смены пароля, не завершая сессию', async () => {
      store.commit('auth/AUTH_SUCCESS', { token: 't', user: { username: 'u' }, dID: 'd', level: 1 });
      mockRouter.currentRoute.value.name = 'Home';
      await store.dispatch('auth/handleAccessError', { code: 'MUST_CHANGE_PASSWORD' });
      expect(mockRouter.push).toHaveBeenCalledWith('/change-password');
      expect(store.state.auth.token).toBe('t');
    });

    test('не переходит повторно, если уже на странице смены пароля', async () => {
      mockRouter.currentRoute.value.name = 'ChangePassword';
      await store.dispatch('auth/handleAccessError', { code: 'MUST_CHANGE_PASSWORD' });
      expect(mockRouter.push).not.toHaveBeenCalled();
    });
  });
});
