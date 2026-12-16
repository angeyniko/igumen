// src/tests/unit/savePeriod.spec.js
import { SAVE_PERIODS, formatPeriodLabel } from '@/utils/savePeriod';

describe('savePeriod', () => {
  test('последний период — месяц (30 суток = 43200 мин)', () => {
    expect(SAVE_PERIODS[SAVE_PERIODS.length - 1]).toBe(43200);
  });

  test.each([
    [0, 'При отклонении'],
    [5, '5 мин'],
    [60, '1 час'],
    [120, '2 часа'],
    [300, '5 часов'],
    [720, '12 часов'],
    [1440, '1 сутки'],
    [2880, '2 суток'],
    [10080, '1 неделя'],
    [43200, '1 месяц'],
    [302400, '7 месяцев'],
    [90, '90 мин'],
    [-1, '—'],
    [undefined, '—'],
  ])('formatPeriodLabel(%p) === %p', (input, expected) => {
    expect(formatPeriodLabel(input)).toBe(expected);
  });
});
