// src/tests/unit/climate.spec.js
// Кондиционер: utils/climate.js (описание и значения из config.climate) и store/modules/climate.js
// (команды, ожидание подтверждения ПЛК, ошибки записи).

jest.mock('@/store/modules/logger', () => ({
  info: jest.fn(), dev: jest.fn(), warn: jest.fn(), error: jest.fn(),
  isInfoEnabled: () => true, isDevEnabled: () => false, isErrorEnabled: () => false,
}));

import { createStore } from 'vuex';
import climate, { CONFIRM_TIMEOUT_MS } from '@/store/modules/climate';
import logger from '@/store/modules/logger';
import {
  climateUnits, findUnit, climateIndex, climatePoints, pointValue, isOn, optionLabel, sameValue, canWrite,
} from '@/utils/climate';
import { climateConfig, POINTS, MODE } from './climateFixtures';

describe('utils/climate', () => {
  test('climateUnits: установки из config.climate; неполные точки и мусор отбрасываются', () => {
    const cfg = climateConfig();
    expect(climateUnits(cfg)).toEqual([{ id: 'K1', title: 'Кондиционер K1', room: 'room01', points: POINTS }]);
    expect(climateUnits({})).toEqual([]);
    expect(climateUnits({ climate: [] })).toEqual([]);
    const broken = { climate: { X: { points: { mode: { room: 'common', section: 'system', item: 'a' } } }, Y: null } };
    expect(climateUnits(broken)).toEqual([]);
    expect(findUnit(cfg, 'K1').title).toBe('Кондиционер K1');
    expect(findUnit(cfg, 'K9')).toBeNull();
  });

  test('climateIndex / climatePoints: поиск установки и роли по точке', () => {
    const cfg = climateConfig();
    expect(climateIndex(cfg)['room01|system|dMode07']).toEqual({ unitId: 'K1', role: 'mode', point: POINTS.mode });
    expect(climateIndex(cfg)['room01|sensors|dMode07']).toBeUndefined();
    expect(climatePoints(cfg)['room01|dCurSetpoint02']).toEqual({ role: 'setpoint', point: POINTS.setpoint });
  });

  test('pointValue, isOn, optionLabel, sameValue', () => {
    const cfg = climateConfig({ dMode07: 1 });
    expect(pointValue(cfg, POINTS.mode)).toBe(1);
    expect(pointValue(cfg, { room: 'room09', section: 'system', item: 'x' })).toBeUndefined();
    expect([1, true, 'ON', '1'].map(isOn)).toEqual([true, true, true, true]);
    expect([0, false, 'OFF', null, undefined, '', 'abc'].map(isOn)).toEqual([false, false, false, false, false, false, false]);
    expect(optionLabel(POINTS.mode, 4)).toBe('Охлаждение');
    expect(optionLabel(POINTS.mode, '1')).toBe('Обогрев');
    expect(optionLabel(POINTS.mode, 9)).toBe('9');
    expect(optionLabel(POINTS.mode, null)).toBe('—');
    expect(sameValue('power', 1, true)).toBe(true);
    expect(sameValue('power', 0, true)).toBe(false);
    expect(sameValue('mode', '4', 4)).toBe(true);
    expect(sameValue('mode', undefined, 4)).toBe(false);
  });

  test('canWrite: точка записи и уровень пользователя', () => {
    expect(canWrite(POINTS.mode, 3)).toBe(true);
    expect(canWrite(POINTS.mode, 2)).toBe(false);
    expect(canWrite(POINTS.setpoint, 1)).toBe(true);
    expect(canWrite(POINTS.temp, 3)).toBe(false);
    expect(canWrite({ ...POINTS.setpoint, level: undefined }, 1)).toBe(true);
  });

  test('варианты режима: коды ПЛК (0 авто, 1 обогрев, 2 осушение, 3 вентиляция, 4 охлаждение)', () => {
    expect(MODE.map((o) => `${o.value}:${optionLabel(POINTS.mode, o.value)}`))
      .toEqual(['0:Авто', '1:Обогрев', '2:Осушение', '3:Вентиляция', '4:Охлаждение']);
  });
});

