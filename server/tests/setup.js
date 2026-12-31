// tests/setup.js
// Тестовое окружение. Переменные задаются до загрузки модулей,
// services/env.js (dotenv) их не перезаписывает.
const os = require('os');
const path = require('path');

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = process.env.TEST_LOG_LEVEL || 'silent';
process.env.JWT_SECRET = 'test-secret-key-for-jwt-0123456789abcdef';
process.env.CONF_ENV_FILE = path.join(__dirname, 'nonexistent.env');
process.env.DATA_DIR = path.join(os.tmpdir(), `igumen-test-${process.pid}-${Date.now()}`);
process.env.USERS_FILE = path.join(process.env.DATA_DIR, 'users.enc');
process.env.AUTH_KEY_FILE = path.join(process.env.DATA_DIR, 'auth.key');
process.env.AUTH_BCRYPT_ROUNDS = '4';
// Подписи параметров: рабочий файл — во временном каталоге (создаётся из образца), не в репозитории
process.env.PARAM_LABELS_FILE = path.join(process.env.DATA_DIR, 'paramLabels.json');

jest.setTimeout(20000);

afterAll(() => {
  require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
});
