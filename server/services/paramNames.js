// services/paramNames.js
// Стандартные названия параметров по ключу точки (dTemp01 → «Температура»).
// Те же, что в клиенте (client/src/store/modules/sortParams.js: SENSOR_TITLES). Меняете там — меняйте и здесь.
// Нужны службам сервера, когда своё название параметра сбрасывается (paramTitleService).
'use strict';

const TITLES = {
  dHum: 'Влажность',
  dTemp: 'Температура',
  dPress: 'Давление',
  dPower: 'Потребление',
  dMove: 'Движение',
  dFire: 'Возгорания',
  dLeak: 'Утечки',
  aLamp: 'Освещение',
  aFan: 'Вентиляция',
  aPump: 'Насос',
  aValve: 'Клапан',
  aRelay: 'Реле',
  dFrequency: 'Частота',
  dVoltage: 'Напряжение',
  dEnergy: 'Потребление',
  'dСurrent': 'Ток', // кириллическая «С» — как в ключах сервера
  aActuator: 'Актуатор',
  aSwitch: 'Переключатель',
  sSwitch: 'Переключатель',
  aController: 'Контроллер',
  dBat: 'Батарея',
  sTemp: 'Уставка температуры',
  sHum: 'Уставка влажности',
  sActuator: 'Уставка актуатор',
  dCurSetpoint: 'Уставка Термостата',
  dStatus: 'Статус',
  dMode: 'Режим',
  dFanSp: 'Скорость вентилятора',
  dConnect: 'Подключение',
  dErrStat: 'Ошибка',
  dErrCode: 'Код ошибки',
  dSeason: 'Сезон',
  sSeason: 'Сезон пользователя',
  dPidStatus: 'Статус ПИД',
};

const baseKey = (key) => String(key || '').replace(/\d+$/, ''); // dTemp01 → dTemp

// Название параметра: своё (meta.title) → стандартное → сам ключ
function paramTitle(key, meta) {
  return meta?.title || TITLES[baseKey(key)] || key;
}

module.exports = { TITLES, paramTitle };
