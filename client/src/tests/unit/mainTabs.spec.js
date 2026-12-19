// src/tests/unit/mainTabs.spec.js
// Вкладки главного экрана и их переключение по кругу в MainView.

jest.mock('@/store/modules/logger', () => ({
  info: jest.fn(), dev: jest.fn(), warn: jest.fn(), error: jest.fn(),
  isInfoEnabled: () => false, isDevEnabled: () => false, isErrorEnabled: () => false,
}));

import { TAB_KEYS, DEFAULT_TAB } from '@/utils/mainTabs';
import MainView from '@/components/MainView.vue';

describe('MainView: вкладки', () => {
  // Вычисляемые свойства и методы MainView на подставном this
  function view(activeTab = DEFAULT_TAB) {
    const vm = {
      activeTab,
      setActiveTab: jest.fn((k) => { vm.activeTab = k; }),
    };
    Object.defineProperty(vm, 'tabKeys', { get: () => MainView.computed.tabKeys.call(vm) });
    Object.defineProperty(vm, 'shownTab', { get: () => MainView.computed.shownTab.call(vm) });
    vm.cycleTab = () => MainView.methods.cycleTab.call(vm);
    return vm;
  }

  test('доступны все вкладки, вкладки «Видеонаблюдение» нет', () => {
    expect(view().tabKeys).toEqual(TAB_KEYS);
    expect(TAB_KEYS).not.toContain('cameras');
  });

  test('переключение по кругу: с последней — на первую', () => {
    const vm = view(TAB_KEYS[TAB_KEYS.length - 1]);
    vm.cycleTab();
    expect(vm.activeTab).toBe(TAB_KEYS[0]);
  });

  test('неизвестная сохранённая вкладка — показывается вкладка по умолчанию', () => {
    expect(view('cameras').shownTab).toBe(DEFAULT_TAB);
  });
});
