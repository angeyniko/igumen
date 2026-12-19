// tests/unit/auth.test.js
process.env.DEFAULT_USER_PASSWORD = 'bootstrap-pass-123';

const auth = require('../../services/auth');
const userStore = require('../../services/userStore');
const cfg = require('../../services/authConfig');

let seq = 0;
const nextClient = () => `client-${++seq}`;

beforeAll(async () => {
  await userStore.registerUser('alice', 'alice-pass-1', 1, 'alice_home', undefined, { mustChangePassword: false });
  await userStore.registerUser('admin', 'admin-pass-1', 3, 'admin_home', undefined, { mustChangePassword: false });
});

describe('loginUser', () => {
  test('успешный вход создаёт сессию с dID пользователя', async () => {
    const id = nextClient();
    const res = await auth.loginUser(id, 'alice', 'alice-pass-1', '10.0.0.1');
    expect(res.token).toBeDefined();
    expect(res.dID).toBe('alice_home');
    expect(auth.getSession(id)).toMatchObject({ username: 'alice', dID: 'alice_home', level: 1 });
  });

  test('неверный пароль — BAD_CREDENTIALS', async () => {
    const res = await auth.loginUser(nextClient(), 'alice', 'wrong-pass', '10.0.0.2');
    expect(res.code).toBe('BAD_CREDENTIALS');
  });

  test('блокировка по IP не затрагивает другие IP', async () => {
    for (let i = 0; i < cfg.LOGIN_IP_MAX_ATTEMPTS; i++) {
      await auth.loginUser(nextClient(), `ghost${i}`, 'x', '10.9.9.9');
    }
    const blocked = await auth.loginUser(nextClient(), 'alice', 'alice-pass-1', '10.9.9.9');
    expect(blocked.code).toBe('LOCKED');

    const other = await auth.loginUser(nextClient(), 'alice', 'alice-pass-1', '10.9.9.10');
    expect(other.token).toBeDefined();
  });
});

describe('checkMessageAccess', () => {
  let aliceId;
  let adminId;

  beforeAll(async () => {
    aliceId = nextClient();
    adminId = nextClient();
    await auth.loginUser(aliceId, 'alice', 'alice-pass-1', '10.1.0.1');
    await auth.loginUser(adminId, 'admin', 'admin-pass-1', '10.1.0.2');
  });

  test('login/resume доступны без сессии', () => {
    expect(auth.checkMessageAccess('nobody', 'auth', 'login')).toEqual({ ok: true });
  });

  test('без сессии get запрещён', () => {
    expect(auth.checkMessageAccess('nobody', 'get', 'config', 'alice_home')).toMatchObject({ ok: false, code: 'NO_SESSION' });
  });

  test('свой dID — доступ есть', () => {
    expect(auth.checkMessageAccess(aliceId, 'get', 'config', 'alice_home')).toEqual({ ok: true });
    expect(auth.checkMessageAccess(aliceId, 'post', 'setpoints', 'alice_home')).toEqual({ ok: true });
  });

  test('чужой dID — FORBIDDEN_DID для get и post', () => {
    expect(auth.checkMessageAccess(aliceId, 'get', 'config', 'admin_home'))
      .toMatchObject({ ok: false, code: 'FORBIDDEN_DID' });
    expect(auth.checkMessageAccess(aliceId, 'post', 'setpoints', 'admin_home'))
      .toMatchObject({ ok: false, code: 'FORBIDDEN_DID' });
  });

  test('отсутствующий dID — FORBIDDEN_DID', () => {
    expect(auth.checkMessageAccess(aliceId, 'get', 'config', undefined))
      .toMatchObject({ ok: false, code: 'FORBIDDEN_DID' });
  });

  test('администратор тоже ограничен своим dID', () => {
    expect(auth.checkMessageAccess(adminId, 'get', 'config', 'alice_home'))
      .toMatchObject({ ok: false, code: 'FORBIDDEN_DID' });
  });

  test('недостаточный уровень — FORBIDDEN', () => {
    expect(auth.checkMessageAccess(aliceId, 'post', 'addschedules', 'alice_home'))
      .toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(auth.checkMessageAccess(adminId, 'post', 'addschedules', 'admin_home')).toEqual({ ok: true });
  });

  test('неизвестный type — FORBIDDEN', () => {
    expect(auth.checkMessageAccess(aliceId, 'set', 'x', 'alice_home'))
      .toMatchObject({ ok: false, code: 'FORBIDDEN' });
  });
});

