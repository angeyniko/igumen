// src/tests/unit/ClimateScreen.spec.js
// Панель кондиционера: значения из конфигурации, команды (питание, режим, скорость, уставка),
// уровни доступа, блокировка при отсутствии связи и автоуправлении ПЛК, ожидание подтверждения.

jest.mock('@/store/modules/logger', () => ({
  info: jest.fn(), dev: jest.fn(), warn: jest.fn(), error: jest.fn(),
  isInfoEnabled: () => false, isDevEnabled: () => false, isErrorEnabled: () => false,
}));

import { mount, flushPromises } from '@vue/test-utils';
import { createStore } from 'vuex';
import climate from '@/store/modules/climate';
import ClimateScreen from '@/components/ClimateScreen.vue';
import { climateConfig } from './climateFixtures';

async function setup({ level = 3, values = {}, open = 'K1' } = {}) {
  const send = jest.fn().mockResolvedValue(null);
  const cfgState = { cfg: climateConfig(values) };
  const store = createStore({
    modules: {
      climate,
      websocket: { namespaced: true, actions: { send: (_, m) => send(m) } },
      popup: { namespaced: true, actions: { show: jest.fn() } },
      config: { namespaced: true, getters: { getConfig: () => () => cfgState.cfg } },
    },
    getters: { dID: () => 'igumen', level: () => level },
  });
  const wrapper = mount(ClimateScreen, {
    global: { plugins: [store], mocks: { $store: store }, stubs: { teleport: true } },
  });
  if (open) await store.dispatch('climate/open', open);
  await flushPromises();
  const posts = () => send.mock.calls.map(([m]) => m).filter((m) => m.type === 'post');
  const $ = (t) => wrapper.find(`[data-test="${t}"]`);
  return { wrapper, store, send, posts, $ };
}

afterEach(() => {
  jest.useRealTimers();
});

describe('ClimateScreen: показ', () => {
  test('закрыта — ничего не рендерится', async () => {
    const { wrapper } = await setup({ open: null });
    expect(wrapper.find('[data-test="climate-screen"]').exists()).toBe(false);
  });

  test('заголовок, температура, питание, уставка, выбранные режим и скорость', async () => {
    const { wrapper, $ } = await setup();
    expect(wrapper.text()).toContain('Гостиная');
    expect(wrapper.text()).toContain('Кондиционер K1');
    expect($('climate-temp').text()).toBe('26.0 °C');
    expect($('climate-power').element.checked).toBe(true);
    expect(wrapper.text()).toContain('Включён');
    expect($('climate-setpoint').text()).toBe('24 °C');
    expect($('climate-mode-4').classes()).toContain('active');
    expect($('climate-mode-4').text()).toBe('Охлаждение');
    expect($('climate-fan-2').classes()).toContain('active');
    expect(wrapper.findAll('[data-test^="climate-mode-"]').map((b) => b.text()))
      .toEqual(['Авто', 'Обогрев', 'Осушение', 'Вентиляция', 'Охлаждение']);
  });

  test('ошибка кондиционера — сообщение с кодом', async () => {
    const { $ } = await setup({ values: { dErrStat11: 1, dErrCode12: 17 } });
    expect($('climate-error').text()).toBe('Кондиционер сообщает об ошибке (код 17)');
  });
});

