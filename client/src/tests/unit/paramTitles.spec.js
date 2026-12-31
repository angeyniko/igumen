// src/tests/unit/paramTitles.spec.js
// Свои названия параметров: наложение на конфигурацию (room._meta) и его снятие; модуль store
// (ответ сервера → config/SET_PARAM_TITLES, сохранение с ожиданием ответа).
jest.mock('@/store/modules/logger', () => ({
  info: jest.fn(), dev: jest.fn(), warn: jest.fn(), error: jest.fn(),
  isInfoEnabled: () => false, isDevEnabled: () => false, isErrorEnabled: () => false,
}));

import { createStore } from 'vuex';
import { overlayTitles, valueIcon } from '@/utils/paramTitles';
import paramTitles from '@/store/modules/paramTitles';
import config from '@/store/modules/config';
import { pointOptions } from '@/utils/scenarioModel';

const cfg = () => ({
  room01: { title: 'Зал', sensors: { dTemp01: { value: 22 }, dTemp02: { value: -3 } }, _meta: { 'sensors|dTemp01': { title: 'Из Node-RED', icon: 'x' } } },
  room02: { title: 'Кухня', sensors: { dHum01: { value: 40 } } },
});

describe('overlayTitles', () => {
  test('накладывает и снимает; исходное название из _meta возвращается', () => {
    const c = cfg();
    overlayTitles(c, { 'room01|sensors|dTemp02': 'На улице', 'room01|sensors|dTemp01': 'Внутри', 'room09|sensors|x': 'нет' });
    expect(c.room01._meta['sensors|dTemp02'].title).toBe('На улице');
    expect(c.room01._meta['sensors|dTemp01']).toMatchObject({ title: 'Внутри', icon: 'x' });
    expect(c.room09).toBeUndefined();
    overlayTitles(c, { 'room02|sensors|dHum01': 'Влажность у плиты' });
    expect(c.room01._meta).toEqual({ 'sensors|dTemp01': { title: 'Из Node-RED', icon: 'x' } });
    expect(c.room02._meta['sensors|dHum01'].title).toBe('Влажность у плиты');
  });

  test('сценарии видят своё название', () => {
    const c = overlayTitles(cfg(), { 'room01|sensors|dTemp02': 'На улице' });
    expect(pointOptions(c, { titleOf: () => 'Температура' }).find((p) => p.item === 'dTemp02').title).toBe('На улице');
  });
});

describe('store paramTitles', () => {
  function setup() {
    const send = jest.fn().mockResolvedValue(null);
    const store = createStore({
      modules: { paramTitles, config, websocket: { namespaced: true, actions: { send: (_, m) => send(m) } }, popup: { namespaced: true, actions: { show: jest.fn() } } },
      getters: { dID: () => 'igumen' },
    });
    return { store, send };
  }

  test('ответ сервера — в названия и на конфигурацию, в том числе пришедшую позже', async () => {
    const { store } = setup();
    store.commit('config/SET_CONFIG', { name: 'igumen', config: cfg() });
    await store.dispatch('paramTitles/handleResponse', { request: 'paramTitles', name: 'igumen', payload: { items: { 'room01|sensors|dTemp02': 'На улице' } } });
    expect(store.getters['paramTitles/titleOf']('room01', 'sensors', 'dTemp02')).toBe('На улице');
    expect(store.getters['config/getConfig']('igumen').room01._meta['sensors|dTemp02'].title).toBe('На улице');
    store.commit('config/SET_CONFIG', { name: 'igumen', config: cfg() }); // новая конфигурация с сервера
    expect(store.getters['config/getConfig']('igumen').room01._meta['sensors|dTemp02'].title).toBe('На улице');
  });

  test('save: запрос и ожидание ответа; ошибка — отклонение с кодом', async () => {
    const { store, send } = setup();
    const p = store.dispatch('paramTitles/save', { room: 'room01', section: 'sensors', item: 'dTemp02', title: 'На улице' });
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(send).toHaveBeenCalledWith({ type: 'post', request: 'paramTitles', name: 'igumen', payload: { room: 'room01', section: 'sensors', item: 'dTemp02', title: 'На улице' } });
    await store.dispatch('paramTitles/handleResponse', { request: 'paramTitlesSuccess', payload: { key: 'k' } });
    await expect(p).resolves.toEqual({ key: 'k' });
    const p2 = store.dispatch('paramTitles/save', { room: 'room01', section: 'sensors', item: 'dTemp02', title: 'x' });
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    await store.dispatch('paramTitles/handleError', { message: 'Нет прав', code: 'FORBIDDEN' });
    await expect(p2).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('подписи по умолчанию (server/paramLabels.json)', () => {
  const { overlayTitles, valueLabel, valueOptions } = require('@/utils/paramTitles');

  test('labels задают название и подписи значений; своё название пользователя важнее', () => {
    const config = { common: { system: { dStatus02: { value: 1 } } } };
    overlayTitles(config, {}, { 'common|system|dStatus02': { title: 'Сезон пользователя', values: { 0: 'Лето', 1: 'Зима' } } });
    expect(config.common._meta['system|dStatus02']).toMatchObject({ title: 'Сезон пользователя', values: { 0: 'Лето', 1: 'Зима' } });
    overlayTitles(config, { 'common|system|dStatus02': 'Сезон' }, { 'common|system|dStatus02': { title: 'Сезон пользователя' } });
    expect(config.common._meta['system|dStatus02']).toMatchObject({ title: 'Сезон', customTitle: true });
  });

  test('valueLabel: вкл/выкл — ключи 1/0; нет подписи — null', () => {
    const values = { 0: 'Лето', 1: 'Зима' };
    expect(valueLabel(values, 'ON')).toBe('Зима');
    expect(valueLabel(values, false)).toBe('Лето');
    expect(valueLabel(values, '1')).toBe('Зима');
    expect(valueLabel(values, 5)).toBeNull();
    expect(valueLabel(undefined, 1)).toBeNull();
  });

  test('valueOptions: по возрастанию кода; нет подписей — null', () => {
    expect(valueOptions({ 3: 'Приложение', 1: 'Пульт' })).toEqual([{ value: 1, label: 'Пульт' }, { value: 3, label: 'Приложение' }]);
    expect(valueOptions({})).toBeNull();
    expect(valueOptions(null)).toBeNull();
  });
});

describe('иконки по значению (paramLabels icons)', () => {
  test('valueIcon: вкл/выкл и числа; нет записи — null', () => {
    const icons = { 0: { state: 'standby' }, 1: { state: 'ok' }, 3: { icon: 'fan-speed' } };
    expect(valueIcon(icons, 'ON')).toEqual({ state: 'ok' });
    expect(valueIcon(icons, false)).toEqual({ state: 'standby' });
    expect(valueIcon(icons, 3)).toEqual({ icon: 'fan-speed' });
    expect(valueIcon(icons, 2)).toBeNull();
    expect(valueIcon(null, 1)).toBeNull();
    expect(valueIcon(icons, null)).toBeNull();
  });

  test('overlayTitles кладёт icons в _meta и снимает их при следующем наложении', () => {
    const cfg = { common: { system: { dStatus16: { value: 1 } } } };
    overlayTitles(cfg, {}, { 'common|system|dStatus16': { title: 'Действующий сезон', icons: { 1: { icon: 'snowflake' } } } });
    expect(cfg.common._meta['system|dStatus16'].icons).toEqual({ 1: { icon: 'snowflake' } });
    overlayTitles(cfg, {}, {});
    expect(cfg.common._meta?.['system|dStatus16']).toBeUndefined();
  });
});
