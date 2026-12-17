// utils/savePeriod.js
// Периоды сохранения в минутах; 0 — «при отклонении». Месяц = 30 суток = 43200 мин.
const MINUTES_IN_HOUR = 60;
const MINUTES_IN_DAY = 1440;
const MINUTES_IN_WEEK = 10080;
const MINUTES_IN_MONTH = 43200;
export const SAVE_PERIODS = [0, 5, 15, 30, 60, 120, 180, 300, 720, MINUTES_IN_DAY, MINUTES_IN_WEEK, MINUTES_IN_MONTH];

// Число + слово в нужной форме: plural(2, ['час', 'часа', 'часов']) → '2 часа'
function plural(n, [one, few, many]) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} ${one}`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} ${few}`;
  return `${n} ${many}`;
}

// Подпись периода. Считается из минут, поэтому любое значение (в т.ч. старое
// 302400, сохранённое раньше как «1 месяц») подписывается правильно.
export function formatPeriodLabel(period) {
  if (period === 0) return 'При отклонении';
  if (!Number.isFinite(period) || period < 0) return '—';
  if (period % MINUTES_IN_MONTH === 0) return plural(period / MINUTES_IN_MONTH, ['месяц', 'месяца', 'месяцев']);
  if (period % MINUTES_IN_WEEK === 0) return plural(period / MINUTES_IN_WEEK, ['неделя', 'недели', 'недель']);
  if (period % MINUTES_IN_DAY === 0) return plural(period / MINUTES_IN_DAY, ['сутки', 'суток', 'суток']);
  if (period % MINUTES_IN_HOUR === 0) return plural(period / MINUTES_IN_HOUR, ['час', 'часа', 'часов']);
  return `${period} мин`;
}