describe('ClimateScreen: команды', () => {
  test('уровень 3: режим, скорость и питание уходят командами в раздел точки', async () => {
    const { $, posts } = await setup();
    await $('climate-mode-1').trigger('click');
    await $('climate-fan-3').trigger('click');
    await $('climate-power').setValue(false);
    await flushPromises();
    expect(posts().map((m) => [m.request, m.payload.item_name, m.payload.item_value])).toEqual([
      ['system', 'dMode07', 1], ['system', 'dFanSp08', 3], ['system', 'dStatus06', false],
    ]);
  });

  test('уже выбранный вариант повторно не отправляется', async () => {
    const { $, posts } = await setup();
    await $('climate-mode-4').trigger('click');
    await flushPromises();
    expect(posts()).toEqual([]);
  });

  test('отправленное, но не подтверждённое значение показано с пометкой ожидания', async () => {
    const { $, wrapper } = await setup();
    await $('climate-mode-0').trigger('click');
    await flushPromises();
    expect($('climate-mode-0').classes()).toContain('active');
    expect(wrapper.text()).toContain('Ожидание подтверждения от кондиционера');
  });

  test('уставка: серия нажатий — одна команда после паузы; границы диапазона', async () => {
    jest.useFakeTimers();
    const { $, posts } = await setup({ values: { dCurSetpoint02: 29 } });
    await $('climate-sp-plus').trigger('click');
    expect($('climate-setpoint').text()).toContain('30 °C');
    expect($('climate-sp-plus').element.disabled).toBe(true); // max 30
    await $('climate-sp-minus').trigger('click');
    await $('climate-sp-minus').trigger('click');
    expect(posts()).toEqual([]);
    jest.advanceTimersByTime(1000);
    await flushPromises();
    expect(posts().map((m) => [m.request, m.payload.item_name, m.payload.item_value])).toEqual([['sensors', 'dCurSetpoint02', 28]]);
  });

  test('закрытие отправляет набранную уставку сразу', async () => {
    jest.useFakeTimers();
    const { $, wrapper, posts, store } = await setup();
    await $('climate-sp-minus').trigger('click');
    await wrapper.find('.setpoint-close').trigger('click');
    await flushPromises();
    expect(posts().map((m) => m.payload.item_value)).toEqual([23]);
    expect(store.getters['climate/openId']).toBeNull();
  });
});

describe('ClimateScreen: ограничения', () => {
  test('уровень 1: питание, режим и скорость недоступны (подсказка), уставка доступна', async () => {
    const { $, posts } = await setup({ level: 1 });
    expect($('climate-power').element.disabled).toBe(true);
    expect($('climate-mode-1').element.disabled).toBe(true);
    expect($('climate-fan-1').element.disabled).toBe(true);
    expect($('climate-sp-plus').element.disabled).toBe(false);
    expect($('climate-auto-switch').element.disabled).toBe(true);
    expect($('climate-level-hint').text()).toBe('Автоуправление, статус, режим, скорость вентилятора: изменение доступно пользователям с уровнем 3 и выше.');
    await $('climate-mode-1').trigger('click');
    await flushPromises();
    expect(posts()).toEqual([]);
  });

  test('уровень 3 — подсказки об уровне нет', async () => {
    const { $ } = await setup({ level: 3 });
    expect($('climate-level-hint').exists()).toBe(false);
  });

  test('нет связи с кондиционером — всё управление недоступно', async () => {
    const { $ } = await setup({ values: { dConnect09: 0 } });
    expect($('climate-no-link').exists()).toBe(true);
    expect($('climate-power').element.disabled).toBe(true);
    expect($('climate-mode-1').element.disabled).toBe(true);
    expect($('climate-sp-plus').element.disabled).toBe(true);
  });

  test('автоуправление ПЛК — сообщение, всё управление недоступно', async () => {
    const { $ } = await setup({ values: { dAutoMng17: 1 } });
    expect($('climate-auto').text()).toContain('Автоуправление ПЛК');
    expect($('climate-power').element.disabled).toBe(true);
    expect($('climate-fan-1').element.disabled).toBe(true);
    expect($('climate-sp-minus').element.disabled).toBe(true);
  });

  test('значения связи ещё нет — управление доступно', async () => {
    const { $ } = await setup({ values: { dConnect09: undefined } });
    expect($('climate-no-link').exists()).toBe(false);
    expect($('climate-mode-1').element.disabled).toBe(false);
  });
});

