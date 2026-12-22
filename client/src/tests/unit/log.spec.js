// Журнал ошибок приложения: очередь до подтверждения сессии, отправка post/clientLog через websocket/send,
// защита от повторов, ошибки отправки не выбрасываются.
jest.mock('@/store/modules/logger', () => ({ info: jest.fn(), dev: jest.fn(), warn: jest.fn(), error: jest.fn() }));

import { reactive } from 'vue';
import { createStore } from 'vuex';
import logger from '@/store/modules/logger';
import logModule from '@/store/modules/log';

let seq = 0;
const uniq = (text) => `${text} #${(seq += 1)}`;

function setup({
  connected = true, authenticated = true, mustChange = false, connectedAt = 1000, confirmedAt = 2000, sendFails = false,
} = {}) {
  const send = jest.fn(async () => { if (sendFails) throw new Error('нет связи'); return null; });
  const env = reactive({ connected, authenticated, mustChange, connectedAt, confirmedAt });
  const store = createStore({
    getters: { dID: () => 'igumen' },
    modules: {
      log: logModule,
      websocket: {
        namespaced: true,
        getters: { isConnected: () => env.connected, connectedAt: () => env.connectedAt },
        actions: { send: (_ctx, msg) => send(msg) },
      },
      auth: {
        namespaced: true,
        getters: {
          isAuthenticated: () => env.authenticated,
          mustChangePassword: () => env.mustChange,
          confirmedAt: () => env.confirmedAt,
        },
      },
    },
  });
  return { store, send, env };
}

describe('store/modules/log', () => {
  test('сессия подтверждена на текущем соединении — ошибка уходит post/clientLog', async () => {
    const { store, send } = setup();
    const message = uniq('boom');
    await store.dispatch('log/addError', { error: new TypeError(message), source: 'vue' });
    expect(send).toHaveBeenCalledWith({
      type: 'post', request: 'clientLog', name: 'igumen',
      payload: expect.objectContaining({ level: 'error', source: 'vue', message: `TypeError: ${message}` }),
    });
    expect(store.state.log.queue).toEqual([]);
  });

  test.each([
    ['нет связи', { connected: false }],
    ['не вошёл', { authenticated: false }],
    ['временный пароль', { mustChange: true }],
    ['сессия подтверждена на прошлом соединении', { connectedAt: 3000, confirmedAt: 2000 }],
    ['сессия не подтверждена', { confirmedAt: null }],
  ])('%s — ошибка ждёт в очереди, затем уходит по flush', async (_name, opts) => {
    const { store, send, env } = setup(opts);
    await store.dispatch('log/addError', { error: uniq('wait'), source: 'promise' });
    expect(send).not.toHaveBeenCalled();
    expect(store.state.log.queue).toHaveLength(1);

    Object.assign(env, { connected: true, authenticated: true, mustChange: false, connectedAt: 1000, confirmedAt: 2000 });
    await store.dispatch('log/flush');
    expect(send).toHaveBeenCalledTimes(1);
    expect(store.state.log.queue).toEqual([]);
  });

  test('одинаковое сообщение подряд не повторяется', async () => {
    const { store, send } = setup();
    const message = uniq('same');
    await store.dispatch('log/addError', { error: message });
    await store.dispatch('log/addError', { error: message });
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('очередь ограничена 20 записями', async () => {
    const { store } = setup({ connected: false });
    for (let i = 0; i < 25; i += 1) await store.dispatch('log/addError', { error: uniq('q') });
    expect(store.state.log.queue).toHaveLength(20);
  });

  test('ошибка отправки не выбрасывается, пишется в logger.warn', async () => {
    const { store } = setup({ sendFails: true });
    await expect(store.dispatch('log/addError', { error: uniq('lost') })).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalled();
  });
});
