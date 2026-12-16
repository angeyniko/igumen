import { mount } from '@vue/test-utils';
import { createStore } from 'vuex';
import AccessDenied from '@/components/AccessDenied.vue';

function mountWith(isAuthenticated) {
  const store = createStore({
    getters: {
      level: () => 2,
      isAuthenticated: () => isAuthenticated,
    },
  });
  return mount(AccessDenied, {
    global: {
      plugins: [store],
      mocks: { $store: store },
      stubs: { TopNav: true, 'router-link': { props: ['to'], template: '<a :href="to"><slot /></a>' } },
    },
  });
}

describe('AccessDenied.vue', () => {
  it('показывает сообщение 403 и ссылку на главную', () => {
    const wrapper = mountWith(true);
    expect(wrapper.find('h1').text()).toContain('403');
    expect(wrapper.find('a[href="/"]').exists()).toBe(true);
  });

  it('скрывает ссылку на вход для авторизованного пользователя', () => {
    expect(mountWith(true).find('a[href="/login"]').exists()).toBe(false);
  });

  it('показывает ссылку на вход неавторизованному пользователю', () => {
    expect(mountWith(false).find('a[href="/login"]').exists()).toBe(true);
  });
});