describe('store/modules/climate', () => {
  function setup({ config = climateConfig(), sendImpl } = {}) {
    const send = jest.fn(sendImpl || (async () => null));
    const popup = jest.fn();
    const state = { cfg: config };
    const store = createStore({
      modules: {
        climate,
        websocket: { namespaced: true, actions: { send: (_, m) => send(m) } },
        popup: { namespaced: true, actions: { show: (_, p) => popup(p) } },
        config: { namespaced: true, getters: { getConfig: () => () => state.cfg } },
      },
      getters: { dID: () => 'igumen' },
    });
    const setValue = (item, value) => {
      const cfg = JSON.parse(JSON.stringify(state.cfg));
      for (const section of ['sensors', 'system']) if (cfg.room01[section][item]) cfg.room01[section][item].value = value;
      state.cfg = cfg;
    };
    return { store, send, popup, setValue };
  }

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('open / close', () => {
    const { store } = setup();
    store.dispatch('climate/open', 'K1');
    expect(store.getters['climate/openId']).toBe('K1');
    store.dispatch('climate/close');
    expect(store.getters['climate/openId']).toBeNull();
  });

  test('open с ролью плашки: focusRole; close и open без роли — сброс', () => {
    const { store } = setup();
    store.dispatch('climate/open', { id: 'K1', role: 'fan' });
    expect(store.getters['climate/openId']).toBe('K1');
    expect(store.getters['climate/focusRole']).toBe('fan');
    store.dispatch('climate/open', 'K1');
    expect(store.getters['climate/focusRole']).toBeNull();
    store.dispatch('climate/open', { id: 'K1', role: 'mode' });
    store.dispatch('climate/close');
    expect(store.getters['climate/focusRole']).toBeNull();
  });

  test('send: post в раздел точки с item_name / item_value; ожидание до подтверждения', async () => {
    const { store, send, popup, setValue } = setup();
    await store.dispatch('climate/send', { role: 'mode', point: POINTS.mode, value: 1 });
    expect(send).toHaveBeenCalledWith({
      type: 'post', request: 'system', name: 'igumen', payload: { room: 'room01', item_name: 'dMode07', item_value: 1 },
    });
    expect(store.getters['climate/pendingOf'](POINTS.mode)).toMatchObject({ role: 'mode', value: 1 });

    setValue('dMode07', 1); // ПЛК вернул значение
    await store.dispatch('climate/confirm');
    expect(store.getters['climate/pendingOf'](POINTS.mode)).toBeNull();
    jest.advanceTimersByTime(CONFIRM_TIMEOUT_MS);
    expect(popup).not.toHaveBeenCalled();
  });

  test('ПЛК не вернул значение за CONFIRM_TIMEOUT_MS — ожидание снято, предупреждение', async () => {
    const { store, popup } = setup();
    await store.dispatch('climate/send', { role: 'power', point: POINTS.power, value: false });
    await store.dispatch('climate/confirm'); // в конфигурации по-прежнему 1
    expect(store.getters['climate/pendingOf'](POINTS.power)).not.toBeNull();
    jest.advanceTimersByTime(CONFIRM_TIMEOUT_MS);
    expect(store.getters['climate/pendingOf'](POINTS.power)).toBeNull();
    expect(popup).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning', message: expect.stringContaining('Статус') }));
  });

  test('ошибка записи (modbusWriteError) снимает ожидание; таймер не сообщает повторно', async () => {
    const { store, popup } = setup();
    await store.dispatch('climate/send', { role: 'fan', point: POINTS.fan, value: 3 });
    await store.dispatch('climate/handleWriteError', { room: 'room01', item_name: 'dFanSp08', code: 'FORBIDDEN' });
    expect(store.getters['climate/pendingOf'](POINTS.fan)).toBeNull();
    jest.advanceTimersByTime(CONFIRM_TIMEOUT_MS);
    expect(popup).not.toHaveBeenCalled();
  });

  test('нет связи с сервером — ожидание снято, сообщение об ошибке', async () => {
    const { store, popup } = setup({ sendImpl: async () => { throw new Error('offline'); } });
    await store.dispatch('climate/send', { role: 'setpoint', point: POINTS.setpoint, value: 22 });
    expect(store.getters['climate/pendingOf'](POINTS.setpoint)).toBeNull();
    expect(popup).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  });

  test('RESET (выход) — панель закрыта, ожиданий и таймеров нет', async () => {
    const { store, popup } = setup();
    store.dispatch('climate/open', 'K1');
    await store.dispatch('climate/send', { role: 'mode', point: POINTS.mode, value: 0 });
    store.commit('climate/RESET');
    expect(store.getters['climate/openId']).toBeNull();
    expect(store.getters['climate/pendingOf'](POINTS.mode)).toBeNull();
    jest.advanceTimersByTime(CONFIRM_TIMEOUT_MS);
    expect(popup).not.toHaveBeenCalled();
  });
});

