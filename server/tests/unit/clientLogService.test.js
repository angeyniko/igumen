// tests/unit/clientLogService.test.js
// Журнал ошибок приложения: буфер в памяти, запись по flush/stop, лимиты, ротация, протокол.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createClientLog } = require('../../services/clientLogService');
const cfg = require('../../services/authConfig');
const { LOCAL_ONLY_POST } = require('../../services/messageHandlers');

const session = { username: 'ivan', dID: 'igumen' };
const NOW = new Date(Date.UTC(2026, 11, 22, 9, 0, 0));

let dir;
let file;

const readLines = () => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const make = (opts = {}) => createClientLog({
  filePath: file, flushMs: 300000, maxBytes: 1024 * 1024, now: () => NOW, ...opts,
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clientlog-'));
  file = path.join(dir, 'logs', 'client.log');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('clientLogService', () => {
  test('копит в памяти и пишет на диск только по flush', async () => {
    const log = make();
    expect(log.add('c1', session, { message: 'boom', source: 'vue', route: '/', version: '3.0.0' })).toBe(true);
    expect(log.pending()).toBe(1);
    expect(fs.existsSync(file)).toBe(false);

    expect(await log.flush()).toBe(1);
    expect(log.pending()).toBe(0);
    expect(readLines()).toEqual([{
      time: NOW.toISOString(), level: 'error', user: 'ivan', dID: 'igumen',
      source: 'vue', route: '/', version: '3.0.0', message: 'boom',
    }]);
  });

  test('дописывает в конец файла, пустой flush файл не трогает', async () => {
    const log = make();
    log.add('c1', session, { message: 'one' });
    await log.flush();
    expect(await log.flush()).toBe(0);
    log.add('c1', session, { message: 'two' });
    await log.flush();
    expect(readLines().map((e) => e.message)).toEqual(['one', 'two']);
  });

  test('чистит поля: управляющие символы, длина, неизвестные level/source', async () => {
    const log = make();
    log.add('c1', session, { message: `a\nb\u0000${'x'.repeat(2000)}`, level: 'fatal', source: 'evil', route: 5 });
    expect(log.add('c1', session, { message: '   ' })).toBe(false);
    await log.flush();
    const [e] = readLines();
    expect(e.message.startsWith('a b ')).toBe(true);
    expect(e.message.length).toBe(1001);
    expect(e.level).toBe('error');
    expect(e.source).toBe('other');
    expect(e.route).toBe('5');
  });

  test('лимит на соединение за период: лишнее считается в dropped', async () => {
    const log = make({ maxPerSession: 2 });
    for (let i = 0; i < 5; i += 1) log.add('c1', session, { message: `m${i}` });
    log.add('c2', session, { message: 'other' });
    await log.flush();
    const lines = readLines();
    expect(lines.filter((e) => e.message).map((e) => e.message)).toEqual(['m0', 'm1', 'other']);
    expect(lines[lines.length - 1]).toEqual({ time: NOW.toISOString(), dropped: 3 });
    // новый период — счётчик сброшен
    expect(log.add('c1', session, { message: 'again' })).toBe(true);
  });

  test('лимит буфера', () => {
    const log = make({ maxBuffer: 2, maxPerSession: 10 });
    expect(log.add('c1', session, { message: '1' })).toBe(true);
    expect(log.add('c1', session, { message: '2' })).toBe(true);
    expect(log.add('c1', session, { message: '3' })).toBe(false);
    expect(log.pending()).toBe(2);
  });

  test('ротация: большой файл переименовывается в .1', async () => {
    const log = make({ maxBytes: 10 });
    log.add('c1', session, { message: 'first' });
    await log.flush();
    log.add('c1', session, { message: 'second' });
    await log.flush();
    expect(readLines().map((e) => e.message)).toEqual(['second']);
    expect(fs.readFileSync(`${file}.1`, 'utf8')).toContain('first');
  });

  test('ошибка записи: записи возвращаются в буфер', async () => {
    const fsp = {
      mkdir: jest.fn(async () => {}),
      stat: jest.fn(async () => { throw Object.assign(new Error('no'), { code: 'ENOENT' }); }),
      rm: jest.fn(),
      rename: jest.fn(),
      appendFile: jest.fn(async () => { throw new Error('disk full'); }),
    };
    const log = make({ fsp });
    log.add('c1', session, { message: 'keep' });
    expect(await log.flush()).toBe(0);
    expect(log.pending()).toBe(1);
  });

  test('stop пишет сразу и останавливает таймер; start по таймеру', async () => {
    jest.useFakeTimers();
    try {
      const log = make({ flushMs: 1000 });
      log.start();
      log.add('c1', session, { message: 'tick' });
      jest.advanceTimersByTime(1000);
      jest.useRealTimers();
      await log.stop();
      expect(readLines().map((e) => e.message)).toEqual(['tick']);
      log.add('c1', session, { message: 'late' });
      await log.stop();
      expect(readLines().map((e) => e.message)).toEqual(['tick', 'late']);
    } finally {
      jest.useRealTimers();
    }
  });

  test('протокол: уровень 1, не пересылается в NodeRED', () => {
    expect(cfg.REQUIRED_LEVEL.post.clientLog).toBe(1);
    expect(LOCAL_ONLY_POST.has('clientLog')).toBe(true);
  });
});
