// jest.integration.config.js — интеграционные тесты связки клиент ↔ сервер (pnpm test:integration):
// настоящий store приложения работает с настоящим сервером (../server/serverapp.js запускается
// отдельным процессом, server/tests/helpers/testServer.js). Нужны установленные зависимости сервера.
// WebSocket — настоящий (jsdom), без MockWebSocket из модульных тестов.
const base = require('./jest.config.js');

module.exports = {
  ...base,
  collectCoverage: false,
  testMatch: ['<rootDir>/src/tests/integration/**/*.spec.js'],
  setupFilesAfterEnv: [],
  resetMocks: false,
  resetModules: false,
  testTimeout: 30000,
};
