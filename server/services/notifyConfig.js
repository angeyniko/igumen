// services/notifyConfig.js
// Настройки уведомлений по условиям (notificationService, docs/notifications.md).
// conf.env загружается через ./env до чтения process.env.
'use strict';

require('./env');

const env = process.env;
const int = (v, d) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : d;
};
const bool = (v, d) => (v === undefined ? d : String(v).toLowerCase() === 'true');

module.exports = {
  // Служба уведомлений включена
  NOTIFICATION_ENABLED: bool(env.NOTIFICATION_ENABLED, true),
  // Как часто служба проверяет условия, мс (не чаще раза в секунду)
  NOTIFICATION_CHECK_INTERVAL_MS: Math.max(1000, int(env.NOTIFICATION_CHECK_INTERVAL_MS, 10 * 1000)),
  // Уведомлений на один dID
  NOTIFICATION_MAX_ITEMS: int(env.NOTIFICATION_MAX_ITEMS, 200),
};
