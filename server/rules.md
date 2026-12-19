# Инструкции для (serverApp)

- Используй Node.js (ES6+).
- Для асинхронных операций используй async/await.
- Отступы — 2 пробела.
- Кавычки — одинарные.
- Не используй var, только let и const.
- Для логирования используй встроенный logger.js.
- Не используй jQuery и DOM API.
- Все тесты должны быть на Jest.
- Не добавляй комментарии, если не требуется явно.
- Соблюдай модульную структуру: бизнес-логика — в services, классы — в classes.
- При изменении или написании кода, обновляй или создавай Unit-тесты для него.
- Переменные окружения загружай только через `services/env.js` (`require('./env')`), не вызывай `dotenv.config()` в других модулях.
- Используй `logger.js` вместо `console.*`. Не пиши в логи пароли и токены: сырые сообщения логируй через `redactMessage()` из `services/validate.js`.
- Перед коммитом прогоняй `npx jest` (пакетный менеджер — pnpm). Тесты работают во временном `DATA_DIR` (`tests/setup.js`) и не трогают реальные данные.
- Неиспользуемый код (функции, экспорты, зависимости, файлы) удаляй, а не оставляй «на будущее». Разовые диагностические скрипты держи в `tools/`, а не в `tests/`.

- **Версия проекта единая:** `version` в `server/package.json` и `client/package.json` всегда совпадает. При выпуске версия поднимается в обоих файлах одновременно (по semver: несовместимое изменение в любой части — мажорная), изменения описываются в `CHANGELOG.md` в корне репозитория.
- **Коммит в `main` = выпуск версии.** Каждое попадание изменений в `main` (коммит или слияние) сопровождается новой версией, одинаковой для клиента и сервера: в одном коммите поднимается `version` в `server/package.json` и `client/package.json` (одно и то же значение, даже если менялась только одна часть), добавляется раздел в `CHANGELOG.md` и ставится тег `vX.Y.Z`. Перед коммитом в `main` проверь: `grep '"version"' client/package.json server/package.json` — значения равны и больше предыдущего тега. Коммит в `main` с разными версиями или без поднятия версии не делай.

## Архитектура

- Сервер работает только через WebSocket: порт Dashboard (`WSD_PORT_IN`, 9202) и порт NodeRED (`WSR_PORT_IN`, 9200). HTTP-сервера (Express) нет — не добавляй его без необходимости.
- Флаги `NODERED_ENABLED`, `MODBUS_ENABLED`, `MODBUS_RTU_ENABLED`, `NOTIFICATION_ENABLED`, `SCENARIO_ENABLED` включают и выключают соответствующие потоки. Связка с NodeRED сейчас не используется, но сохраняется для будущих задач — не удаляй её.
- Modbus TCP — `services/modbusTCPBridge.js`, `classes/modBusTCPManager.js`; Modbus RTU (Master/Slave) — `modBus/`, `services/modbusRTUBridge.js`, описание — `docs/modbus-rtu.md`, проверка — `node tools/modbusRtuCheck.js` (нужен python3).
- Команды на устройства (уставки и системные значения от пользователя и от сценариев) идут **только** через `services/commandGateway.js`: проверка `checkSetpointValue`, передача в мосты Modbus TCP/RTU, запись в файл конфигурации. Не пиши в устройства и файлы уставок в обход шлюза.
- Уведомления по условиям (`notificationService`, `docs/notifications.md`), режимы (`modeService`, `docs/modes.md`), сценарии (`scenarioEngine` выполняет их на сервере, `docs/scenarios.md`) и свои названия параметров (`paramTitleService`, `docs/param-titles.md`) — серверные механизмы. При изменении протокола или формата файлов обновляй соответствующий документ в `docs/`.
- Не перенесены из homeAutomation и не добавляются без решения владельца: видео, Telegram, редактор устройств Node-RED (`devices.json`), управление пользователями через WebSocket.

## Безопасность и принятые решения

- **Порт NodeRED (`WSR_PORT_IN`, по умолчанию 9200) работает без авторизации — это принятое решение.** Канал считается доверенным: доступ к порту должен ограничиваться на уровне сети (firewall, локальная сеть, VPN). Не открывай этот порт в интернет. Данные из NodeRED всё равно проходят проверку `dID` и ключей (см. ниже).
- Для `get`/`post` от Dashboard поле `name` (dID) обязано совпадать с dID сессии — это проверяет `auth.checkMessageAccess`. Не обходи эту проверку в новых обработчиках.
- dID и имя конфигурации попадают в путь к файлу. Работай с файлами конфигураций только через `services/configStore.js` (`readFileSafely`, `updateConfig`): он проверяет dID и не даёт выйти за пределы `DATA_DIR`.
- Значения из payload, которые становятся именами свойств объектов (`room`, `param`, `item_name`, `value_name`, …), проверяй через `assertSafeKeys()` из `services/validate.js` (защита от prototype pollution).
- Изменение файла конфигурации выполняй через `configStore.updateConfig(dID, type, mutator)`: чтение, изменение и запись идут под блокировкой файла, кэш обновляется только после успешной записи.
- Значение уставки проверяй через `checkSetpointValue()` по `init.limits` конфигурации до записи в файл или устройство.
- Новый post-запрос от Dashboard: добавь `case` в `handlePost` (`services/messageHandlers.js`) и требуемый уровень в `REQUIRED_LEVEL` (`services/authConfig.js`; без записи действует `_default` = 1). Неизвестный запрос получает `UNKNOWN_REQUEST` и **не пересылается** в NodeRED — не возвращай «ok» по умолчанию.
- Служебные post-запросы, которые не должны уходить в NodeRED и другим клиентам, добавляй в `LOCAL_ONLY_POST` (сейчас `wsConnect`, `modes`, `scenarios`, `notification`, `paramTitles`).
- Управления пользователями через WebSocket нет. Пользователей создаёт и сбрасывает пароли только администратор скриптом `scripts/authAdmin.js`.

## Пароли

- Пароль по умолчанию в конфиге не задаётся: при первом запуске сервер генерирует случайный пароль и один раз выводит его в консоль.
- Новый пользователь (`registerUser`) и пользователь после сброса пароля (`setPassword`) получают `mustChangePassword: true`; заданный администратором пароль запоминается как пароль по умолчанию (`defaultPassword`). Пока флаг стоит, `auth.checkMessageAccess` отклоняет все запросы, кроме auth (`logout`, `refresh`, `changePassword`, `profile`, `resetOwnPassword`), с кодом `MUST_CHANGE_PASSWORD`. Не обходи эту проверку.
- Временный пароль можно оставить: `changePassword` с тем же паролем при `mustChangePassword` только снимает флаг. В остальных случаях новый пароль должен отличаться от текущего (`SAME_PASSWORD`). Минимальная длина — `AUTH_MIN_PASSWORD_LEN` (сообщается клиенту в `loginSuccess.passwordMinLength`).
- `resetOwnPassword` возвращает пользователю пароль по умолчанию (`NO_DEFAULT_PASSWORD`, если его нет) и завершает все его сессии.
- Пароли хранятся только как bcrypt-хеши в зашифрованном `users.enc`; хеширование и проверка — в отдельных потоках (`services/passwordHasher.js`).
