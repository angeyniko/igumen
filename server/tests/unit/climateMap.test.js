// tests/unit/climateMap.test.js
// Кондиционеры из карты Modbus: проверка полей тега, значения записи, уровня; описание для config.climate.
'use strict';

const cm = require('../../services/climateMap');

const MODE = [{ value: 0, label: 'Авто' }, { value: 1, label: 'Обогрев' }, { value: 4, label: 'Охлаждение' }];

describe('validateTagFields', () => {
  test('корректные поля и их отсутствие — без ошибки', () => {
    expect(cm.validateTagFields({})).toBeNull();
    expect(cm.validateTagFields({ climate: { unit: 'K1', role: 'mode' }, options: MODE, level: 3 })).toBeNull();
    expect(cm.validateTagFields({ min: 16, max: 30, step: 1 })).toBeNull();
  });

  test.each([
    [{ climate: { unit: 'K 1', role: 'mode' } }, 'climate.unit'],
    [{ climate: { unit: 'K1', role: 'speed' } }, 'climate.role'],
    [{ options: [] }, 'options'],
    [{ options: [{ value: '1', label: 'x' }] }, 'options'],
    [{ options: [{ value: 1, label: 'a' }, { value: 1, label: 'b' }] }, 'повторяется'],
    [{ min: '16' }, 'min'],
    [{ min: 30, max: 16 }, 'min больше max'],
    [{ step: 0 }, 'step'],
    [{ level: 4 }, 'level'],
  ])('%p → ошибка «%s»', (raw, text) => {
    expect(cm.validateTagFields(raw)).toEqual(expect.stringContaining(text));
  });
});

describe('checkWriteValue', () => {
  const mode = { item_name: 'dMode07', label: 'Режим', options: MODE };
  const sp = { item_name: 'dCurSetpoint02', label: 'Уставка', min: 16, max: 30, step: 1 };

  test('варианты: только значения из options; число строкой допускается', () => {
    expect(cm.checkWriteValue(mode, 4)).toEqual({ ok: true, value: 4 });
    expect(cm.checkWriteValue(mode, '1')).toEqual({ ok: true, value: 1 });
    expect(cm.checkWriteValue(mode, 2)).toMatchObject({ ok: false, code: 'BAD_OPTION', message: expect.stringContaining('«Режим»') });
    expect(cm.checkWriteValue(mode, true)).toMatchObject({ ok: false, code: 'BAD_VALUE' });
  });

  test('диапазон и шаг', () => {
    expect(cm.checkWriteValue(sp, 16)).toEqual({ ok: true, value: 16 });
    expect(cm.checkWriteValue(sp, 30)).toEqual({ ok: true, value: 30 });
    expect(cm.checkWriteValue(sp, 15)).toMatchObject({ ok: false, code: 'OUT_OF_RANGE' });
    expect(cm.checkWriteValue(sp, 31)).toMatchObject({ ok: false, code: 'OUT_OF_RANGE' });
    expect(cm.checkWriteValue(sp, 22.5)).toMatchObject({ ok: false, code: 'BAD_STEP' });
    expect(cm.checkWriteValue(sp, 'abc')).toMatchObject({ ok: false, code: 'BAD_VALUE' });
  });

  test('тег без ограничений: вкл/выкл и любое число', () => {
    expect(cm.checkWriteValue({ item_name: 'dStatus06' }, false)).toEqual({ ok: true, value: false });
    expect(cm.checkWriteValue({ item_name: 'sTemp01' }, 21.7)).toEqual({ ok: true, value: 21.7 });
  });
});

test('levelAllows: уровень тега (по умолчанию 1); команда сценария (null) не проверяется', () => {
  expect(cm.levelAllows({ level: 3 }, 2)).toBe(false);
  expect(cm.levelAllows({ level: 3 }, 3)).toBe(true);
  expect(cm.levelAllows({}, 1)).toBe(true);
  expect(cm.levelAllows({ level: 3 }, null)).toBe(true);
});

