// tests/helpers/seedUsers.js — заводит пользователей для интеграционных тестов (отдельный процесс).
//   node tests/helpers/seedUsers.js '<JSON: [{ username, password, level, dID, temporary? }]>'
// Пользователь создаётся так же, как scripts/authAdmin.js createUser (временный пароль). Без temporary
// пароль сразу «оставляется» (changePassword тем же паролем) — пользователь входит без смены пароля.
// Окружение (DATA_DIR, USERS_FILE, AUTH_KEY_FILE, …) задаёт tests/helpers/testServer.js.
'use strict';

require('../../services/env');
const userStore = require('../../services/userStore');

async function main() {
  const users = JSON.parse(process.argv[2] || '[]');
  for (const u of users) {
    await userStore.registerUser(u.username, u.password, u.level, u.dID, u.dID);
    if (!u.temporary) await userStore.changePassword(u.username, u.password, u.password);
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    process.stderr.write(`[seedUsers] ${e.message}\n`);
    process.exit(1);
  });
