// src/tests/unit/router.spec.js

// Мокаем localStorage до всех импортов
const localStorageMock = {
  getItem:  jest.fn(),
  setItem:  jest.fn(),
  clear:    jest.fn(),
  removeItem: jest.fn(),
};
global.localStorage = localStorageMock;

import { createRouter, createWebHistory } from 'vue-router';
import { routesArray } from '@/router/routes';

// ─────────────────────────────────────────────────────────────────────────────
// КОНФИГУРАЦИЯ МАРШРУТОВ
// ─────────────────────────────────────────────────────────────────────────────
describe('Router — конфигурация маршрутов', () => {
  let router;

  beforeEach(() => {
    router = createRouter({ history: createWebHistory(), routes: routesArray });
    localStorageMock.setItem.mockClear();
  });

  test('содержит все ожидаемые именованные маршруты', () => {
    const names = router.getRoutes().map(r => r.name).filter(Boolean);
    expect(names).toEqual(expect.arrayContaining([
      'Home', 'DashboardSettings', 'Login', 'AppProfile', 'AccessDenied',
    ]));
  });

  // ── Проверка корневых маршрутов ──

  test('корневой маршрут / ведёт к Home', () => {
    expect(router.resolve('/').name).toBe('Home');
  });

  test('корневой маршрут требует авторизации уровня 1', () => {
    const matched = router.resolve('/').matched;
    expect(matched[0].meta).toMatchObject({ requiresAuth: true, requiredLevel: 1 });
  });

  test('маршрут /login является публичным', () => {
    const route = router.getRoutes().find(r => r.name === 'Login');
    expect(route.meta.public).toBe(true);
    // публичный маршрут НЕ должен требовать аутентификацию
    expect(route.meta.requiresAuth).toBeUndefined();
  });

  test('маршрут /access-denied не требует аутентификации и не помечен public', () => {
    // Доступен всем — на него редиректит гард при отказе в доступе
    const route = router.getRoutes().find(r => r.name === 'AccessDenied');
    expect(route.meta.requiresAuth).toBeUndefined();
    expect(route.meta.public).toBeUndefined();
  });

  // ── Проверка meta-свойств ──

  test.each([
    { name: 'AppProfile',          requiredLevel: 2 },
    { name: 'DashboardSettings',   requiredLevel: 2 },
  ])('маршрут $name имеет requiresAuth и requiredLevel = $requiredLevel', ({ name, requiredLevel }) => {
    const route = router.getRoutes().find(r => r.name === name);
    expect(route).toBeDefined();
    expect(route.meta.requiresAuth).toBe(true);
    expect(route.meta.requiredLevel).toBe(requiredLevel);
  });

  test('DashboardSettings передаёт settingsType в props', () => {
    const route = router.resolve('/settings/schedules');
    expect(route.name).toBe('DashboardSettings');
    const props = route.matched[1].props.default(route);
    expect(props).toEqual({ setting_Type: 'schedules' });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// НАВИГАЦИОННЫЙ ГАРД
// ─────────────────────────────────────────────────────────────────────────────
describe('navigationGuard', () => {

  beforeEach(() => {
    jest.resetModules();
    localStorageMock.setItem.mockClear();
  });

  /** Создаёт свежую копию navigationGuard с подменённым store */
  function makeGuard({ isAuthenticated, level, mustChangePassword = false }) {
    jest.doMock('@/store', () => ({
      getters: { isAuthenticated, level, 'auth/mustChangePassword': mustChangePassword },
    }));
    const { navigationGuard } = require('@/router/routes');
    return navigationGuard;
  }

  /** Фабрика мок-маршрута */
  function makeTo(path, meta = {}) {
    return { path, fullPath: path, matched: [{ meta }] };
  }

  // ── Публичные маршруты ──

  test('пропускает публичный маршрут без аутентификации', () => {
    const guard = makeGuard({ isAuthenticated: false, level: 0 });
    const next  = jest.fn();
    guard(makeTo('/login', { public: true }), {}, next);
    expect(next).toHaveBeenCalledWith();
    // localStorage НЕ должен быть затронут
    expect(localStorageMock.setItem).not.toHaveBeenCalled();
  });

  test('пропускает /access-denied без аутентификации (нет meta)', () => {
    const guard = makeGuard({ isAuthenticated: false, level: 0 });
    const next  = jest.fn();
    guard(makeTo('/access-denied', {}), {}, next);
    expect(next).toHaveBeenCalledWith();
  });

  // ── Редирект на /login ──

  test('перенаправляет на /login если не аутентифицирован', () => {
    const guard = makeGuard({ isAuthenticated: false, level: 0 });
    const next  = jest.fn();
    guard(makeTo('/dashboard', { requiresAuth: true, requiredLevel: 1 }), {}, next);
    expect(next).toHaveBeenCalledWith('/login');
  });

  test('сохраняет redirectPath в localStorage при редиректе на /login', () => {
    const guard = makeGuard({ isAuthenticated: false, level: 0 });
    const next  = jest.fn();
    const spy = jest.spyOn(Storage.prototype, 'setItem');
    guard(makeTo('/dashboard', { requiresAuth: true }), {}, next);
    expect(spy).toHaveBeenCalledWith('redirectPath', '/dashboard');
    spy.mockRestore();
  });

  // ── Обязательная смена временного пароля ──

  test('перенаправляет на /change-password, пока не сменён временный пароль', () => {
    const guard = makeGuard({ isAuthenticated: true, level: 3, mustChangePassword: true });
    const next  = jest.fn();
    guard(makeTo('/', { requiresAuth: true, requiredLevel: 1 }), {}, next);
    expect(next).toHaveBeenCalledWith('/change-password');
  });

  test('пропускает на страницу смены пароля при mustChangePassword', () => {
    const guard = makeGuard({ isAuthenticated: true, level: 1, mustChangePassword: true });
    const next  = jest.fn();
    const to = { ...makeTo('/change-password', { requiresAuth: true, requiredLevel: 1 }), name: 'ChangePassword' };
    guard(to, {}, next);
    expect(next).toHaveBeenCalledWith();
  });

  // ── Редирект на /access-denied ──

  test('перенаправляет на /access-denied если level ниже requiredLevel', () => {
    const guard = makeGuard({ isAuthenticated: true, level: 1 });
    const next  = jest.fn();
    guard(makeTo('/users', { requiresAuth: true, requiredLevel: 3 }), {}, next);
    expect(next).toHaveBeenCalledWith('/access-denied');
  });

  test('перенаправляет на /access-denied: level === 0 (не авторизован) при requiredLevel: 1', () => {
    // Граничный случай: пользователь авторизован, но level === 0
    const guard = makeGuard({ isAuthenticated: true, level: 0 });
    const next  = jest.fn();
    guard(makeTo('/dashboard', { requiresAuth: true, requiredLevel: 1 }), {}, next);
    expect(next).toHaveBeenCalledWith('/access-denied');
  });

  // ── Разрешённый доступ ──

  test('пропускает: level равен requiredLevel (граница)', () => {
    const guard = makeGuard({ isAuthenticated: true, level: 3 });
    const next  = jest.fn();
    guard(makeTo('/users', { requiresAuth: true, requiredLevel: 3 }), {}, next);
    expect(next).toHaveBeenCalledWith();
    // localStorage НЕ должен обновляться
    expect(localStorageMock.setItem).not.toHaveBeenCalled();
  });

  test('пропускает: level выше requiredLevel', () => {
    const guard = makeGuard({ isAuthenticated: true, level: 3 });
    const next  = jest.fn();
    guard(makeTo('/dashboard', { requiresAuth: true, requiredLevel: 1 }), {}, next);
    expect(next).toHaveBeenCalledWith();
  });

  test('пропускает: маршрут требует auth, но не устанавливает requiredLevel', () => {
    // Проверяем, что гард не падает без requiredLevel
    const guard = makeGuard({ isAuthenticated: true, level: 1 });
    const next  = jest.fn();
    guard(makeTo('/dashboard', { requiresAuth: true }), {}, next);
    expect(next).toHaveBeenCalledWith();
  });

  // ── Вложенные matched записи ──

  test('проверяет requiresAuth в любом элементе matched (вложенный маршрут)', () => {
    // DashboardSettings: matched содержит и родительский / (level 1),
    // и дочерний settings (level 2)
    const guard = makeGuard({ isAuthenticated: true, level: 1 });
    const next  = jest.fn();
    const to = {
      path: '/dashboard/settings/schedule',
      fullPath: '/dashboard/settings/schedule',
      matched: [
        { meta: { requiresAuth: true, requiredLevel: 1 } }, // DashBoard
        { meta: { requiresAuth: true, requiredLevel: 2 } }, // DashboardSettings
      ],
    };
    guard(to, {}, next);
    // Требуемый уровень — максимум по всем matched, поэтому level 1 недостаточно
    expect(next).toHaveBeenCalledWith('/access-denied');
  });
});