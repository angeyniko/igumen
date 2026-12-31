// tests/unit/paramLabels.test.js
// Подписи параметров по умолчанию (services/paramLabels.js): создание файла из образца, проверка записей,
// перечитывание после правки; образец в репозитории — корректный.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createParamLabels, normalize, EXAMPLE } = require('../../services/paramLabels.js');

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'labels-'));
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  jest.restoreAllMocks();
});

const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data));

test('нет рабочего файла — создаётся из образца и читается', () => {
  const file = path.join(dir, 'paramLabels.json');
  const example = path.join(dir, 'example.json');
  write(example, { 'common|system|dStatus01': { title: 'Управление с ПЛК', values: { 0: 'Выключено', 1: 'Включено' } } });
  const labels = createParamLabels({ file, example }).get();
  expect(fs.existsSync(file)).toBe(true);
  expect(labels).toEqual({ 'common|system|dStatus01': { title: 'Управление с ПЛК', values: { 0: 'Выключено', 1: 'Включено' } } });
});

test('нет ни файла, ни образца — пусто', () => {
  expect(createParamLabels({ file: path.join(dir, 'a.json'), example: path.join(dir, 'b.json') }).get()).toEqual({});
});

test('файл перечитывается после правки; ошибка JSON — подписи не применяются', () => {
  const file = path.join(dir, 'paramLabels.json');
  const labels = createParamLabels({ file, example: path.join(dir, 'none.json') });
  write(file, { 'room01|system|dStatus23': { title: 'Последнее изменение K1' } });
  expect(labels.get()['room01|system|dStatus23'].title).toBe('Последнее изменение K1');
  write(file, { 'room01|system|dStatus23': { title: 'Кто менял' } });
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5000)); // другое время изменения
  expect(labels.get()['room01|system|dStatus23'].title).toBe('Кто менял');
  fs.writeFileSync(file, '{ нет');
  fs.utimesSync(file, new Date(), new Date(Date.now() + 10000));
  expect(labels.get()).toEqual({});
});

test('проверка записей: неверные ключи и подписи пропускаются, служебные поля — без сообщений', () => {
  expect(normalize({
    _comment: 'x',
    'common|system|dStatus01': { title: '  Управление с ПЛК ', values: { 1: 'Вкл', x: 'нет', 2: '' } },
    'common|evil|dStatus01': { title: 'раздел' },
    'room01|system|a.b': { title: 'ключ' },
    'room01|system|dStatus23': 'не объект',
    'room01|system|dStatus24': { title: '', values: {} },
  })).toEqual({ 'common|system|dStatus01': { title: 'Управление с ПЛК', values: { 1: 'Вкл' } } });
  expect(normalize([])).toEqual({});
});

test('образец server/paramLabels.example.json — корректный: все записи проходят проверку', () => {
  const raw = JSON.parse(fs.readFileSync(EXAMPLE, 'utf8'));
  const entries = Object.keys(raw).filter((k) => !k.startsWith('_'));
  expect(Object.keys(normalize(raw))).toEqual(entries);
});
