// tests/helpers/testServer.js — настоящий сервер (serverapp.js) в отдельном процессе для интеграционных тестов
// связки клиент ↔ сервер. Используется тестами сервера (tests/integration/*.integration.js) и клиента
// (client/src/tests/integration/*.spec.js).
//
//   const srv = await startTestServer({ users, configs, env });
//   srv.url / srv.redUrl — WebSocket Dashboard (Vue) и NodeRED; srv.dataDir — временный DATA_DIR
//   await srv.stop()     — SIGTERM (сервер штатно завершает работу: пишет буферы на диск), ждёт выхода
//   srv.cleanup()        — удалить временный каталог
//
// Порты свободные (выбираются случайно), Modbus TCP/RTU выключены, NodeRED включён (через его порт тест
// присылает значения датчиков, как это делает NodeRED), таймеры уведомлений и сценариев — 1 с. Очередь значений
// на диск разбирается как в работе — раз в 15 с: данные должны быть актуальны и до её разбора.
// Пользователи заводятся tests/helpers/seedUsers.js, конфигурации <dID>.json кладутся в DATA_DIR до старта.
'use strict';

const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const SERVER_DIR = path.resolve(__dirname, '..', '..');
const START_TIMEOUT_MS = 15000;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function canConnect(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
  });
}

async function startTestServer({ users = [], configs = {}, files = {}, env = {} } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'igumen-it-'));
  const [dashPort, redPort] = [await freePort(), await freePort()];

  const serverEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: 'test',
    CONF_ENV_FILE: path.join(dataDir, 'none.env'),
    DATA_DIR: dataDir,
    USERS_FILE: path.join(dataDir, 'users.enc'),
    AUTH_KEY_FILE: path.join(dataDir, 'auth.key'),
    JWT_SECRET: 'integration-test-secret-0123456789abcdef',
    AUTH_BCRYPT_ROUNDS: '4',
    DEFAULT_USER_PASSWORD: 'bootstrap-pass-1',
    LOG_LEVEL: process.env.TEST_LOG_LEVEL || 'silent',
    WSD_PORT_IN: String(dashPort),
    WSR_PORT_IN: String(redPort),
    NODERED_ENABLED: 'true',
    MODBUS_ENABLED: 'false',
    MODBUS_RTU_ENABLED: 'false',
    NOTIFICATION_ENABLED: 'true',
    NOTIFICATION_CHECK_INTERVAL_MS: '1000',
    SCENARIO_ENABLED: 'true',
    SCENARIO_TICK_MS: '1000',
    ...env,
  };

  for (const [dID, data] of Object.entries(configs)) {
    fs.writeFileSync(path.join(dataDir, `${dID}.json`), JSON.stringify(data, null, 2));
  }
  for (const [name, data] of Object.entries(files)) {
    fs.writeFileSync(path.join(dataDir, name), typeof data === 'string' ? data : JSON.stringify(data, null, 2));
  }

  execFileSync(process.execPath, [path.join(__dirname, 'seedUsers.js'), JSON.stringify(users)], {
    cwd: SERVER_DIR, env: serverEnv, stdio: ['ignore', 'ignore', 'pipe'],
  });

  let output = '';
  const child = spawn(process.execPath, ['serverapp.js'], { cwd: SERVER_DIR, env: serverEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  let isExited = false;
  exited.then(() => { isExited = true; });

  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!(await canConnect(dashPort))) {
    if (isExited) throw new Error(`Сервер завершился при запуске:\n${output}`);
    if (Date.now() > deadline) {
      child.kill('SIGKILL');
      throw new Error(`Сервер не запустился за ${START_TIMEOUT_MS} мс:\n${output}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }

  return {
    url: `ws://127.0.0.1:${dashPort}`,
    redUrl: `ws://127.0.0.1:${redPort}`,
    dashPort,
    redPort,
    dataDir,
    output: () => output,
    readJson: (name) => {
      const file = path.join(dataDir, name);
      return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    },
    async stop(signal = 'SIGTERM') {
      if (!isExited) child.kill(signal);
      return exited;
    },
    cleanup() {
      if (!isExited) child.kill('SIGKILL');
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

module.exports = { startTestServer, SERVER_DIR };
