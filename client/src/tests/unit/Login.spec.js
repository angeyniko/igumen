// src/tests/unit/Login.spec.js
import { mount, flushPromises } from '@vue/test-utils';
import Login from '@/components/AppLogin.vue';

function makeStore({ loginImpl, mustChangePassword = false, isConnected = true } = {}) {
  return {
    getters: {
      'websocket/isConnected': isConnected,
      'auth/mustChangePassword': mustChangePassword,
    },
    dispatch: jest.fn((action, payload) => {
      if (action === 'auth/login') return loginImpl ? loginImpl(payload) : Promise.resolve({ username: payload.username, userlevel: 1 });
      return Promise.resolve();
    }),
  };
}

function mountLogin(store, router = { push: jest.fn() }) {
  return mount(Login, {
    global: {
      mocks: { $store: store, $router: router },
      stubs: { TopNav: true },
    },
  });
}

async function submit(wrapper, username, password) {
  wrapper.find('input[type="text"]').element.value = username;
  wrapper.find('input[type="password"]').element.value = password;
  await wrapper.find('form').trigger('submit.prevent');
  await flushPromises();
}

describe('Login.vue', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('показывает форму входа', () => {
    const wrapper = mountLogin(makeStore());
    expect(wrapper.find('h1').text()).toBe('Авторизация');
    const inputs = wrapper.findAll('input');
    expect(inputs).toHaveLength(2);
    expect(inputs[0].attributes('placeholder')).toBe('Имя пользователя');
    expect(inputs[1].attributes('type')).toBe('password');
    expect(wrapper.find('button[type="submit"]').text()).toBe('Вход');
    expect(wrapper.find('.warning').exists()).toBe(false);
  });

  it('предупреждает об отсутствии соединения', () => {
    const wrapper = mountLogin(makeStore({ isConnected: false }));
    expect(wrapper.find('.warning').exists()).toBe(true);
  });

  it('показывает понятную ошибку при неверном пароле', async () => {
    const err = Object.assign(new Error('x'), { code: 'BAD_CREDENTIALS' });
    const wrapper = mountLogin(makeStore({ loginImpl: () => Promise.reject(err) }));
    await submit(wrapper, 'user', 'wrong');
    expect(wrapper.find('.error').text()).toBe('Неверный логин или пароль');
    expect(wrapper.find('button').attributes('disabled')).toBeUndefined();
  });

  it('при успешном входе отправляет логин в нижнем регистре и переходит на главную', async () => {
    const store = makeStore();
    const router = { push: jest.fn() };
    const wrapper = mountLogin(store, router);
    await submit(wrapper, '  TestUser ', 'password');

    expect(store.dispatch).toHaveBeenCalledWith('auth/login', { username: 'testuser', password: 'password' });
    jest.advanceTimersByTime(400);
    expect(router.push).toHaveBeenCalledWith('/');
  });

  it('переходит на сохранённый внутренний путь, но не на внешний', async () => {
    localStorage.setItem('redirectPath', '/profile');
    let router = { push: jest.fn() };
    await submit(mountLogin(makeStore(), router), 'u', 'p');
    jest.advanceTimersByTime(400);
    expect(router.push).toHaveBeenCalledWith('/profile');

    localStorage.setItem('redirectPath', '//evil.example');
    router = { push: jest.fn() };
    await submit(mountLogin(makeStore(), router), 'u', 'p');
    jest.advanceTimersByTime(400);
    expect(router.push).toHaveBeenCalledWith('/');
  });

  it('при mustChangePassword переходит на смену пароля', async () => {
    const router = { push: jest.fn() };
    await submit(mountLogin(makeStore({ mustChangePassword: true }), router), 'u', 'p');
    jest.advanceTimersByTime(400);
    expect(router.push).toHaveBeenCalledWith('/change-password');
  });
});
