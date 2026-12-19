// tests/unit/modes.test.js
// Режимы работы: хранилище на настоящих файлах (временный DATA_DIR, tests/setup.js), служба
// (рассылка Vue, перепроверка уведомлений и сценариев), условие mode в сценариях.
'use strict';

const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const { createModeStore, describeChange } = require('../../services/modeStore');
const { createModeService } = require('../../services/modeService');
const { validateScenario } = require('../../services/scenarioStore');
const { fileCache } = require('../../services/configStore');

const DATA = process.env.DATA_DIR;
let t = 0;
const store = createModeStore({ now: () => new Date(Date.UTC(2026, 11, 18, 9, 0, t++)).toISOString() });

beforeEach(() => {
  fs.rmSync(DATA, { recursive: true, force: true });
  fileCache.clear();
});

describe('modeStore', () => {
  test('первое чтение — файл с «Все дома»; дальше режимы только из файла', async () => {
    expect((await store.get('igumen')).active).toEqual(['home']);
    const file = JSON.parse(fs.readFileSync(path.join(DATA, 'igumen_modes.json'), 'utf8'));
    expect(file).toMatchObject({ active: ['home'], source: 'default', history: [] });
    await store.change('igumen', { active: [] }, { username: 'ivan' });
    fileCache.clear(); // как после перезапуска сервера
    expect((await store.get('igumen')).active).toEqual([]); // не возвращается к «Все дома»
  });

  test('включение режима выключает его пару; несколько режимов вместе', async () => {
    let r = await store.change('igumen', { mode: 'guard', on: true }, { username: 'ivan' });
    expect(r).toMatchObject({ changed: true, off: ['home'], prev: ['home'] });
    expect(r.state.active).toEqual(['guard']);
    r = await store.change('igumen', { mode: 'eco', on: true }, { username: 'ivan' });
    expect(r.state.active).toEqual(['guard', 'eco']);
    r = await store.change('igumen', { mode: 'normal', on: true });
    expect(r.state.active).toEqual(['guard', 'normal']);
    expect(r.off).toEqual(['eco']);
    r = await store.change('igumen', { mode: 'home', on: true }, { username: 'olga' }, 'cli');
    expect(r.state).toMatchObject({ active: ['home', 'normal'], changedBy: 'olga', source: 'cli' });
    expect(r.state.history[0]).toMatchObject({ by: 'olga', source: 'cli', mode: 'home', on: true, active: ['home', 'normal'] });
    expect(r.state.history).toHaveLength(4);
  });

  test('параллельные изменения не теряются (запись под блокировкой файла)', async () => {
    await store.get('igumen');
    await Promise.all([
      store.change('igumen', { mode: 'eco', on: true }),
      store.change('igumen', { mode: 'guard', on: true }),
    ]);
    expect((await store.get('igumen')).active).toEqual(['guard', 'eco']);
  });

  test('неизвестный источник записывается как app', async () => {
    const r = await store.change('igumen', { mode: 'eco', on: true }, null, 'telegram');
    expect(r.state.source).toBe('app');
  });

  test('выключить всё допустимо; повтор — без изменений', async () => {
    await store.get('igumen');
    let r = await store.change('igumen', { mode: 'home', on: false });
    expect(r.state.active).toEqual([]);
    r = await store.change('igumen', { mode: 'home', on: false });
    expect(r.changed).toBe(false);
  });

  test('набор целиком: противоречие и неизвестный режим — ошибки', async () => {
    await expect(store.change('igumen', { active: ['home', 'guard'] })).rejects.toMatchObject({ code: 'MODE_CONFLICT' });
    await expect(store.change('igumen', { active: ['eco', 'normal'] })).rejects.toMatchObject({ code: 'MODE_CONFLICT' });
    await expect(store.change('igumen', { active: ['party'] })).rejects.toMatchObject({ code: 'BAD_MODE' });
    await expect(store.change('igumen', { mode: 'party', on: true })).rejects.toMatchObject({ code: 'BAD_MODE' });
    await expect(store.change('igumen', { mode: 'eco', on: 'да' })).rejects.toMatchObject({ code: 'BAD_MODE' });
    await expect(store.change('igumen', {})).rejects.toMatchObject({ code: 'BAD_MODE' });
    const r = await store.change('igumen', { active: ['normal', 'guard', 'normal'] });
    expect(r.state.active).toEqual(['guard', 'normal']); // порядок и без повторов
  });

  test('describeChange', () => {
    expect(describeChange({ mode: 'guard', on: true, off: ['home'] }, ['guard'])).toBe('Охрана — включён (Все дома — выключен)');
    expect(describeChange({ active: [] }, [])).toBe('режимы: ни один не выбран');
  });
});

