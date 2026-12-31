// src/tests/unit/MainBodyValue.spec.js
// Плашка: иконка — экран уведомления, название/значения — уставка; красная обводка при активном
// уведомлении, метка — если уведомление настроено.

import { mount } from '@vue/test-utils';
import MainBodyValue from '@/components/MainBodyValue.vue';

const mountCard = (props = {}) => mount(MainBodyValue, {
  props: { paramTitle: 'Температура', paramKey: 'dTemp01', value: 22.5, ...props },
  global: { stubs: { SensorIcon: true } },
});

describe('MainBodyValue', () => {
  test('нажатие на иконку — icon-click (без content-click)', async () => {
    const w = mountCard();
    await w.find('.sensor-icon-wrapper').trigger('click');
    expect(w.emitted('icon-click')).toHaveLength(1);
    expect(w.emitted('content-click')).toBeUndefined();
  });

  test('нажатие на название и значения — content-click', async () => {
    const w = mountCard();
    await w.find('.sensor-content').trigger('click');
    expect(w.emitted('content-click')).toHaveLength(1);
    expect(w.emitted('icon-click')).toBeUndefined();
  });

  test('иконка доступна с клавиатуры (Enter)', async () => {
    const w = mountCard();
    await w.find('.sensor-icon-wrapper').trigger('keydown.enter');
    expect(w.emitted('icon-click')).toHaveLength(1);
  });

  test('активное уведомление — красная обводка; сброшено — исходный вид', async () => {
    const w = mountCard({ notificationActive: true });
    expect(w.find('.sensor-card').classes()).toContain('has-notification');
    await w.setProps({ notificationActive: false });
    expect(w.find('.sensor-card').classes()).not.toContain('has-notification');
  });

  test('настроенное уведомление — метка на иконке', async () => {
    const w = mountCard();
    expect(w.find('.sensor-notify-mark').exists()).toBe(false);
    await w.setProps({ notificationConfigured: true });
    expect(w.find('.sensor-notify-mark').exists()).toBe(true);
  });
});

describe('MainBodyValue: иконка по значению (paramLabels icons)', () => {
  const mountReal = (props) => mount(MainBodyValue, {
    props: { paramTitle: 'Параметр', paramKey: 'dStatus20', value: 'Работа', ...props },
  });
  const svg = (w) => w.find('svg.sensor-svg');

  test('icon, цвет и вращение: шестерёнка «Работа» — зелёная и вращается', () => {
    const w = mountReal({ icon: { icon: 'gear', state: 'ok', spin: true } });
    expect(svg(w).find('use').attributes('href')).toBe('#si-gear');
    expect(svg(w).classes()).toEqual(expect.arrayContaining(['sensor-svg--ok', 'sensor-svg--spin']));
  });

  test('только цвет — иконка по ключу; «Выключен» — оранжевая', () => {
    const w = mountReal({ paramKey: 'dStatus06', icon: { state: 'standby' } });
    expect(svg(w).find('use').attributes('href')).toBe('#si-pulse');
    expect(svg(w).classes()).toContain('sensor-svg--standby');
    expect(svg(w).classes()).not.toContain('sensor-svg--spin');
  });

  test('тревога важнее цвета по значению', () => {
    const w = mountReal({ alarm: true, icon: { state: 'ok' } });
    expect(svg(w).classes()).toContain('sensor-svg--alarm');
  });
});

test('pending — «…» после значения', () => {
  const w = mount(MainBodyValue, { props: { paramTitle: 'Сезон', value: 'Зима', pending: true }, global: { stubs: { SensorIcon: true } } });
  expect(w.find('[data-test="card-pending"]').exists()).toBe(true);
});

test('зима — синяя снежинка (state cold)', () => {
  const w = mount(MainBodyValue, { props: { paramTitle: 'Сезон', paramKey: 'dStatus16', value: 'Зима', icon: { icon: 'snowflake', state: 'cold' } } });
  expect(w.find('svg.sensor-svg').classes()).toContain('sensor-svg--cold');
  expect(w.find('use').attributes('href')).toBe('#si-snowflake');
});
