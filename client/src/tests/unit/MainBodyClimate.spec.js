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

function ctxFor(config, { level = 3, pending = {} } = {}) {
  const ctx = {
    config,
    level,
    dID: 'igumen',
    getConfig: () => config,
    pendingOf: (point) => pending[`${point.room}|${point.item}`] || null,
    climate: climateIndex(config),
    controls: config.controls || {},
    getSensorTitle: (k) => k,
    getUnit: () => '',
    $store: { dispatch: jest.fn() },
    selectedItem: null,
    clearSelection: jest.fn(),
  };
  for (const m of ['_buildItem', '_resolveSetpoint', 'getSensorValue', 'getTimeDiff', 'itemId',
    '_roomItem', '_collectItems', '_climateItems', '_hiddenClimate', '_summaryItems', '_toggleCommand', 'isPendingItem']) {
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
    // уставка кондиционера — только в его панели («Состояние K1»), на «Панели управления» её нет
    const sensors = Object.keys(cfg.room01.sensors).filter((k) => !['dCurSetpoint02', 'dTemp01'].includes(k));
    expect(keys.slice(0, sensors.length)).toEqual(sensors);
    expect(keys.slice(sensors.length)).toEqual(['dStatus06', 'dMode07', 'dFanSp08']);
    const mode = groups[0].items.find((i) => i.paramKey === 'dMode07');
    expect(mode).toMatchObject({ section: 'system', valueText: 'Обогрев', climateId: 'K1', setpointKey: null });
  });

  test('«Состояние устройств»: вместо точек кондиционера — одна плашка «Состояние K1» со сводкой', () => {
    const cfg = climateConfig();
    cfg.room01.system.dPump30 = { value: 1, type: 'bool' };
    const ctx = ctxFor(cfg);
    const groups = MainBody.methods._getRoomData.call(ctx, cfg, getTab('devices'), Date.now());
    const items = groups.find((g) => g.roomKey === 'room01').items;
    expect(items.map((i) => i.paramTitle || i.paramKey)).toEqual(['Состояние K1', 'dPump30']);
    expect(items[0]).toMatchObject({
      key: 'summary', valueText: 'Включён', climateId: 'K1', climateRole: null, paramKey: 'dConnect09', alarm: false,
    });
    // id плашки не совпадает с точкой связи
    expect(ctx.itemId(items[0])).not.toBe(ctx.itemId({ ...items[0], key: 'system', setpointKey: null }));
  });

  test('сводка: нет связи — тревога; нажатие открывает всю панель', () => {
    const cfg = climateConfig({ dConnect09: 0 });
    const ctx = ctxFor(cfg);
    const [item] = MainBody.methods._summaryItems.call(ctx, 'room01', cfg.room01, Date.now());
    expect(item).toMatchObject({ valueText: 'Нет связи', alarm: true });
    MainBody.methods.selectItem.call(ctx, item);
    expect(ctx.$store.dispatch).toHaveBeenCalledWith('climate/open', { id: 'K1', role: null });
  });

  test('подписи значений из paramLabels (meta.values): текст плашки и варианты', () => {
    const cfg = climateConfig();
    cfg.room01.system.dStatus23 = { value: 3, type: 'num' };
    cfg.room01._meta = { 'system|dStatus23': { values: { 0: '—', 1: 'Пульт', 3: 'Приложение' } } };
    const items = collect(cfg, 'system');
    expect(items.dStatus23).toMatchObject({ value: 3, valueText: 'Приложение' });
    expect(items.dStatus23.options.map((o) => o.value)).toEqual([0, 1, 3]);
  });

  test('«Общие настройки»: параметр из config.controls без прав на изменение — открывает окно (просмотр)', () => {
    const cfg = climateConfig();
    cfg.common = { title: 'Общие', system: { dStatus02: { value: 1, type: 'bool' }, dStatus16: { value: 1, type: 'bool' } } };
    cfg.controls = { 'common|system|dStatus02': { level: 3 } };
    const ctx = ctxFor(cfg, { level: 2 });
    const items = MainBody.methods._collectItems.call(ctx, 'common', cfg.common, 'system', false, Date.now(), getTab('general'));
    const byKey = Object.fromEntries(items.map((i) => [i.paramKey, i]));
    expect(byKey.dStatus02.control).toEqual({ level: 3 });
    expect(byKey.dStatus16.control).toBeNull();
    MainBody.methods.selectItem.call(ctx, byKey.dStatus02);
    expect(ctx.$store.dispatch).toHaveBeenCalledWith('controls/open', expect.objectContaining({
      room: 'common', section: 'system', item: 'dStatus02', level: 3,
    }));
  });

  test('«Панель управления»: свой датчик кондиционера скрыт, датчик комнаты с уставкой — остаётся', () => {
    // гостиная: dTemp01 — температура K1 и пара к sTemp01 → плашка комнаты
    const cfg = climateConfig();
    cfg.room01.setpoints = { sTemp01: { value: 22, type: 'num' } };
    let keys = MainBody.methods._getRoomData.call(ctxFor(cfg), cfg, getTab('control'), Date.now())[0].items.map((i) => i.paramKey);
    expect(keys).toContain('dTemp01');
    // спальня: у кондиционера свой датчик (dTemp05), уставки комнаты к нему нет → только в панели
    const cfg2 = climateConfig();
    keys = MainBody.methods._getRoomData.call(ctxFor(cfg2), cfg2, getTab('control'), Date.now())[0].items.map((i) => i.paramKey);
    expect(keys).not.toContain('dTemp01');
    expect(keys).not.toContain('dCurSetpoint02');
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

describe('MainBody: два состояния — переключение нажатием на плашку', () => {
  const generalCfg = (value = 1, extra = {}) => {
    const cfg = climateConfig();
    cfg.common = { title: 'Общие', system: { dStatus02: { value, type: 'bool' } } };
    cfg.controls = { 'common|system|dStatus02': { level: 3 } };
    Object.assign(cfg, extra);
    return cfg;
  };
  const generalItem = (ctx, cfg) => MainBody.methods._collectItems
    .call(ctx, 'common', cfg.common, 'system', false, Date.now(), getTab('general'))
    .find((i) => i.paramKey === 'dStatus02');

  test('«Общие настройки», уровень 3: команда противоположного значения без окна', () => {
    const cfg = generalCfg(1);
    const ctx = ctxFor(cfg);
    MainBody.methods.selectItem.call(ctx, generalItem(ctx, cfg));
    expect(ctx.$store.dispatch).toHaveBeenCalledWith('climate/send', expect.objectContaining({
      role: 'control', point: { room: 'common', section: 'system', item: 'dStatus02' }, value: 0, source: 'ПЛК',
    }));
    expect(ctx.$store.dispatch).not.toHaveBeenCalledWith('controls/open', expect.anything());
  });

  test('прошлая команда ещё ждёт ПЛК — нажатие пропускается', () => {
    const cfg = generalCfg(1);
    const ctx = ctxFor(cfg, { pending: { 'common|dStatus02': { role: 'control', value: 0 } } });
    const item = generalItem(ctx, cfg);
    expect(MainBody.methods.isPendingItem.call(ctx, item)).toBe(true);
    MainBody.methods.selectItem.call(ctx, item);
    expect(ctx.$store.dispatch).not.toHaveBeenCalled();
  });

  test('больше двух вариантов — окно выбора', () => {
    const cfg = generalCfg(1);
    const ctx = ctxFor(cfg);
    const item = { ...generalItem(ctx, cfg), options: [{ value: 0, label: 'a' }, { value: 1, label: 'b' }, { value: 2, label: 'c' }] };
    MainBody.methods.selectItem.call(ctx, item);
    expect(ctx.$store.dispatch).toHaveBeenCalledWith('controls/open', expect.anything());
  });

  test('«Статус» кондиционера: включён → команда false; нет связи или автоуправление — панель', () => {
    const power = (values, opts) => {
      const cfg = climateConfig(values);
      const ctx = ctxFor(cfg, opts);
      const item = collectCtx(ctx, cfg).dStatus06;
      MainBody.methods.selectItem.call(ctx, item);
      return ctx.$store.dispatch.mock.calls;
    };
    function collectCtx(ctx, cfg) {
      const items = MainBody.methods._collectItems.call(ctx, 'room01', cfg.room01, 'system', false, Date.now());
      return Object.fromEntries(items.map((i) => [i.paramKey, i]));
    }
    expect(power({ dStatus06: 1 })).toEqual([['climate/send', expect.objectContaining({ role: 'power', value: false })]]);
    expect(power({ dStatus06: 0 })).toEqual([['climate/send', expect.objectContaining({ role: 'power', value: true })]]);
    expect(power({ dStatus06: 1, dConnect09: 0 })[0][0]).toBe('climate/open');
    expect(power({ dStatus06: 1, dAutoMng17: 1 })[0][0]).toBe('climate/open');
    expect(power({ dStatus06: 1 }, { level: 1 })[0][0]).toBe('climate/open');
  });
});