describe('buildClimate / requiredLevels', () => {
  const tag = (item_name, role, extra = {}) => ({
    dID: 'igumen', room: 'room01', request: 'system', item_name, writable: false, climate: { unit: 'K1', role }, ...extra,
  });
  const tags = [
    tag('dTemp01', 'temp', { request: 'sensors' }),
    tag('dStatus06', 'power', { writable: true, level: 3 }),
    tag('dMode07', 'mode', { writable: true, level: 3, options: MODE }),
    tag('dCurSetpoint02', 'setpoint', { request: 'sensors', writable: true, min: 16, max: 30, step: 1 }),
    tag('dConnect09', 'link', { writable: true }),
    tag('dAutoMng17', 'auto', { writable: true, level: 3 }),
    tag('dX', 'mode', { writable: true }),                 // вторая роль mode — пропускается
    { dID: 'igumen', room: 'room01', request: 'sensors', item_name: 'dTemp02' }, // не климат
    { ...tag('dStatus03', 'power', { writable: true, level: 3 }), room: 'room02', climate: { unit: 'K2', role: 'power' } },
  ];

  test('описание установок по dID: точки, варианты, диапазон, уровень записи', () => {
    const c = cm.buildClimate(tags, { K1: 'Кондиционер в гостиной' }).igumen;
    expect(Object.keys(c)).toEqual(['K1', 'K2']);
    expect(c.K1).toMatchObject({ title: 'Кондиционер в гостиной', room: 'room01' });
    expect(c.K2.title).toBe('Кондиционер K2');
    expect(c.K2.room).toBe('room02');
    expect(c.K1.points.temp).toEqual({ room: 'room01', section: 'sensors', item: 'dTemp01', writable: false });
    expect(c.K1.points.power).toEqual({ room: 'room01', section: 'system', item: 'dStatus06', writable: true, level: 3 });
    expect(c.K1.points.mode).toMatchObject({ item: 'dMode07', options: MODE, level: 3 });
    expect(c.K1.points.setpoint).toEqual({
      room: 'room01', section: 'sensors', item: 'dCurSetpoint02', writable: true, level: 1, min: 16, max: 30, step: 1,
    });
    expect(c.K1.points.auto).toEqual({ room: 'room01', section: 'system', item: 'dAutoMng17', writable: true, level: 3 });
    expect(c.K1.points.link.writable).toBe(false); // роль только для чтения, даже если тег записываемый
  });

  test('requiredLevels: точки записи с уровнем выше 1', () => {
    const c = cm.buildClimate(tags).igumen;
    expect(cm.requiredLevels(c)).toEqual({ 'room01|dStatus06': 3, 'room01|dMode07': 3, 'room01|dAutoMng17': 3, 'room02|dStatus03': 3 });
    expect(cm.requiredLevels(undefined)).toEqual({});
  });
});

test('modbusMap.json: автоуправление K1 и K2 — один регистр net_autoMng (16384), запись с уровня 3', () => {
  const map = require('../../modbusMap.json');
  const tags = (Array.isArray(map) ? map : Object.values(map).find(Array.isArray))
    .filter((t) => t.climate && t.climate.role === 'auto');
  expect(tags.map((t) => [t.climate.unit, t.address, t.writable, t.level]))
    .toEqual([['K1', 16384, true, 3], ['K2', 16384, true, 3]]);
});

test('modbusMap.json: общие настройки — управление с ПЛК, автоуправление, сезон пользователя, работа при аварии — запись с уровня 3', () => {
  const map = require('../../modbusMap.json');
  const tags = (Array.isArray(map) ? map : Object.values(map).find(Array.isArray))
    .filter((t) => t.room === 'common' && t.writable);
  expect(tags.map((t) => [t.item_name, t.address, t.level]).sort())
    .toEqual([['dAutoMng25', 16384, 3], ['dStatus01', 16420, 3], ['dStatus02', 16421, 3], ['dStatus19', 16385, 3]]);
});

test('buildControls: записываемые параметры, кроме точек кондиционера; requiredLevels учитывает их', () => {
  const tags = [
    { dID: 'igumen', room: 'common', request: 'system', item_name: 'dStatus01', writable: true, level: 3 },
    { dID: 'igumen', room: 'common', request: 'system', item_name: 'dStatus16', writable: false },
    { dID: 'igumen', room: 'room01', request: 'system', item_name: 'dMode07', writable: true, level: 3, climate: { unit: 'K1', role: 'mode' } },
    { dID: 'igumen', room: 'room01', request: 'system', item_name: 'aRelay01', writable: true },
  ];
  const controls = cm.buildControls(tags);
  expect(controls).toEqual({ igumen: { 'common|system|dStatus01': { level: 3 }, 'room01|system|aRelay01': { level: 1 } } });
  expect(cm.requiredLevels({}, controls.igumen)).toEqual({ 'common|dStatus01': 3 });
});
