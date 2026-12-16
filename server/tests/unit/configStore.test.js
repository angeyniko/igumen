// tests/unit/configStore.test.js
const fs = require('fs');
const path = require('path');
const {
  writeFileSafely,
  readFileSafely,
  updateConfig,
  resolveConfigPath,
  fileCache,
} = require('../../services/configStore');

const DATA_DIR = process.env.DATA_DIR;
const DID = 'test_did';

beforeEach(() => {
  fileCache.clear();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

describe('resolveConfigPath', () => {
  test('строит путь внутри DATA_DIR', () => {
    expect(resolveConfigPath(DID, 'config')).toBe(path.resolve(DATA_DIR, `${DID}.json`));
    expect(resolveConfigPath(DID, 'schedules')).toBe(path.resolve(DATA_DIR, `${DID}_schedules.json`));
  });

  test.each(['../package', '../../etc/passwd', 'a/b', '', '..', 'a b', '__proto__/x'])(
    'отклоняет недопустимый dID %p',
    (dID) => {
      expect(() => resolveConfigPath(dID, 'config')).toThrow(expect.objectContaining({ code: 'BAD_DID' }));
    }
  );

  test('отклоняет недопустимое имя конфигурации', () => {
    expect(() => resolveConfigPath(DID, '../x')).toThrow(expect.objectContaining({ code: 'BAD_CONFIG_NAME' }));
  });
});

describe('readFileSafely', () => {
  test('создаёт config по умолчанию с лимитами, если файла нет', async () => {
    const { data, filePath } = await readFileSafely(DID, 'config');
    expect(data.init.dID).toBe(DID);
    expect(data.init.limits.Default).toEqual({ low: 8, high: 36, step: 1 });
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8'))).toEqual(data);
  });

  test('создаёт пустой объект для schedules', async () => {
    const { data } = await readFileSafely(DID, 'schedules');
    expect(data).toEqual({});
  });

  test('отдаёт копию: изменение результата не меняет кэш', async () => {
    const first = await readFileSafely(DID, 'config');
    first.data.injected = true;
    const second = await readFileSafely(DID, 'config');
    expect(second.data.injected).toBeUndefined();
  });

  test('не читает файлы вне DATA_DIR', async () => {
    await expect(readFileSafely('../package', 'config')).rejects.toMatchObject({ code: 'BAD_DID' });
  });

  test('сохраняет копию повреждённого файла и создаёт файл по умолчанию', async () => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const filePath = path.join(DATA_DIR, `${DID}_statistics.json`);
    fs.writeFileSync(filePath, '{ broken');

    const { data } = await readFileSafely(DID, 'statistics');

    expect(data).toEqual({});
    const backups = fs.readdirSync(DATA_DIR).filter((f) => f.startsWith(`${DID}_statistics.json.corrupt-`));
    expect(backups).toHaveLength(1);
    expect(fs.readFileSync(path.join(DATA_DIR, backups[0]), 'utf8')).toBe('{ broken');
  });
});

describe('writeFileSafely', () => {
  test('пишет через временный файл и обновляет кэш', async () => {
    const filePath = resolveConfigPath(DID, 'config');
    await writeFileSafely(filePath, JSON.stringify({ a: 1 }));
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8'))).toEqual({ a: 1 });
    expect(fs.existsSync(`${filePath}.tmp`)).toBe(false);
    expect(fileCache.get(filePath)).toEqual({ a: 1 });
  });

  test('отклоняет путь вне DATA_DIR', async () => {
    await expect(writeFileSafely(path.join(DATA_DIR, '..', 'x.json'), '{}'))
      .rejects.toMatchObject({ code: 'BAD_PATH' });
  });

  test('не меняет кэш, если содержимое не JSON', async () => {
    const filePath = resolveConfigPath(DID, 'config');
    await expect(writeFileSafely(filePath, 'not json')).rejects.toThrow();
    expect(fileCache.has(filePath)).toBe(false);
  });
});

describe('updateConfig', () => {
  test('записывает изменения и возвращает новые данные', async () => {
    const { data, written } = await updateConfig(DID, 'schedules', (d) => { d.room1 = { p: [1] }; });
    expect(written).toBe(true);
    expect(data).toEqual({ room1: { p: [1] } });
    const again = await readFileSafely(DID, 'schedules');
    expect(again.data).toEqual({ room1: { p: [1] } });
  });

  test('при ошибке в mutator ничего не меняется ни на диске, ни в кэше', async () => {
    await updateConfig(DID, 'schedules', (d) => { d.keep = true; });
    await expect(updateConfig(DID, 'schedules', (d) => {
      d.lost = true;
      throw new Error('boom');
    })).rejects.toThrow('boom');
    const { data } = await readFileSafely(DID, 'schedules');
    expect(data).toEqual({ keep: true });
  });

  test('skipWrite оставляет файл без изменений', async () => {
    const res = await updateConfig(DID, 'schedules', (d) => {
      d.x = 1;
      return { skipWrite: true };
    });
    expect(res.written).toBe(false);
    expect((await readFileSafely(DID, 'schedules')).data).toEqual({});
  });

  test('параллельные изменения одного файла не теряются', async () => {
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        updateConfig(DID, 'statistics', async (d) => {
          await new Promise((r) => setTimeout(r, Math.random() * 5));
          d[`k${i}`] = i;
        })
      )
    );
    const { data } = await readFileSafely(DID, 'statistics');
    expect(Object.keys(data)).toHaveLength(20);
  });

  test('отклоняет неизвестный тип конфигурации', async () => {
    await expect(updateConfig(DID, 'users', () => {})).rejects.toMatchObject({ code: 'BAD_CONFIG_NAME' });
  });
});
