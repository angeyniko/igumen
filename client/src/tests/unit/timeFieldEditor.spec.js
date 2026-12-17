// src/tests/unit/timeFieldEditor.spec.js
import {
  TIME_LIMITS,
  parseTimeString,
  buildTimeString,
  applyTimePart,
  extractTimePart,
  getTimeLimits,
} from '@/utils/timeFieldEditor';

describe('timeFieldEditor', () => {
  describe('TIME_LIMITS', () => {
    test('содержит корректные лимиты для hours', () => {
      expect(TIME_LIMITS.hours).toEqual({ min: 0, max: 23, step: 1 });
    });
    test('содержит корректные лимиты для minutes', () => {
      expect(TIME_LIMITS.minutes).toEqual({ min: 0, max: 59, step: 1 });
    });
  });

  describe('parseTimeString', () => {
    test.each([
      ['14:30', { hours: 14, minutes: 30 }],
      ['00:00', { hours: 0, minutes: 0 }],
      ['23:59', { hours: 23, minutes: 59 }],
      ['24:00', { hours: 23, minutes: 0 }],
      ['99:99', { hours: 23, minutes: 59 }],
      ['-1:10', { hours: 0, minutes: 10 }],
      ['10:-5', { hours: 10, minutes: 0 }],
      ['', { hours: 0, minutes: 0 }],
      [null, { hours: 0, minutes: 0 }],
      [undefined, { hours: 0, minutes: 0 }],
      ['invalid', { hours: 0, minutes: 0 }],
    ])('parseTimeString("%s") возвращает %j', (input, expected) => {
      expect(parseTimeString(input)).toEqual(expected);
    });
  });

  describe('buildTimeString', () => {
    test.each([
      [14, 30, '14:30'],
      [0, 0, '00:00'],
      [23, 59, '23:59'],
      [24, 0, '23:00'],
      [-1, 10, '00:10'],
      [10, 70, '10:59'],
      [10, -5, '10:00'],
    ])('buildTimeString(%i, %i) → "%s"', (hours, minutes, expected) => {
      expect(buildTimeString(hours, minutes)).toBe(expected);
    });
  });

  describe('applyTimePart', () => {
    const current = '10:30';

    test('изменяет часы', () => {
      expect(applyTimePart(current, 'hours', 14)).toBe('14:30');
      expect(applyTimePart(current, 'hours', 24)).toBe('23:30');
      expect(applyTimePart(current, 'hours', -1)).toBe('00:30');
    });

    test('изменяет минуты', () => {
      expect(applyTimePart(current, 'minutes', 45)).toBe('10:45');
      expect(applyTimePart(current, 'minutes', 70)).toBe('10:59');
      expect(applyTimePart(current, 'minutes', -5)).toBe('10:00');
    });

    test('возвращает исходную строку при неизвестном поле', () => {
      expect(applyTimePart(current, 'seconds', 30)).toBe(current);
    });
  });

  describe('extractTimePart', () => {
    const time = '14:30';

    test('извлекает часы', () => {
      expect(extractTimePart(time, 'hours')).toBe(14);
    });
    test('извлекает минуты', () => {
      expect(extractTimePart(time, 'minutes')).toBe(30);
    });
  });

  describe('getTimeLimits', () => {
    test('возвращает лимиты для hours', () => {
      expect(getTimeLimits('hours')).toEqual({ limLow: 0, limHigh: 23, limStep: 1 });
    });
    test('возвращает лимиты для minutes', () => {
      expect(getTimeLimits('minutes')).toEqual({ limLow: 0, limHigh: 59, limStep: 1 });
    });
    test('возвращает лимиты hours по умолчанию для неизвестного поля', () => {
      expect(getTimeLimits('seconds')).toEqual({ limLow: 0, limHigh: 23, limStep: 1 });
    });
  });
});
