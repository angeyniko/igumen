# Igumen

Система диспетчеризации объекта (дом, котельная, производство): веб-приложение показывает значения
датчиков и состояние оборудования, позволяет менять уставки, вести расписания и аналитику, получать
уведомления по условиям и автоматизировать работу сценариями. Данные приходят с контроллеров по
Modbus TCP / RTU или из NodeRED.

**Текущая версия: 3.2.0** (28.12.2026). История изменений — [CHANGELOG.md](CHANGELOG.md).

## Состав

| Часть | Папка | Технологии | Правила |
|---|---|---|---|
| Клиент (веб-приложение) | [client/](client/) | Vue 3 (Options API), Vuex 4, Vue Router 4, Vue CLI | [client/claud_rules.md](client/claud_rules.md) |
| Сервер | [server/](server/) | Node.js, `ws` (только WebSocket), `modbus-serial`, JWT, bcrypt | [server/rules.md](server/rules.md) |

```
Контроллеры ──Modbus TCP/RTU──▶ ┌────────────┐ ◀──WebSocket 9202 (JWT)──▶ Веб-приложение (client)
NodeRED ──────WebSocket 9200──▶ │   Сервер   │
                                │ (server)   │ ──▶ <DATA_DIR>/<dID>*.json — конфигурации, уведомления,
                                └────────────┘     режимы, сценарии, журнал ошибок приложения
```

Каждый пользователь привязан к объекту (`dID`) и видит только его данные. Уровни доступа:
1 — просмотр, режимы (просмотр), профиль; 2 — расписания, аналитика, уведомления, сценарии,
переключение режимов; 3 — администратор (свои названия параметров).

## Возможности

- **Главный экран** — плашки значений по комнатам и группам, изменение уставок с проверкой
  допустимого диапазона на сервере, обновление в реальном времени во всех окнах объекта.
- **Modbus TCP и Modbus RTU** (Master и Slave) — опрос устройств, команды, значения для внешнего
  контроллера ([server/docs/modbus-rtu.md](server/docs/modbus-rtu.md)).
- **Кондиционеры** — панель кондиционера: включение, режим, скорость вентилятора и уставка наравне
  с пультом и меню ПЛК; блокировка при потере связи и автоуправлении ПЛК; питание, режим и скорость —
  с уровня доступа 3 ([server/docs/climate.md](server/docs/climate.md)).
- **Уведомления по условиям** — настраиваются нажатием на иконку плашки: порог, интервалы времени,
  периоды, режимы; окно непрочитанных уведомлений ([server/docs/notifications.md](server/docs/notifications.md)).
- **Режимы работы** — «Все дома», «Охрана», «Эко», «Норма» ([server/docs/modes.md](server/docs/modes.md)).
- **Сценарии** — выполняет сервер: условия по значениям, времени и режимам; команды, переключение
  режимов, оповещения; журнал движка ([server/docs/scenarios.md](server/docs/scenarios.md)).
- **Свои названия параметров** ([server/docs/param-titles.md](server/docs/param-titles.md)).
- **Расписания и аналитика** по параметрам.
- **Профиль и настройки** — смена и сброс своего пароля, тема фона, режим устройства, версии
  приложения и сервера.
- **Журнал ошибок приложения** — ошибки из браузера пользователей сервер пишет в файл
  (`<DATA_DIR>/logs/client.log`) раз в 5 минут.

Не входят в проект: видеонаблюдение, Telegram, редактор устройств NodeRED, управление пользователями
из интерфейса (пользователей заводит администратор скриптом). Связка с NodeRED сохранена, но сейчас
не используется.

## Версии

Версия клиента и сервера **всегда одинаковая** (`version` в `client/package.json` и `server/package.json`).
Каждое попадание изменений в `main` — новая версия: оба `package.json`, раздел в `CHANGELOG.md`,
тег `vX.Y.Z` и обновлённый этот README (раздел «Версии» и, если менялось, остальные разделы).