describe('таймаут сессии', () => {
  test('по умолчанию — 1 час', () => {
    expect(cfg.AUTH_TIMEOUT_MS).toBe(60 * 60 * 1000);
  });

  test('протухшая сессия удаляется и даёт TIMEOUT', async () => {
    const id = nextClient();
    await auth.loginUser(id, 'alice', 'alice-pass-1', '10.2.0.1');
    auth.getSession(id).lastActivity = Date.now() - cfg.AUTH_TIMEOUT_MS - 1;
    expect(auth.checkMessageAccess(id, 'get', 'config', 'alice_home')).toMatchObject({ code: 'TIMEOUT' });
    expect(auth.getSession(id)).toBeNull();
  });
});

describe('счётчик неудачных попыток', () => {
  test('блокировка по логину после LOGIN_MAX_ATTEMPTS попыток', async () => {
    for (let i = 0; i < cfg.LOGIN_MAX_ATTEMPTS; i++) {
      await auth.loginUser(nextClient(), 'admin', 'wrong', `10.3.0.${i}`);
    }
    const res = await auth.loginUser(nextClient(), 'admin', 'admin-pass-1', '10.3.1.1');
    expect(res.code).toBe('LOCKED');
  });

  test('после окна LOGIN_WINDOW_MS счётчик сбрасывается, cleanupSessions удаляет запись', async () => {
    await auth.loginUser(nextClient(), 'carol', 'wrong', '10.4.0.1');
    const entry = auth._loginAttempts.get('u:carol');
    expect(entry.count).toBe(1);

    entry.first = Date.now() - cfg.LOGIN_WINDOW_MS - 1;
    await auth.loginUser(nextClient(), 'carol', 'wrong', '10.4.0.1');
    expect(auth._loginAttempts.get('u:carol').count).toBe(1);

    auth._loginAttempts.get('u:carol').first = Date.now() - cfg.LOGIN_WINDOW_MS - 1;
    auth.cleanupSessions();
    expect(auth._loginAttempts.has('u:carol')).toBe(false);
  });
});

describe('обязательная смена пароля', () => {
  test('пользователь, созданный администратором, обязан сменить пароль', async () => {
    const res = await userStore.registerUser('dave', 'dave-temp-1', 1, 'dave_home');
    expect(res.user.mustChangePassword).toBe(true);
  });

  test('до смены пароля get/post запрещены, auth-запросы разрешены', async () => {
    const id = nextClient();
    const login = await auth.loginUser(id, 'dave', 'dave-temp-1', '10.5.0.1');
    expect(login.mustChangePassword).toBe(true);

    expect(auth.checkMessageAccess(id, 'get', 'config', 'dave_home'))
      .toMatchObject({ ok: false, code: 'MUST_CHANGE_PASSWORD' });
    expect(auth.checkMessageAccess(id, 'post', 'setpoints', 'dave_home'))
      .toMatchObject({ ok: false, code: 'MUST_CHANGE_PASSWORD' });
    expect(auth.checkMessageAccess(id, 'auth', 'changePassword')).toEqual({ ok: true });
    expect(auth.checkMessageAccess(id, 'auth', 'logout')).toEqual({ ok: true });
  });

  test('временный пароль можно оставить: тот же пароль снимает пометку «временный»', async () => {
    const id = nextClient();
    await auth.loginUser(id, 'dave', 'dave-temp-1', '10.5.0.2');
    const kept = await auth.changeOwnPassword(id, 'dave-temp-1', 'dave-temp-1');
    expect(kept.token).toBeDefined();
    expect(auth.checkMessageAccess(id, 'get', 'config', 'dave_home')).toEqual({ ok: true });

    // Смена по желанию: новый пароль обязан отличаться от текущего
    const again = await auth.changeOwnPassword(id, 'dave-temp-1', 'dave-temp-1');
    expect(again.code).toBe('SAME_PASSWORD');
  });

  test('после смены пароля доступ открывается', async () => {
    const id = nextClient();
    await auth.loginUser(id, 'dave', 'dave-temp-1', '10.5.0.3');
    const res = await auth.changeOwnPassword(id, 'dave-temp-1', 'dave-new-pass-1');
    expect(res.token).toBeDefined();
    expect(auth.checkMessageAccess(id, 'get', 'config', 'dave_home')).toEqual({ ok: true });

    const again = nextClient();
    const login = await auth.loginUser(again, 'dave', 'dave-new-pass-1', '10.5.0.4');
    expect(login.mustChangePassword).toBe(false);
  });

  test('сброс пароля администратором снова требует смены', async () => {
    await userStore.setPassword('dave', 'dave-reset-1');
    const id = nextClient();
    const login = await auth.loginUser(id, 'dave', 'dave-reset-1', '10.5.0.5');
    expect(login.mustChangePassword).toBe(true);
    expect(auth.checkMessageAccess(id, 'get', 'config', 'dave_home'))
      .toMatchObject({ code: 'MUST_CHANGE_PASSWORD' });
  });
});
