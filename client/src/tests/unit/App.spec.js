import { shallowMount, flushPromises } from '@vue/test-utils';
import App from '@/App.vue';

// Для mapActions с namespace vuex ищет модуль в _modulesNamespaceMap.
const namespaced = (store, ns) => ({
  context: { dispatch: (action, ...args) => store.dispatch(`${ns}${action}`, ...args) },
});

function makeStore({ isAuthenticated = false, mustChangePassword = false, dispatchImpl } = {}) {
  const store = {
    dispatch: jest.fn(dispatchImpl || (() => Promise.resolve())),
    getters: {
      isAuthenticated,
      'auth/mustChangePassword': mustChangePassword,
      'popup/popupIsVisible': false,
      'popup/popupMessage': '',
      'popup/popupType': 'info',
      'dropdown/isVisible': false,
      'dropdown/menuItems': [],
      'dropdown/anchorEl': null,
    },
    state: { auth: { user: null } },
  };
  store._modulesNamespaceMap = {
    'popup/': namespaced(store, 'popup/'),
    'dropdown/': namespaced(store, 'dropdown/'),
  };
  return store;
}

function mountApp(store, router = { push: jest.fn() }) {
  return shallowMount(App, {
    global: {
      mocks: { $store: store, $route: { path: '/', meta: {} }, $router: router },
    },
  });
}

describe('App.vue', () => {
  it('не инициализирует сессию, если пользователь не аутентифицирован', async () => {
    const store = makeStore({ isAuthenticated: false });
    mountApp(store);
    await flushPromises();
    expect(store.dispatch).not.toHaveBeenCalledWith('initializeSetpointsManager');
    expect(store.dispatch).not.toHaveBeenCalledWith('config/initialize');
  });

  it('инициализирует менеджер уставок и конфигурацию для аутентифицированного пользователя', async () => {
    const store = makeStore({ isAuthenticated: true });
    mountApp(store);
    await flushPromises();
    const actions = store.dispatch.mock.calls.map(([a]) => a);
    expect(actions).toEqual(['initializeSetpointsManager', 'config/initialize']);
  });

  it('не инициализирует сессию, пока не сменён временный пароль', async () => {
    const store = makeStore({ isAuthenticated: true, mustChangePassword: true });
    mountApp(store);
    await flushPromises();
    expect(store.dispatch).not.toHaveBeenCalledWith('initializeSetpointsManager');
    expect(store.dispatch).not.toHaveBeenCalledWith('config/initialize');
  });

  it('показывает предупреждение, если конфигурация не загрузилась', async () => {
    const store = makeStore({
      isAuthenticated: true,
      dispatchImpl: (action) =>
        action === 'config/initialize' ? Promise.reject(new Error('fail')) : Promise.resolve(),
    });
    mountApp(store);
    await flushPromises();
    expect(store.dispatch).toHaveBeenCalledWith('popup/show', expect.objectContaining({ type: 'warning' }));
  });

  it('пункт меню logout выходит и переходит на /login', async () => {
    const store = makeStore();
    const router = { push: jest.fn() };
    const wrapper = mountApp(store, router);
    await wrapper.vm.onDropdownSelect({ action: 'logout' });
    expect(store.dispatch).toHaveBeenCalledWith('dropdown/hide');
    expect(store.dispatch).toHaveBeenCalledWith('auth/logout');
    expect(router.push).toHaveBeenCalledWith('/login');
  });
});
