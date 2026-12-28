// src/tests/unit/climateFixtures.js
// Конфигурация объекта с кондиционером K1 — как её собирает сервер по карте Modbus (server/docs/climate.md).

export const MODE = [
  { value: 0, label: 'Авто' }, { value: 1, label: 'Обогрев' }, { value: 2, label: 'Осушение' },
  { value: 3, label: 'Вентиляция' }, { value: 4, label: 'Охлаждение' },
];
export const FAN = [{ value: 0, label: 'Авто' }, { value: 1, label: 'Низкая' }, { value: 2, label: 'Средняя' }, { value: 3, label: 'Высокая' }];

const point = (section, item, extra = {}) => ({ room: 'room01', section, item, writable: false, ...extra });

export const POINTS = {
  power: point('system', 'dStatus06', { writable: true, level: 3 }),
  mode: point('system', 'dMode07', { writable: true, level: 3, options: MODE }),
  fan: point('system', 'dFanSp08', { writable: true, level: 3, options: FAN }),
  setpoint: point('sensors', 'dCurSetpoint02', { writable: true, level: 1, min: 16, max: 30, step: 1 }),
  temp: point('sensors', 'dTemp01'),
  link: point('system', 'dConnect09'),
  auto: point('system', 'dAutoMng17', { writable: true, level: 3 }),
  errStatus: point('system', 'dErrStat11'),
  errCode: point('system', 'dErrCode12'),
};

// values — переопределение значений: { dMode07: 1, dConnect09: 0, … }
export function climateConfig(values = {}) {
  const v = {
    dStatus06: 1, dMode07: 4, dFanSp08: 2, dConnect09: 1, dAutoMng17: 0, dErrStat11: 0, dErrCode12: 0,
    dCurSetpoint02: 24, dTemp01: 26, ...values,
  };
  const entry = (item, type = 'num') => ({ value: v[item], type, lastUpdate: '24.12.2026, 10:00:00' });
  return {
    climate: { K1: { title: 'Кондиционер K1', room: 'room01', points: POINTS } },
    room01: {
      id: 1, title: 'Гостиная', group: 'Гостиная',
      sensors: { dTemp01: entry('dTemp01'), dCurSetpoint02: entry('dCurSetpoint02') },
      system: {
        dStatus06: entry('dStatus06', 'bool'), dMode07: entry('dMode07'), dFanSp08: entry('dFanSp08'),
        dConnect09: entry('dConnect09', 'bool'), dAutoMng17: entry('dAutoMng17', 'bool'),
        dErrStat11: entry('dErrStat11'), dErrCode12: entry('dErrCode12'),
      },
    },
  };
}