describe('modeService', () => {
  function setup() {
    const ws = (open = true) => ({ readyState: open ? WebSocket.OPEN : WebSocket.CLOSED, send: jest.fn() });
    const vue = { v1: ws(), v2: ws(), v3: ws(), v4: ws(false) };
    const sessions = {
      v1: { dID: 'igumen', level: 1 }, v2: { dID: 'igumen', level: 3 }, v3: { dID: 'other', level: 3 }, v4: { dID: 'igumen', level: 1 },
    };
    const wsManager = {
      getUserConnections: jest.fn(() => Object.entries(vue).map(([clientId, w]) => ({ clientId, connection: { ws: w } }))),
    };
    const onChange = jest.fn();
    const svc = createModeService({ store, wsManager, auth: { getSession: (id) => sessions[id] }, onChange });
    return { svc, vue, onChange };
  }
  const parsed = (w, i = 0) => JSON.parse(w.send.mock.calls[i][0]);
  const flush = () => new Promise((r) => setImmediate(r));

  test('смена режима: всем открытым Vue объекта (любой уровень) и перепроверка условий', async () => {
    const { svc, vue, onChange } = setup();
    const r = await svc.change('igumen', { mode: 'guard', on: true }, { username: 'ivan' }, 'app');
    await flush();
    expect(onChange).toHaveBeenCalledWith('igumen', expect.objectContaining({ active: ['guard'] }));
    expect(r).toMatchObject({ changed: true, delivered: 2, state: { active: ['guard'] } });
    expect(parsed(vue.v1)).toMatchObject({ type: 'response', request: 'modes', name: 'igumen', payload: { active: ['guard'], changedBy: 'ivan' } });
    expect(vue.v2.send).toHaveBeenCalled();
    expect(vue.v3.send).not.toHaveBeenCalled(); // другой объект
    expect(vue.v4.send).not.toHaveBeenCalled(); // соединение закрыто
  });

  test('без изменений — ничего не рассылается, перепроверки нет', async () => {
    const { svc, vue, onChange } = setup();
    await svc.change('igumen', { mode: 'home', on: true });
    expect(vue.v1.send).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(await svc.getActive('igumen')).toEqual(['home']);
  });

  test('клиенту — не больше 10 записей журнала', async () => {
    const { svc } = setup();
    for (let i = 0; i < 7; i++) {
      await svc.change('igumen', { mode: 'eco', on: true });
      await svc.change('igumen', { mode: 'eco', on: false });
    }
    expect((await svc.getState('igumen')).history).toHaveLength(10);
  });
});

describe('сценарии: условие mode', () => {
  const sc = (when) => ({ id: 'g', title: 'Охрана', when, then: [{ notify: 'x' }] });
  test('режим и «НЕ режим» принимаются, неизвестный — ошибка', () => {
    expect(validateScenario(sc({ all: [{ mode: 'guard' }, { not: { mode: 'home' } }] })).when.all[0]).toEqual({ mode: 'guard' });
    expect(() => validateScenario(sc({ mode: 'party' }))).toThrow();
    expect(() => validateScenario(sc({ mode: 'guard', op: 'eq' }))).toThrow(/только для point/);
  });
});