describe('ClimateScreen: открыта с плашки параметра', () => {
  const sections = (wrapper) => wrapper.findAll('[data-test^="climate-section-"]').map((w) => w.attributes('data-test'));

  test('режим — только выбор режима, без температуры', async () => {
    const { wrapper, $ } = await setup({ open: { id: 'K1', role: 'mode' } });
    expect(sections(wrapper)).toEqual(['climate-section-mode']);
    expect($('climate-temp').exists()).toBe(false);
    expect($('climate-mode-4').classes()).toContain('active');
  });

  test('скорость и питание — только свой параметр', async () => {
    let r = await setup({ open: { id: 'K1', role: 'fan' } });
    expect(sections(r.wrapper)).toEqual(['climate-section-fan']);
    r = await setup({ open: { id: 'K1', role: 'power' } });
    expect(sections(r.wrapper)).toEqual(['climate-section-power']);
  });

  test('причины блокировки видны: автоуправление и подсказка уровня только про этот параметр', async () => {
    let r = await setup({ open: { id: 'K1', role: 'mode' }, values: { dAutoMng17: 1 } });
    expect(r.$('climate-auto').exists()).toBe(true);
    expect(r.$('climate-mode-1').element.disabled).toBe(true);
    r = await setup({ level: 1, open: { id: 'K1', role: 'fan' } });
    expect(r.$('climate-level-hint').text()).toBe('Скорость вентилятора: изменение доступно пользователям с уровнем 3 и выше.');
  });

  test('с плашки температуры (не управляемый параметр) — вся панель', async () => {
    const { wrapper, $ } = await setup({ open: { id: 'K1', role: 'temp' } });
    expect(sections(wrapper)).toEqual(['climate-section-auto', 'climate-section-power', 'climate-section-setpoint', 'climate-section-mode', 'climate-section-fan']);
    expect($('climate-temp').exists()).toBe(true);
  });
});

describe('ClimateScreen: переключатель автоуправления ПЛК', () => {
  test('автоуправление включено: переключатель доступен, остальное заблокировано; выключение — команда false', async () => {
    const { $, posts } = await setup({ values: { dAutoMng17: 1 } });
    expect($('climate-auto-switch').element.checked).toBe(true);
    expect($('climate-auto-switch').element.disabled).toBe(false);
    expect($('climate-power').element.disabled).toBe(true);
    await $('climate-auto-switch').setValue(false);
    await flushPromises();
    expect(posts()).toEqual([expect.objectContaining({
      request: 'system', payload: { room: 'room01', item_name: 'dAutoMng17', item_value: false },
    })]);
  });

  test('выключено: включение — команда true', async () => {
    const { $, posts } = await setup({ values: { dAutoMng17: 0 } });
    expect($('climate-auto-switch').element.checked).toBe(false);
    await $('climate-auto-switch').setValue(true);
    await flushPromises();
    expect(posts()[0].payload).toEqual({ room: 'room01', item_name: 'dAutoMng17', item_value: true });
  });

  test('нет связи — переключатель недоступен', async () => {
    const { $ } = await setup({ values: { dConnect09: 0, dAutoMng17: 1 } });
    expect($('climate-auto-switch').element.disabled).toBe(true);
  });

  test('с плашки «Автоуправление» — только переключатель', async () => {
    const { wrapper } = await setup({ open: { id: 'K1', role: 'auto' } });
    expect(wrapper.findAll('[data-test^="climate-section-"]').map((w) => w.attributes('data-test'))).toEqual(['climate-section-auto']);
  });
});

describe('ClimateScreen: блок состояния', () => {
  test('с плашки параметра без сообщений — блока нет; с автоуправлением — есть; вся панель — есть', async () => {
    let r = await setup({ open: { id: 'K1', role: 'power' } });
    expect(r.$('climate-state').exists()).toBe(false);
    r = await setup({ open: { id: 'K1', role: 'power' }, values: { dAutoMng17: 1 } });
    expect(r.$('climate-state').exists()).toBe(true);
    r = await setup();
    expect(r.$('climate-state').exists()).toBe(true);
  });
});

describe('ClimateScreen: не принятые команды и источник изменения', () => {
  test('вся панель: маска syncErr и «Последнее изменение»', async () => {
    const { store, $ } = await setup({ open: null });
    const cfg = store.getters['config/getConfig']();
    cfg.climate.K1.points = {
      ...cfg.climate.K1.points,
      syncErr: { room: 'room01', section: 'system', item: 'dErrStat21' },
      source: { room: 'room01', section: 'system', item: 'dStatus23' },
    };
    cfg.room01.system.dErrStat21 = { value: 6 };
    cfg.room01.system.dStatus23 = { value: 1 };
    await store.dispatch('climate/open', 'K1');
    await flushPromises();
    expect($('climate-sync-err').text()).toBe('Кондиционер не принял команду: режим, скорость');
    expect($('climate-source').text()).toBe('Последнее изменение: пульт кондиционера');
  });
});
