// src/tests/unit/MainBodyClimate.spec.js
// MainBody и кондиционер: плашки точек кондиционера открывают его панель, режим и скорость
// показываются подписью варианта, а значение для уведомлений остаётся кодом.

jest.mock('@/store/modules/logger', () => ({
  info: jest.fn(), dev: jest.fn(), warn: jest.fn(), error: jest.fn(),
  isInfoEnabled: () => false, isDevEnabled: () => false, isErrorEnabled: () => false,
}));

import MainBody from '@/components/MainBody.vue';
import { climateIndex } from '@/utils/climate';
import { climateConfig, MODE } from './climateFixtures';
import { getTab } from '@/utils/mainTabs';

function ctxFor(config) {
  const ctx = {
    climate: climateIndex(config),
    getSensorTitle: (k) => k,
    getUnit: () => '',
    $store: { dispatch: jest.fn() },
    selectedItem: null,
    clearSelection: jest.fn(),
  };
  for (const m of ['_buildItem', '_resolveSetpoint', 'getSensorValue', 'getTimeDiff', 'itemId',
    '_roomItem', '_collectItems', '_climateItems']) {
    ctx[m] = MainBody.methods[m].bind(ctx);
  }
  return ctx;
}

const collect = (config, section) => {
  const ctx = ctxFor(config);
  const items = MainBody.methods._collectItems.call(ctx, 'room01', config.room01, section, false, Date.now());
  return Object.fromEntries(items.map((i) => [i.paramKey, i]));
};

describe('MainBody: плашки кондиционера', () => {
  test('режим и скорость — подписью; value — код; варианты и установка в плашке', () => {
    const items = collect(climateConfig({ dMode07: 1 }), 'system');
    expect(items.dMode07).toMatchObject({ value: 1, valueText: 'Обогрев', climateId: 'K1', options: MODE });
    expect(items.dFanSp08.valueText).toBe('Средняя');
    expect(items.dStatus06).toMatchObject({ value: 'ON', valueText: null, climateId: 'K1' });
  });

  test('уставка и температура кондиционера в «Панели управления» тоже его плашки', () => {
    const items = collect(climateConfig(), 'sensors');
    expect(items.dCurSetpoint02.climateId).toBe('K1');
    expect(items.dTemp01.climateId).toBe('K1');
  });

  test('без config.climate — обычные плашки', () => {
    const cfg = climateConfig();
    delete cfg.climate;
    const items = collect(cfg, 'system');
    expect(items.dMode07).toMatchObject({ value: 4, valueText: null, climateId: null, climateRole: null, options: null });
  });

  test('датчик кондиционера с уставкой комнаты (dTemp01 → sTemp01) открывает экран уставки, не панель', () => {
    const cfg = climateConfig();
    cfg.room01.setpoints = { sTemp01: { value: 22, type: 'num' } };
    const ctx = ctxFor(cfg);
    const item = MainBody.methods._collectItems.call(ctx, 'room01', cfg.room01, 'sensors', true, Date.now())
      .find((i) => i.paramKey === 'dTemp01');
    expect(item).toMatchObject({ climateId: 'K1', setpointKey: 'sTemp01' });
    ctx.doubleClickTimer = null;
    ctx.DclickSelectItem = jest.fn();
    MainBody.methods.selectItem.call(ctx, item);
    expect(ctx.$store.dispatch).not.toHaveBeenCalledWith('climate/open', expect.anything());
    clearTimeout(ctx.doubleClickTimer);
  });

  test('нажатие на плашку кондиционера сразу открывает его панель', () => {
    const ctx = ctxFor(climateConfig());
    MainBody.methods.selectItem.call(ctx, { climateId: 'K1', climateRole: 'mode', paramKey: 'dMode07' });
    expect(ctx.$store.dispatch).toHaveBeenCalledWith('climate/open', { id: 'K1', role: 'mode' });
    expect(ctx.clearSelection).toHaveBeenCalled();
  });

  test('«Панель управления»: после датчиков — питание, режим и скорость кондиционера из system', () => {
    const cfg = climateConfig({ dMode07: 1 });
    const ctx = ctxFor(cfg);
    const groups = MainBody.methods._getRoomData.call(ctx, cfg, getTab('control'), Date.now());
    const keys = groups.find((g) => g.roomKey === 'room01').items.map((i) => i.paramKey);
    const sensors = Object.keys(cfg.room01.sensors);
    expect(keys.slice(0, sensors.length)).toEqual(sensors);
    expect(keys.slice(sensors.length)).toEqual(['dStatus06', 'dMode07', 'dFanSp08']);
    const mode = groups[0].items.find((i) => i.paramKey === 'dMode07');
    expect(mode).toMatchObject({ section: 'system', valueText: 'Обогрев', climateId: 'K1', setpointKey: null });
  });

  test('«Состояние устройств» не меняется: точки кондиционера по одному разу', () => {
    const cfg = climateConfig();
    const ctx = ctxFor(cfg);
    const groups = MainBody.methods._getRoomData.call(ctx, cfg, getTab('devices'), Date.now());
    const keys = groups.find((g) => g.roomKey === 'room01').items.map((i) => i.paramKey);
    expect(keys).toEqual(Object.keys(cfg.room01.system));
  });

  test('без config.climate на «Панели управления» — только датчики', () => {
    const cfg = climateConfig();
    delete cfg.climate;
    const ctx = ctxFor(cfg);
    const groups = MainBody.methods._getRoomData.call(ctx, cfg, getTab('control'), Date.now());
    expect(groups.find((g) => g.roomKey === 'room01').items.map((i) => i.paramKey))
      .toEqual(Object.keys(cfg.room01.sensors));
  });
});
