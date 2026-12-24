// tests/unit/scenarioService.test.js
// Служба сценариев: правка, рассылка Vue (уровень ≥ 2), уведомление движка сценариев.
'use strict';

const WebSocket = require('ws');
const { createScenarioService } = require('../../services/scenarioService');

const DATA = { settings: { tzOffsetMin: 180 }, scenarios: { a: { id: 'a' } } };

function setup({ readConfig } = {}) {
  const ws = (open = true) => ({ readyState: open ? WebSocket.OPEN : WebSocket.CLOSED, send: jest.fn() });
  const vue = { v1: ws(), v2: ws(), v3: ws(), v4: ws(false) };
  const sessions = {
    v1: { dID: 'd1', level: 2 }, v2: { dID: 'd1', level: 1 }, v3: { dID: 'other', level: 3 }, v4: { dID: 'd1', level: 3 },
  };
  const wsManager = {
    getUserConnections: jest.fn(() => Object.entries(vue).map(([clientId, w]) => ({ clientId, connection: { ws: w } }))),
  };
  const auth = { getSession: (id) => sessions[id] };
  const store = {
    read: jest.fn(async () => DATA),
    save: jest.fn(async (dID, raw) => ({ id: raw.id, created: true, data: DATA })),
    remove: jest.fn(async (dID, id) => ({ id, data: DATA })),
    setEnabled: jest.fn(async (dID, id) => ({ id, data: DATA })),
    saveSettings: jest.fn(async () => ({ id: null, data: DATA })),
  };
  const onChange = jest.fn();
  return { svc: createScenarioService({ store, wsManager, auth, onChange, readConfig }), vue, store, onChange };
}

const parsed = (w) => JSON.parse(w.send.mock.calls[0][0]);

test('правка: набор — Vue своего dID с уровнем ≥ 2; движок разбирает сценарии заново', async () => {
  const { svc, vue, store, onChange } = setup();
  const r = await svc.applyChange('d1', 'create', { id: 'a' }, { username: 'u' });
  expect(store.save).toHaveBeenCalledWith('d1', { id: 'a' }, { username: 'u' }, { mustBeNew: true });
  expect(r).toMatchObject({ id: 'a' });
  expect(onChange).toHaveBeenCalledWith('d1');
  expect(parsed(vue.v1)).toEqual({ type: 'response', request: 'scenarios', name: 'd1', payload: DATA });
  expect(vue.v2.send).not.toHaveBeenCalled(); // уровень 1
  expect(vue.v3.send).not.toHaveBeenCalled(); // чужой dID
  expect(vue.v4.send).not.toHaveBeenCalled(); // закрыто
});

test('действия передаются хранилищу; неизвестное — BAD_ACTION', async () => {
  const { svc, store } = setup();
  await svc.applyChange('d1', 'edit', { id: 'a' });
  expect(store.save).toHaveBeenLastCalledWith('d1', { id: 'a' }, null, { mustExist: true });
  await svc.applyChange('d1', 'delete', { id: 'a' });
  expect(store.remove).toHaveBeenCalledWith('d1', 'a');
  await svc.applyChange('d1', 'enable', { id: 'a', enabled: false });
  expect(store.setEnabled).toHaveBeenCalledWith('d1', 'a', false, null);
  await svc.applyChange('d1', 'settings', { tzOffsetMin: 120 });
  expect(store.saveSettings).toHaveBeenCalledWith('d1', { tzOffsetMin: 120 });
  await expect(svc.applyChange('d1', 'drop', {})).rejects.toMatchObject({ code: 'BAD_ACTION' });
});

test('ошибка хранилища не рассылается', async () => {
  const { svc, vue, store, onChange } = setup();
  store.save.mockRejectedValue(Object.assign(new Error('bad'), { code: 'BAD_SCENARIO' }));
  await expect(svc.applyChange('d1', 'create', {})).rejects.toMatchObject({ code: 'BAD_SCENARIO' });
  expect(vue.v1.send).not.toHaveBeenCalled();
  expect(onChange).not.toHaveBeenCalled();
});

describe('уровень записи точек (кондиционер, docs/climate.md)', () => {
  const CLIMATE = {
    climate: {
      K1: {
        room: 'room01',
        points: {
          power: { room: 'room01', section: 'system', item: 'dStatus06', writable: true, level: 3 },
          setpoint: { room: 'room01', section: 'sensors', item: 'dCurSetpoint02', writable: true, level: 1 },
        },
      },
    },
  };
  const sc = (item) => ({ id: 'a', then: [{ set: { room: 'room01', item }, value: 1 }], else: [] });

  test('действие в точку уровня 3 от автора уровня 2 — FORBIDDEN_POINT, сценарий не сохраняется', async () => {
    const { svc, store } = setup({ readConfig: async () => CLIMATE });
    await expect(svc.applyChange('d1', 'create', sc('dStatus06'), { username: 'u', level: 2 }))
      .rejects.toMatchObject({ code: 'FORBIDDEN_POINT', message: expect.stringContaining('уровня 3') });
    await expect(svc.applyChange('d1', 'edit', { ...sc('x'), else: [{ set: { room: 'room01', item: 'dStatus06' }, value: 0 }] }, { username: 'u', level: 2 }))
      .rejects.toMatchObject({ code: 'FORBIDDEN_POINT' });
    expect(store.save).not.toHaveBeenCalled();
  });

  test('автор уровня 3, точка уровня 1 или включение готового сценария — сохраняется', async () => {
    const { svc, store } = setup({ readConfig: async () => CLIMATE });
    await svc.applyChange('d1', 'create', sc('dStatus06'), { username: 'adm', level: 3 });
    await svc.applyChange('d1', 'create', sc('dCurSetpoint02'), { username: 'u', level: 2 });
    await svc.applyChange('d1', 'enable', { id: 'a', enabled: true }, { username: 'u', level: 2 });
    expect(store.save).toHaveBeenCalledTimes(2);
    expect(store.setEnabled).toHaveBeenCalledTimes(1);
  });
});
