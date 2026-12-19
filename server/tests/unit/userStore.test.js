process.env.AUTH_BCRYPT_ROUNDS = '4';
process.env.DEFAULT_USER_PASSWORD = 'Passw0rd!x';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

let dir;
let store;

function loadStore() {
  jest.resetModules();
  process.env.USERS_FILE = path.join(dir, 'users.enc');
  process.env.AUTH_KEY_FILE = path.join(dir, 'auth.key');
  store = require('../../services/userStore');
  return store;
}

function writeLegacyFile(data) {
  const key = crypto.randomBytes(32);
  fs.writeFileSync(path.join(dir, 'auth.key'), key.toString('hex'));
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(data))), cipher.final()]);
  fs.writeFileSync(path.join(dir, 'users.enc'), Buffer.concat([iv, cipher.getAuthTag(), enc]));
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'userstore-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('userStore: начальные данные и миграция', () => {
  test('bootstrap создаёт администратора с новыми полями', async () => {
    loadStore();
    const { users } = await store.loadUsers();
    const u = users[0];
    expect(u.uid).toMatch(/^[0-9a-f-]{36}$/);
    expect(u.disabled).toBe(false);
    expect(u.mustChangePassword).toBe(true);
    expect(u.telegram).toBeUndefined();
    expect(u.notify).toBeUndefined();
  });

  test('старые записи дополняются полями, Telegram и оповещения удаляются', async () => {
    writeLegacyFile({
      users: [{
        id: 1, username: 'olduser', password: 'hash', permissionLevel: 3, dID: 'old_base', dataSourceName: 'Old',
        telegram: { chatId: '1' }, notify: { telegram: true },
      }],
      datasources: [{ id: 1, did: 'old_base', name: 'Old' }],
    });
    loadStore();
    const { users } = await store.loadUsers();
    const uid = users[0].uid;
    expect(uid).toBeDefined();
    expect(users[0].telegram).toBeUndefined();
    expect(users[0].notify).toBeUndefined();

    loadStore();
    const again = await store.loadUsers();
    expect(again.version).toBe(3);
    expect(again.users[0].uid).toBe(uid);
  });
});

describe('userStore: регистрация', () => {
  test('сохраняет email и имя; пароль администратора — временный', async () => {
    loadStore();
    const res = await store.registerUser('ivan', 'longpassword', 1, 'house1', 'House', {
      email: 'ivan@example.com',
      displayName: 'Иван',
    });
    expect(res.user.email).toBe('ivan@example.com');
    expect(res.user.displayName).toBe('Иван');
    expect(res.user.mustChangePassword).toBe(true);
    expect(res.user.hasDefaultPassword).toBe(true);
    expect(res.user.password).toBeUndefined();
  });

  test('выводит dID из username', async () => {
    loadStore();
    const res = await store.registerUser('john.doe', 'longpassword', 2);
    expect(res.user.dID).toBe('john_doe_base');
  });

  test('отклоняет дубликат и плохой email', async () => {
    loadStore();
    await store.registerUser('ivan', 'longpassword', 1, 'h1');
    await expect(store.registerUser('IVAN', 'longpassword', 1, 'h1')).rejects.toMatchObject({ code: 'USER_EXISTS' });
    await expect(store.registerUser('petr', 'longpassword', 1, 'h1', 'h1', { email: 'nope' }))
      .rejects.toMatchObject({ code: 'BAD_EMAIL' });
  });
});

describe('userStore: управление', () => {
  test('смена уровня отзывает токены', async () => {
    loadStore();
    await store.registerUser('ivan', 'longpassword', 1, 'h1');
    const before = (await store.findUser('ivan')).tokenVersion;
    const res = await store.updateUser('ivan', { permissionLevel: 2 });
    expect(res.revoked).toBe(true);
    expect((await store.findUser('ivan')).tokenVersion).toBe(before + 1);
  });

  test('изменение email не отзывает токены', async () => {
    loadStore();
    await store.registerUser('ivan', 'longpassword', 1, 'h1');
    const res = await store.updateUser('ivan', { email: 'a@b.co' });
    expect(res.revoked).toBe(false);
  });

  test('неизвестные поля отклоняются', async () => {
    loadStore();
    await expect(store.updateUser('poddy', { password: 'x' })).rejects.toMatchObject({ code: 'BAD_FIELD' });
  });

  test('нельзя лишить систему последнего администратора', async () => {
    loadStore();
    await expect(store.updateUser('poddy', { permissionLevel: 1 })).rejects.toMatchObject({ code: 'LAST_ADMIN' });
    await expect(store.updateUser('poddy', { disabled: true })).rejects.toMatchObject({ code: 'LAST_ADMIN' });
    await expect(store.deleteUser('poddy')).rejects.toMatchObject({ code: 'LAST_ADMIN' });
    expect((await store.findUser('poddy')).permissionLevel).toBe(3);
  });

  test('второго администратора можно понизить', async () => {
    loadStore();
    await store.registerUser('boss2', 'longpassword', 3, 'h1');
    const res = await store.updateUser('boss2', { permissionLevel: 1 });
    expect(res.user.permissionLevel).toBe(1);
  });

  test('уровни 1–3; 4 и 0 отклоняются', async () => {
    loadStore();
    await store.registerUser('admin2', 'longpassword', 3, 'h1');
    expect((await store.findUser('admin2')).permissionLevel).toBe(3);
    await expect(store.registerUser('bad', 'longpassword', 4, 'h1')).rejects.toMatchObject({ code: 'BAD_LEVEL' });
    await expect(store.updateUser('admin2', { permissionLevel: 0 })).rejects.toMatchObject({ code: 'BAD_LEVEL' });
  });

  test('setPassword: пароль временный (mustChange по умолчанию)', async () => {
    loadStore();
    await store.registerUser('ivan', 'longpassword', 1, 'h1');
    await store.changePassword('ivan', 'longpassword', 'my-own-pass-1');
    expect((await store.findUser('ivan')).mustChangePassword).toBe(false);
    await store.setPassword('ivan', 'newlongpassword');
    expect((await store.findUser('ivan')).mustChangePassword).toBe(true);
    expect(await store.verifyCredentials('ivan', 'newlongpassword')).not.toBeNull();
  });
});

