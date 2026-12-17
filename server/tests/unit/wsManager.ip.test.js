// tests/unit/wsManager.ip.test.js
const wsManager = require('../../classes/wsManager');

const fakeWs = (remoteAddress, remotePort = 5000) => ({
  _socket: { remoteAddress, remotePort },
  readyState: 1,
  on: jest.fn(),
});

afterEach(() => wsManager.VUE_connections.clear());

test.each([
  ['::ffff:192.168.1.5', '192.168.1.5', '192.168.1.5:5000'],
  ['2001:db8::1', '2001:db8::1', '[2001:db8::1]:5000'],
  [undefined, 'unknown', 'unknown:5000'],
])('адрес %p → ip %p', (remote, ip, full) => {
  const id = wsManager.registerConnection(fakeWs(remote), 'dashboard');
  const { meta } = wsManager.VUE_connections.get(id);
  expect(meta.ip).toBe(ip);
  expect(meta.remoteAddress).toBe(full);
});

test('clientId уникален и не предсказуем по формату Math.random', () => {
  const a = wsManager.registerConnection(fakeWs('10.0.0.1', 1), 'dashboard');
  const b = wsManager.registerConnection(fakeWs('10.0.0.1', 2), 'dashboard');
  expect(a).not.toBe(b);
  expect(a).toMatch(/^[0-9a-f-]{36}$/);
});
