// src/tests/unit/ControlScreen.spec.js
// Изменение параметра «Общих настроек» (сезон пользователя, работа при аварии, работа системы, автоуправление):
// варианты из подписей значений, уровень доступа, команда post/system и ожидание подтверждения от ПЛК.

jest.mock('@/store/modules/logger', () => ({
  info: jest.fn(), dev: jest.fn(), warn: jest.fn(), error: jest.fn(),
  isInfoEnabled: () => false, isDevEnabled: () => false, isErrorEnabled: () => false,
}));

import { mount, flushPromises } from '@vue/test-utils';
import { createStore } from 'vuex';
import climate, { CONFIRM_TIMEOUT_MS } from '@/store/modules/climate';
import controls from '@/store/modules/controls';
import ControlScreen from '@/components/ControlScreen.vue';

const SEASON = [{ value: 0, label: 'Лето' }, { value: 1, label: 'Зима' }];

async function setup({ level = 3, value = 0, options = SEASON } = {}) {
  const send = jest.fn().mockResolvedValue(null);
  const popup = jest.fn();
  const cfgState = { cfg: { common: { system: { dStatus02: { value, type: 'bool' } } } } };
  const store = createStore({
    modules: {
      climate,
      controls,
      websocket: { namespaced: true, actions: { send: (_, m) => send(m) } },
      popup: { namespaced: true, actions: { show: (_, m) => popup(m) } },
      config: { namespaced: true, getters: { getConfig: () => () => cfgState.cfg } },
    },
    getters: { dID: () => 'igumen', level: () => level },
  });
  store.commit('climate/RESET');
  const wrapper = mount(ControlScreen, {
    global: { plugins: [store], mocks: { $store: store }, stubs: { teleport: true } },
  });
  await store.dispatch('controls/open', {
    room: 'common', section: 'system', item: 'dStatus02', title: 'Сезон пользователя', level: 3, options,
  });
  await flushPromises();
  const posts = () => send.mock.calls.map(([m]) => m).filter((m) => m.type === 'post');
  const $ = (t) => wrapper.find(`[data-test="${t}"]`);
  return { wrapper, store, cfgState, posts, popup, $ };
}

afterEach(() => jest.useRealTimers());

describe('ControlScreen', () => {
  test('варианты из подписей, выбран текущий; выбор отправляет post/system', async () => {
    const { wrapper, posts, $ } = await setup();
    expect(wrapper.text()).toContain('Сезон пользователя');
    expect($('control-option-0').classes()).toContain('active');
    expect($('control-option-1').text()).toBe('Зима');
    await $('control-option-1').trigger('click');
    await flushPromises();
    expect(posts()).toEqual([{
      type: 'post', request: 'system', name: 'igumen',
      payload: { room: 'common', item_name: 'dStatus02', item_value: 1 },
    }]);
    expect($('control-option-1').classes()).toContain('active');
    expect($('control-pending').exists()).toBe(true);
  });

  test('ПЛК вернул значение (true для вкл/выкл) — ожидание снято', async () => {
    const { store, cfgState, $ } = await setup();
    await $('control-option-1').trigger('click');
    await flushPromises();
    cfgState.cfg = { common: { system: { dStatus02: { value: true, type: 'bool' } } } };
    await store.dispatch('climate/confirm');
    await flushPromises();
    expect(store.state.climate.pending).toEqual({});
    expect($('control-pending').exists()).toBe(false);
  });

  test('ПЛК не вернул значение — сообщение с названием параметра', async () => {
    jest.useFakeTimers();
    const { popup, $ } = await setup();
    await $('control-option-1').trigger('click');
    await flushPromises();
    jest.advanceTimersByTime(CONFIRM_TIMEOUT_MS + 1);
    expect(popup).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining('Сезон пользователя: ПЛК не подтвердил'),
    }));
  });

  test('уровень ниже 3 — только просмотр', async () => {
    const { posts, $ } = await setup({ level: 2 });
    expect($('control-option-1').attributes('disabled')).toBeDefined();
    expect($('control-level-hint').text()).toContain('уровнем 3');
    await $('control-option-1').trigger('click');
    expect(posts()).toEqual([]);
  });

  test('без подписей — Выключено / Включено', async () => {
    const { wrapper } = await setup({ options: null, value: 'ON' });
    expect(wrapper.findAll('[data-test^="control-option-"]').map((b) => b.text())).toEqual(['Выключено', 'Включено']);
    expect(wrapper.find('[data-test="control-option-1"]').classes()).toContain('active');
  });
});