describe('userStore: сброс пароля к паролю по умолчанию', () => {
  test('свой пароль удаляется, остаётся заданный администратором; mustChange и отзыв токенов', async () => {
    loadStore();
    await store.registerUser('ivan', 'admin-given-1', 1, 'h1');
    await store.changePassword('ivan', 'admin-given-1', 'my-own-pass-1');
    const before = await store.findUser('ivan');
    expect(await store.verifyCredentials('ivan', 'admin-given-1')).toBeNull();
    const pub = await store.resetPassword('ivan');
    expect(pub.mustChangePassword).toBe(true);
    expect(JSON.stringify(pub)).not.toContain(before.defaultPassword);
    expect(await store.verifyCredentials('ivan', 'my-own-pass-1')).toBeNull();
    expect(await store.verifyCredentials('ivan', 'admin-given-1')).not.toBeNull();
    expect((await store.findUser('ivan')).tokenVersion).toBe(before.tokenVersion + 1);
  });

  test('setPassword администратора задаёт новый пароль по умолчанию', async () => {
    loadStore();
    await store.registerUser('ivan', 'admin-given-1', 1, 'h1');
    await store.setPassword('ivan', 'admin-given-2', { mustChange: true });
    await store.changePassword('ivan', 'admin-given-2', 'my-own-pass-1');
    await store.resetPassword('ivan');
    expect(await store.verifyCredentials('ivan', 'admin-given-2')).not.toBeNull();
  });

  test('первый пользователь: пароль по умолчанию — из conf.env', async () => {
    loadStore();
    const { users } = await store.loadUsers();
    const name = users[0].username;
    await store.changePassword(name, 'Passw0rd!x', 'my-own-pass-1');
    await store.resetPassword(name);
    expect(await store.verifyCredentials(name, 'Passw0rd!x')).not.toBeNull();
  });

  test('старые записи: пароль по умолчанию — только если свой ещё не задан', async () => {
    writeLegacyFile({
      users: [
        { id: 1, username: 'fresh', password: 'h-fresh', permissionLevel: 3, dID: 'a', dataSourceName: 'A', mustChangePassword: true },
        { id: 2, username: 'own', password: 'h-own', permissionLevel: 1, dID: 'a', dataSourceName: 'A' },
      ],
      datasources: [{ id: 1, did: 'a', name: 'A' }],
    });
    loadStore();
    const { users } = await store.loadUsers();
    expect(users[0].defaultPassword).toBe('h-fresh');
    expect(users[1].defaultPassword).toBeNull();
    expect(store.toPublic(users[1]).hasDefaultPassword).toBe(false);
    await expect(store.resetPassword('own')).rejects.toMatchObject({ code: 'NO_DEFAULT_PASSWORD' });
    expect((await store.findUser('own')).password).toBe('h-own');
  });
});

describe('userStore: смена своего пароля', () => {
  test('временный пароль можно оставить, по желанию — только другой', async () => {
    loadStore();
    await store.registerUser('ivan', 'admin-given-1', 1, 'h1');
    const kept = await store.changePassword('ivan', 'admin-given-1', 'admin-given-1');
    expect(kept.mustChangePassword).toBe(false);
    await expect(store.changePassword('ivan', 'admin-given-1', 'admin-given-1'))
      .rejects.toMatchObject({ code: 'SAME_PASSWORD' });
  });

  test('профиль: email и имя меняются, хеш пароля не раскрывается', async () => {
    loadStore();
    await store.registerUser('ivan', 'longpassword', 1, 'h1');
    const pub = await store.updateOwnProfile('ivan', { email: 'i@ex.com', displayName: 'Иван' });
    expect(pub).toMatchObject({ email: 'i@ex.com', displayName: 'Иван' });
    expect(JSON.stringify(pub)).not.toContain('password');
    await expect(store.updateOwnProfile('ivan', { email: 'bad' })).rejects.toMatchObject({ code: 'BAD_EMAIL' });
  });
});