describe('store/climate: диагностика в консоль', () => {
  const store = () => createStore({
    modules: {
      climate,
      config: { namespaced: true, getters: { getConfig: () => () => climateConfig() } },
    },
  });

  beforeEach(() => logger.info.mockClear());

  test('trace: точка кондиционера — с ролью; раздел system — без роли; прочие датчики — нет', async () => {
    const s = store();
    await s.dispatch('climate/trace', { dID: 'igumen', section: 'system', room: 'room01', item: 'dMode07', value: 1 });
    await s.dispatch('climate/trace', { dID: 'igumen', section: 'system', room: 'common', item: 'dStatus20', value: 3 });
    await s.dispatch('climate/trace', { dID: 'igumen', section: 'sensors', room: 'room02', item: 'dTemp02', value: 20 });
    expect(logger.info.mock.calls.map((c) => c[0])).toEqual([
      '[climate] ← room01/system/dMode07 mode = 1',
      '[climate] ← common/system/dStatus20 = 3',
    ]);
  });
});

describe('сводка установки и маска не принятых команд', () => {
  const { unitSummary, syncErrList, sameValue } = require('@/utils/climate');
  const unit = {
    points: {
      link: { room: 'r', section: 'system', item: 'link' },
      power: { room: 'r', section: 'system', item: 'power' },
      errStatus: { room: 'r', section: 'system', item: 'err' },
      errCode: { room: 'r', section: 'system', item: 'code' },
      syncErr: { room: 'r', section: 'system', item: 'sync' },
    },
  };
  const cfg = (v) => ({ r: { system: Object.fromEntries(Object.entries(v).map(([k, value]) => [k, { value }])) } });

  test('по важности: связь → ошибка → не принял команду → вкл/выкл', () => {
    expect(unitSummary(cfg({ link: 0, err: 1, power: 1 }), unit)).toEqual({ text: 'Нет связи', tone: 'alarm', state: 'alarm' });
    expect(unitSummary(cfg({ link: 1, err: 1, code: 7, power: 1 }), unit)).toEqual({ text: 'Ошибка 7', tone: 'alarm', state: 'alarm' });
    expect(unitSummary(cfg({ link: 1, err: 0, sync: 2, power: 1 }), unit)).toEqual({ text: 'Не принял команду', tone: 'warning', state: 'warn' });
    expect(unitSummary(cfg({ link: 1, power: 1 }), unit)).toEqual({ text: 'Включён', tone: '', state: 'ok' });
    expect(unitSummary(cfg({ link: 1, power: 0 }), unit)).toEqual({ text: 'Выключен', tone: '', state: 'standby' });
    expect(unitSummary(cfg({}), unit)).toEqual({ text: '—', tone: '', state: '' });
  });

  test('syncErrList раскладывает маску по параметрам', () => {
    expect(syncErrList(0)).toEqual([]);
    expect(syncErrList(10)).toEqual(['режим', 'уставка']);
    expect(syncErrList('15')).toEqual(['статус', 'режим', 'скорость', 'уставка']);
  });

  test("sameValue('control'): вкл/выкл в любом виде", () => {
    expect(sameValue('control', true, 1)).toBe(true);
    expect(sameValue('control', 'OFF', 0)).toBe(true);
    expect(sameValue('control', 2, 2)).toBe(true);
    expect(sameValue('control', 1, 0)).toBe(false);
  });
});