| Версия | Дата | Главное |
|---|---|---|
| 3.2.0 | 28.12.2026 | Управление кондиционерами Mitsubishi FDUM50V из приложения (питание, режим, скорость, уставка; права и проверки на сервере); питание, режим и скорость на «Панели управления»; тёмная тема по умолчанию; строка режимов убрана; инструкция по разделам карты Orange Pi |
| 3.1.0 | 22.12.2026 | Журнал ошибок приложения на сервере; интеграционные тесты клиент ⇄ сервер ⇄ Modbus TCP; исправлены устаревшие значения в новых окнах, потеря значений при остановке, 15-секундное ожидание при отказе в правах; README |
| 3.0.0 | 22.12.2026 | Перенос функций из homeAutomation: Modbus RTU, уведомления по условиям, режимы, сценарии на сервере, свои названия, обновлённый интерфейс; новая политика паролей |
| 2.0.0 | 17.12.2026 | Ревизия: исправлены уязвимости и ошибки логики, удалён HTTP-сервер и неиспользуемый код, единая версия клиента и сервера |
| до 2.0.0 | — | Клиент 0.1.1, сервер 1.0.0 (версии вели раздельно) |

Изменения после последней версии — раздел «Не выпущено» в [CHANGELOG.md](CHANGELOG.md).
Номер версии сервера приложение показывает на странице «Настройки» (приходит при входе в `loginSuccess`).

## Требования

- Node.js (проверено на версии 24), pnpm.
- Для проверки Modbus RTU без оборудования — python3 (`server/tools/ptyPair.py`).

## Установка и запуск

### Сервер

```bash
cd server
pnpm install
cp conf_example conf.env        # настроить: JWT_SECRET (≥ 32 символов), порты, DATA_DIR, Modbus…
node scripts/authAdmin.js createUser <логин> <пароль> <уровень 1-3> <dID>
pnpm start                      # nodemon serverapp.js
```

При первом входе пользователь задаёт свой пароль или оставляет выданный. Другие команды
администратора: `node scripts/authAdmin.js` (`list`, `setPassword`, `resetPassword`, `setLevel`,
`disable`/`enable`, `deleteUser`, …). Если пользователей нет, сервер при первом запуске создаёт
одного и выводит его временный пароль в консоль.

Порты: 9202 — приложение (WebSocket, вход по JWT), 9200 — NodeRED (**без авторизации**: открывать
только в доверенной сети). Modbus RTU включается `MODBUS_RTU_ENABLED=true` и файлом
`modBus/modbusConf.json` (шаблон — `modBus/modbusConf.example.json`).

### Клиент

```bash
cd client
pnpm install
cp example.env .env.local       # VUE_APP_EXP / VUE_APP_PORT — адрес сервера
pnpm serve                      # разработка
pnpm build                      # сборка в client/dist (приложение открывается по пути /app/)
```

## Тесты

| Что | Команда | Где |
|---|---|---|
| Сервер: модульные и интеграционные | `cd server && pnpm test` | `server/tests/unit`, `server/tests/modbusRTU`, `server/tests/integration` |
| Клиент: модульные | `cd client && pnpm test` | `client/src/tests/unit` |
| **Связка клиент ↔ сервер** | `cd client && pnpm test:integration` | `client/src/tests/integration` |
| Проверка стиля клиента | `cd client && pnpm lint` | |
| Modbus RTU на виртуальном порту | `cd server && node tools/modbusRtuCheck.js` | нужен python3 |

Интеграционные тесты связки запускают настоящий сервер отдельным процессом на свободных портах
во временном каталоге (`server/tests/helpers/testServer.js`):
`server/tests/integration/dashboard.integration.js` проверяет протокол WebSocket целиком,
`client/src/tests/integration/clientServer.spec.js` — что настоящий store приложения работает с этим
сервером. Обмен с устройствами Modbus TCP проверяется так же, с эмулятором устройства
(`server/tests/helpers/modbusSlaveMock.js`): `server/tests/integration/modbusDashboard.integration.js`
(устройство ⇄ сервер ⇄ протокол приложения) и `client/src/tests/integration/modbusClientServer.spec.js`
(устройство ⇄ сервер ⇄ store приложения), кондиционер — `server/tests/integration/climate.integration.js`
и `client/src/tests/integration/climateClientServer.spec.js`. Для клиентских интеграционных тестов нужны
установленные зависимости сервера.

## Документация

- [CHANGELOG.md](CHANGELOG.md) — история версий.
- [client/claud_rules.md](client/claud_rules.md) — архитектура клиента и правила изменений.
- [server/rules.md](server/rules.md) — правила сервера.
- [server/docs/](server/docs/) — уведомления, сценарии, режимы, свои названия, кондиционеры, Modbus RTU.
- [docs/orangepi-sd-card.md](docs/orangepi-sd-card.md) — Orange Pi: разделы карты памяти (`/serve`), проверка на ошибки, восстановление.
- [server/conf_example](server/conf_example), [client/example.env](client/example.env) — все настройки с пояснениями.
