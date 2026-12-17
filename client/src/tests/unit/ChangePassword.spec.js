// src/tests/unit/ChangePassword.spec.js
import { mount, flushPromises } from '@vue/test-utils';
import ChangePassword from '@/components/AppChangePassword.vue';

function makeStore({ changeImpl, mustChangePassword = true } = {}) {
  return {
    getters: { 'auth/mustChangePassword': mustChangePassword },
    dispatch: jest.fn((action, payload) => {
      if (action === 'auth/changePassword') return changeImpl ? changeImpl(payload) : Promise.resolve();
      return Promise.resolve();
    }),
  };
}

function mountPage(store, router = { push: jest.fn() }) {
  return mount(ChangePassword, {
    global: {
      mocks: { $store: store, $router: router },
      stubs: { TopNav: true },
    },
  });
}

async function fill(wrapper, oldPassword, newPassword, confirmPassword = newPassword) {
  const inputs = wrapper.findAll('input');
  await inputs[0].setValue(oldPassword);
  await inputs[1].setValue(newPassword);
  await inputs[2].setValue(confirmPassword);
  await wrapper.find('form').trigger('submit.prevent');
  await flushPromises();
}

describe('AppChangePassword.vue', () => {
  it('показывает предупреждение о временном пароле', () => {
    const wrapper = mountPage(makeStore({ mustChangePassword: true }));
    expect(wrapper.find('.warning').exists()).toBe(true);
    expect(wrapper.findAll('input')).toHaveLength(3);
  });

  it('не показывает предупреждение при добровольной смене', () => {
    const wrapper = mountPage(makeStore({ mustChangePassword: false }));
    expect(wrapper.find('.warning').exists()).toBe(false);
  });

  it('не отправляет запрос, если пароли не совпадают', async () => {
    const store = makeStore();
    const wrapper = mountPage(store);
    await fill(wrapper, 'old', 'new-1', 'new-2');
    expect(store.dispatch).not.toHaveBeenCalledWith('auth/changePassword', expect.anything());
    expect(wrapper.find('.error').text()).toBe('Новые пароли не совпадают');
  });

  it('не отправляет запрос, если новый пароль совпадает с текущим', async () => {
    const store = makeStore();
    const wrapper = mountPage(store);
    await fill(wrapper, 'same', 'same');
    expect(store.dispatch).not.toHaveBeenCalledWith('auth/changePassword', expect.anything());
    expect(wrapper.find('.error').text()).toBe('Новый пароль должен отличаться от текущего');
  });

  it('меняет пароль и переходит на главную', async () => {
    const store = makeStore();
    const router = { push: jest.fn() };
    const wrapper = mountPage(store, router);
    await fill(wrapper, 'old', 'new-secret');
    expect(store.dispatch).toHaveBeenCalledWith('auth/changePassword', { oldPassword: 'old', newPassword: 'new-secret' });
    expect(store.dispatch).toHaveBeenCalledWith('popup/show', expect.objectContaining({ type: 'success' }));
    expect(router.push).toHaveBeenCalledWith('/');
    expect(wrapper.find('.error').exists()).toBe(false);
  });

  it('показывает понятную ошибку при неверном текущем пароле', async () => {
    const store = makeStore({
      changeImpl: () => Promise.reject(Object.assign(new Error('bad'), { code: 'BAD_PASSWORD' })),
    });
    const router = { push: jest.fn() };
    const wrapper = mountPage(store, router);
    await fill(wrapper, 'wrong', 'new-secret');
    expect(wrapper.find('.error').text()).toBe('Текущий пароль неверен');
    expect(router.push).not.toHaveBeenCalled();
    // поля очищаются после попытки
    expect(wrapper.findAll('input').every((i) => i.element.value === '')).toBe(true);
  });

  it('кнопка «Выйти» завершает сессию и ведёт на /login', async () => {
    const store = makeStore();
    const router = { push: jest.fn() };
    const wrapper = mountPage(store, router);
    await wrapper.find('button[type="button"]').trigger('click');
    await flushPromises();
    expect(store.dispatch).toHaveBeenCalledWith('auth/logout');
    expect(router.push).toHaveBeenCalledWith('/login');
  });
});
