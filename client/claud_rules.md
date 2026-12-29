# ПРАВИЛА РАБОТЫ С ПРОЕКТОМ SmartHome / ManufactAutomation

> Документ описывает **текущую** архитектуру проекта и обязательные правила изменений.
> **Цель**: улучшение, оптимизация и новый функционал — без нарушения существующей архитектуры.
>
> Ревизия: 19.12.2026 (перенос функций из homeAutomation, версия 3.0.0). Сверено с кодом: `main.js`, `App.vue`, `router/routes.js`,
> все модули `store/`, `utils/`, компоненты `components/*` (список в п. 2.2), `assets/mainStyle.css`.
> Правила серверной части — `server/rules.md`; подробные описания механизмов — `server/docs/`
> (`notifications.md`, `scenarios.md`, `modes.md`, `param-titles.md`, `modbus-rtu.md`).
> Раздел **16** — расхождения и вопросы, требующие решения (сейчас открытых нет).

---

## 1. СТЕК И ВЕРСИИ

| Слой | Технология |
|------|-----------|
| Frontend framework | Vue 3 (Options API) |
| Сборка | Vue CLI (переменные окружения `VUE_APP_*`, алиас `@` = `src`) |
| State management | Vuex 4 (namespaced modules) |
| Router | Vue Router 4 (`createWebHistory('/app/')`) |
| Backend | Node.js + `ws` (только WebSocket, HTTP-маршрутов нет) — см. `server/rules.md` |
| Real-time | WebSocket (нативный API), JWT-авторизация поверх WS |
| Стили | Один глобальный файл `src/assets/mainStyle.css` (п. 15) |
| Стиль компонентов | Options API — **не переводить на Composition API** |

**Версия проекта единая:** `version` в `client/package.json` и `server/package.json` всегда совпадает.
При выпуске версия поднимается в обоих файлах одновременно (semver: несовместимое изменение в любой части — мажорная),
изменения описываются в `CHANGELOG.md` в корне репозитория.

**Коммит в `main` = выпуск версии.** Каждое попадание изменений в `main` (коммит или слияние) сопровождается новой версией,
одинаковой для клиента и сервера: в одном коммите поднимается `version` в `client/package.json` и `server/package.json`
(одно и то же значение, даже если менялась только одна часть), добавляется раздел в `CHANGELOG.md` и ставится тег `vX.Y.Z`.
Перед коммитом в `main` проверить: `grep '"version"' client/package.json server/package.json` — значения равны и больше
предыдущего тега. Коммит в `main` с разными версиями или без поднятия версии **не делать**.

**README.md в корне** — описание проекта для людей: состав, возможности, версии, установка, запуск, тесты.
При каждом выпуске версии (коммит в `main`) обновить в нём текущую версию и таблицу «Версии»; при изменении
возможностей, состава, требований, команд запуска или тестов, переменных окружения — соответствующие разделы
(в том же коммите, что и само изменение). `client/README.md` и `server/README.md` только ссылаются на корневой.

### 1.1 Переменные окружения

| Переменная | Назначение | По умолчанию |
|-----------|-----------|--------------|
| `VUE_APP_EXP` | Хост WebSocket-сервера | — (обязательна) |
| `VUE_APP_PORT` | Порт WebSocket-сервера | — (обязательна) |
| `VUE_APP_WS_PROTOCOL` | `ws` / `wss` | `wss` на https-странице, иначе `ws` |
| `VUE_APP_LOG_LEVEL` | `dev` \| `info` \| `warn` \| `error` \| `silent` (`prod` = `warn`) | `info` |
| `VUE_APP_LIM_SCHEDULE_ITEM` | Лимит расписаний на пару комната+параметр | `8` |
| `VUE_APP_LIM_STATISTIC_ITEM` | Лимит аналитики | `1` |
| `VUE_APP_VERSION`, `VUE_APP_COMMIT` | Версия (`version` из `package.json`) и коммит сборки — задаёт `vue.config.js`, в `.env` не прописывать | — |

---

## 2. СТРУКТУРА ПРОЕКТА

### 2.1 Файловая структура

```
src/
  main.js                   ← Точка входа: store → восстановление сессии → router → mount
  App.vue                   ← Корневой компонент: popup, dropdown, инициализация после входа
  assets/
    mainStyle.css           ← ЕДИНСТВЕННЫЙ файл стилей (п. 15)
  router/
    routes.js               ← Маршруты + navigationGuard
  store/
    index.js                ← Корневой стор: root state/getters/mutations/actions
    classes/
      manageSetpoints.js    ← Класс ManageSetpoints (управление уставками)
    modules/
      auth.js               ← Аутентификация (namespaced: auth/)
      websocket.js          ← WebSocket-соединение (namespaced: websocket/)
      config.js             ← Конфиг устройства + списки настроек (namespaced: config/)
      sortParams.js         ← Ключи выбора, заголовки, лимиты (namespaced: sortParams/)
      settingsConfig.js     ← Операции с расписаниями/аналитикой (namespaced: settingsConfig/)
      notifications.js      ← Уведомления по условиям: конфигурация, статусы, экран, «прочитано» (namespaced: notifications/)
      scenarios.js          ← Сценарии: набор, правки, журнал движка, оповещения сценариев (namespaced: scenarios/)
      modes.js              ← Режимы работы объекта (namespaced: modes/)
      paramTitles.js        ← Свои названия параметров (namespaced: paramTitles/)
      appearance.js         ← Тема фона (namespaced: appearance/)
      popup.js              ← Всплывающие сообщения + таймер автозакрытия (namespaced: popup/)
      dropdown.js           ← Выпадающее меню (namespaced: dropdown/)
      log.js                ← Ошибки приложения → журнал сервера post/clientLog (namespaced: log/)
      logger.js             ← Утилита логирования (НЕ Vuex-модуль, просто экспорт)
  utils/
    timeUtils.js            ← Время: МСК-строки, минуты↔«HH:MM», форматирование
    timeFieldEditor.js      ← Разбор/сборка «HH:MM» при редактировании часов/минут
    checkOverlap.js         ← Проверка пересечения временных интервалов
    jwt.js                  ← Декодирование JWT (только exp; подпись проверяет сервер)
    sensorIcons.js          ← Ключ конфигурации → имя иконки спрайта (resolveSensorIcon)
    mainTabs.js             ← Вкладки главного экрана: ключ, подпись, секции конфига (единый источник для MainView и MainBody)
    savePeriod.js           ← Периоды сохранения аналитики (SAVE_PERIODS, formatPeriodLabel; месяц = 43200 мин)
    tone.js                 ← getTone(уставка, факт) → 'is-warm' | 'is-cool' | '' (общий для плашки и экрана уставки)
    modes.js                ← Режимы работы: список, пары, где используются (совпадает с server/services/modeStore.js)
    alertConditions.js      ← Интервалы / периоды / режимы уведомления и их проверка
    paramTitles.js          ← overlayTitles: свои названия параметров поверх room._meta
    scenarioModel.js        ← Сценарии: точки конфигурации, черновик ↔ сервер, проверка, текст
    scenarioTemplates.js    ← Шаблоны новых сценариев
  tests/
    unit/                   ← Jest (см. п. 14)
```

### 2.2 Компоненты

```
src/components/
  MainView.vue              ← Оболочка (бывший DashBoard.vue): шапка, router-view, экраны уставки и уведомления
  MainBody.vue              ← Карточки значений, сгруппированные по выбранному типу группировки; иконка плашки → уведомление
  SensorIcon.vue            ← Иконка датчика/актуатора/уставки (<use> на спрайт; цвет через color/state/accent)
  SensorIconSprite.vue      ← SVG-спрайт иконок (монтируется один раз в App.vue)
  MainBodyValue.vue         ← Плашка датчика: <SensorIcon>, значения, тон is-warm/is-cool; две зоны нажатия (иконка / значения), обводка активного уведомления
  MainBodySettings.vue      ← Экран настроек (расписания / аналитика)
  MainBodySchedule.vue      ← Элемент расписания
  MainBodyStatistic.vue     ← Элемент аналитики
  NotificationScreen.vue    ← Настройка уведомления параметра и своего названия (Teleport в <body>)
  ClimateScreen.vue         ← Панель кондиционера: питание, уставка, режим, скорость (Teleport в <body>; store/climate)
  NotificationPopup.vue     ← Окно активных непрочитанных уведомлений (в App.vue)
  AlertConditions.vue       ← Блок «Интервалы / Периоды / Режимы работы» экрана уведомления
  ModeList.vue              ← Экран «Режимы» (/modes)
  ScenarioList.vue          ← Экран «Сценарии» (/scenarios): список, шаблоны, общие параметры, журнал движка
  ScenarioEditor.vue        ← Редактор сценария (/scenarios/new, /scenarios/:id)
  ScenarioCondition.vue, ScenarioAction.vue, ScenarioPointSelect.vue, DurationInput.vue ← части редактора
  SetpointScreen.vue        ← Полноэкранное изменение значения (уставка / время / порог): кнопки −/+ и круговой свайп; Teleport в <body>
  TopNav.vue                ← Ссылки навигации по уровню доступа
  MenuDropdown.vue          ← Выпадающее меню (Teleport)
  PopupMenu.vue             ← Всплывающее сообщение (состояние — в store/popup)
  AppLogin.vue              ← Вход
  AppProfile.vue            ← Профиль: учётная запись, объект, подключение, смена и сброс пароля, выход
  AppSettings.vue           ← Настройки браузера (/preferences): тема фона, режим устройства, версии приложения и сервера
  ChangePassword.vue        ← Смена пароля (в т.ч. временного — можно оставить прежний, п. 6.4)
  AccessDenied.vue          ← 403
```

Мастера конфигурации (`ConFiguration.vue`, `MainFooter.vue`) в проекте нет. Удалены как неиспользуемые:
`MainSetpoint.vue`, `utils/transformConfigs.js`, `myhome_config.js`, неиспользуемые картинки в `src/assets` и `public/img`.
Неиспользуемый код (файлы, экспорты, getters/actions, props, CSS-классы) **удалять**, а не оставлять «на будущее».

Из homeAutomation в Igumen **не перенесены** (и не возвращаются без решения владельца): видеонаблюдение
(камеры, кадры к уведомлениям, вкладка «Видеонаблюдение»), Telegram, редактор устройств Node-RED (`devices.json`),
журнал сообщений Node-RED (`/messages`, всплывающие карточки), страница «Пользователи», модуль `service`
(демо-период, ТО). Каналы уведомлений (`channel`) и снимки камер (`cameras`) в уведомлениях не используются.

---

## 3. СТИЛЬ КОДА

### 3.1 Vue-компоненты — только Options API

```js
// ✅ ПРАВИЛЬНО
export default {
  name: 'ComponentName',
  components: { ... },
  props: { ... },
  emits: [ ... ],          // события объявлять всегда
  data() { return { ... } },
  computed: { ...mapGetters(...) },
  methods: { ... }
}

// ❌ ЗАПРЕЩЕНО — не использовать Composition API / <script setup>
```

Исключений нет: `AppProfile.vue` тоже на Options API.

### 3.2 Логирование — только через logger.js

```js
import logger from '../store/modules/logger.js';  // в компонентах
import logger from './logger';                     // в store-модулях

logger.dev('[Module] - method - Сообщение');    // детальная отладка (только level=dev)
logger.info('[Module] - method - Сообщение');   // общая информация
logger.warn('[Module] - method - Сообщение');   // подозрительные, но не фатальные ситуации
logger.error('[Module] - method - Сообщение');  // ошибки
```

Уровни (по возрастанию «тишины»): `dev` < `info` < `warn` < `error` < `silent`.
**`error` печатается на любом уровне, кроме `silent`.** (Раньше при `info` ошибки не печатались.)

- ❌ Активные `console.log` в коде запрещены — только `logger.*`
- ❌ Не логировать секреты: пароли, JWT, **весь `configData`** (в конфигурации лежит `password`)
- Закомментированный код не оставлять: он в git-истории
- Поясняющие комментарии сохранять и поддерживать: заголовок модуля, схема потоков, причины неочевидных решений.
  Меняешь код — обнови относящийся к нему комментарий

### 3.3 Формат префиксов в логах

Строго: `[ИмяМодуля] - имяМетода - Описание`

```js
logger.info('[MainView] - editValueMainSetpoint - Обработка запроса setpoints');
logger.error('[config] - requestConfig - Ошибка запроса:', error);
```

### 3.4 Ошибки и асинхронность

- Все обращения к `localStorage` в store — через `try/catch` (приватный режим, квота)
- Действия, обращающиеся к серверу, **`await`-ятся** — «fire-and-forget» допустим только для не-auth `websocket/send`
- Глобальные обработчики (`app.config.errorHandler`, `unhandledrejection`) в `main.js` и `websocket/handleMessage` пишут в
  `log/addError({ error, source })` (`source`: `vue` | `promise` | `websocket` | `window` | `store`). Модуль `log` отправляет
  `post/clientLog` **через `websocket/send`** и только когда сессия подтверждена сервером на текущем соединении
  (`auth/confirmedAt >= websocket/connectedAt`, без временного пароля); до этого ошибки ждут в очереди (не больше 20),
  `auth/applyLoginResponse` вызывает `log/flush`. Одинаковое сообщение подряд в течение минуты не повторяется.
  Сервер копит записи в памяти и пишет их в файл раз в 5 минут (`server/services/clientLogService.js`)
- Навигация из store/утилит — только через `router` (динамический `import('@/router/routes.js')` в `auth.js`);
  **не использовать `window.location.href`** — ломает base `/app/` и перезагружает SPA

---

## 4. VUEX — ПРАВИЛА РАБОТЫ СО СТОРОМ

### 4.1 Структура модулей

- **Все модули** объявлены с `namespaced: true`: `auth`, `websocket`, `config`, `sortParams`, `settingsConfig`, `popup`, `dropdown`, `log`,
  `appearance`, `notifications`, `scenarios`, `modes`, `paramTitles`, `climate`
- Обращение: `'auth/login'`, `'websocket/send'`, `'config/initialize'`, `'sortParams/updateSortKey'`, `'settingsConfig/...'`, `'popup/show'`, `'dropdown/show'`, `'log/addError'`
- Root-мутации: `INIT_SETPOINTS_MANAGER`, `RESET_SESSION_DATA`, `UPDATE_SETTINGS_DATA`, `UPDATE_PAYLOAD_DATA`, `UPDATE_LIMITS_DATA`, `SHOW_SETPOINT`
- Root-actions: `initializeStore`, `initializeSetpointsManager`, `updateSettingsData`, `updatePayloadData`, `updateLimitsData`
- Мутаций `SET_ROOM_KEY` / `SET_PARAM_KEY` / `SET_DEVICE_KEY` / `SET_SETPOINT_KEY` **нет**: ключи выбора живут в `settingsData.payload` и пишутся через `updatePayloadData` (п. 4.4)

### 4.2 Root getters (index.js)

```js
isAuthenticated, user, level, dID,
key, roomKey, paramKey, deviceKey, setpointKey,   // из settingsData.payload
showSetpoint,                                      // показана ли панель уставки
typeSettingsKey,      // из config/: 'schedules' | 'statistics'
getSetpointsManager,  // объект ManageSetpoints
settingsDataLimits    // limits из settingsData
```

Геттер `idSettingsKey` **удалён** (ссылался на несуществующее поле).

Геттеры модулей, которыми пользуются компоненты:
`config/{getConfig, getConfigList, clearKeySync, isLoading, error, allRooms, allParams, allDevices, allSetpoints, isMobile, deviceMode}`,
`sortParams/{getSensorTitle, getUnit, getRoomTitle, getParamTitle}`,
`settingsConfig/{isLoading, error}`,
`auth/{isAuthenticated, mustChangePassword, tokenExpiresAt, serverVersion, passwordMinLength, confirmedAt}`,
`notifications/{items, itemOf, statusOf, isActive, editor, unread}`, `scenarios/{loaded, settings, list, byId, log}`,
`modes/{loaded, active, isActive, lastChange, history}`, `paramTitles/*`, `appearance/{bgTheme, customColor, bgThemeClass}`,
`websocket/isConnected` (реактивный флаг, **не** `socket.readyState`),
`popup/{popupIsVisible, popupMessage, popupType}`, `dropdown/{isVisible, menuItems, anchorEl}`.

Геттеры `getMobile`, `getDeviceType`, `authStatus`, `popupState`, `popupDuration`, `getErrors`,
`getPermit*`, `currentSortType`, `get*Key`/`get*Title` в `sortParams` и т.п. **удалены** как неиспользуемые — не возвращать без потребителя.

### 4.3 Новый функционал в store

- Новые **глобальные** мутации/геттеры/actions → `store/index.js`
- Новые **модульные** → отдельный файл в `store/modules/` + регистрация в `index.js`
- **Не изменять** сигнатуры существующих mutations/actions/getters — только расширять
- Новое поле `state` → соответствующий getter
- **Компоненты читают состояние только через getters/mapGetters.** Прямой `this.$store.state.*` запрещён
  (для списков настроек есть `config/getConfigList(configName, dID)`)
- Данные пользователя должны сбрасываться при выходе: новые user-bound поля обнулять в
  `RESET_SESSION_DATA` (root) или `config/RESET`; вызываются из `auth/clearSession`

### 4.4 ManageSetpoints (store/classes/manageSetpoints.js)

Класс управляет объектом `settingsData`:

```js
{
  name: dID,
  type: '',       // тип WebSocket-сообщения ('post')
  request: '',    // 'setpoints' | 'schedules' | 'statistics'
  payload: {
    config: '',     // 'setpoints' (при создании) или тип настроек
    room: null,     // ключ комнаты: 'room01'
    param: null,    // ключ датчика: 'dTemp02'
    key: …,         // очищенный ключ: 'Temp' (добавляется через updatePayloadData)
    setKey: null,   // ключ уставки: 'sTemp02'
    device: null, clearKey: null,
    value: null, value_name: null, value_type: null,
    id: null,       // id комнаты / id элемента настроек
    updated: ''     // МСК-строка
  },
  limits: { limHigh, limLow, limStep, updated }
}
```

Класс содержит только конструктор (начальное состояние). Взаимодействие — **только через store**:
`updateSettingsData({field,value})`, `updatePayloadData(payload)`, `updateLimitsData(limits)`, `initializeSetpointsManager()`.

- **Создаётся в `App.vue`** (watch на `sessionReady` = `isAuthenticated && !mustChangePassword`) → `initializeSetpointsManager`.
  Без этого вызова менеджер = `null` и выбор/изменение уставок молча не работает.
- Пересоздаётся только если `dID` изменился; при выходе уничтожается (`RESET_SESSION_DATA`)
- Поля payload, переживающие перезагрузку (пишутся в `localStorage` мутацией `UPDATE_PAYLOAD_DATA`):
  `room→roomKey`, `param→paramKey`, `device→deviceKey`, `setKey→setpointKey`, `clearKey→clearKey`

---

## 5. WEBSOCKET — ПРОТОКОЛ СООБЩЕНИЙ

### 5.1 Структура сообщений

```js
// Исходящее
{ type: 'get' | 'post' | 'auth', request: '<см. таблицу>', name: dID, payload: { ... } }

// Входящее
{ type: 'response' | 'post' | 'auth…', request: '…', name: dID, payload: { ... } }
```

| type | request (исходящие) | Назначение |
|------|--------------------|-----------|
| `get` | `config`, `schedules`, `statistics` | Запрос данных (с `config` сервер присылает и `notification`, `notificationStatus`) |
| `get` | `notification`, `notificationStatus`, `modes`, `paramTitles` (уровень 1); `scenarios`, `scenarioLog` (уровень 2) | Уведомления, режимы, названия, сценарии, журнал движка |
| `post` | `setpoints`, `system` | Изменение уставки / системного значения (`settingsData.request`); уставка проверяется по `init.limits` на сервере (`error/setpointError`) |
| `post` | `addschedules` / `addstatistics` | Добавление элемента (`add${configName}`) |
| `post` | `delschedules` / `delstatistics` | Удаление; payload `{ room, param, Ids: [...] }` |
| `post` | `updateschedules` / `updatestatistics` | Изменение поля элемента |
| `post` | `clientLog` | Ошибка приложения `{ level, source, message, route, version }` (`log` модуль, п. 3.4); ответа нет |
| `post` | `notification`, `scenarios`, `modes` (уровень 2), `paramTitles` (уровень 3) | `{ action, configData }` / `{ mode, on }` / `{ room, section, item, title }` — ответ `response/<request>Success` или `error/<request>Error` |
| `auth` | `login`, `resume`, `refresh`, `changePassword`, `logout`, `profile`, `resetOwnPassword` | Авторизация и профиль |

Сервер принимает **только** перечисленные post-запросы: на любой другой он отвечает `unknownRequest`
(`code: 'UNKNOWN_REQUEST'`) и не пересылает его дальше. Новый post-запрос требует обработчика на сервере.
Управления пользователями через WebSocket **нет** (`createUser`, `userConfigRequest`, `userConfigEdit`,
`linkUserToDataSource` удалены): пользователей создаёт администратор скриптом `server/scripts/authAdmin.js`.

Входящие auth-ответы: `loginSuccess` (и для `resume`; в payload также `profile`, `serverVersion`, `passwordMinLength`),
`loginError`, `resumeError`, `refreshSuccess`/`refreshError`, `changePasswordSuccess`/`changePasswordError`,
`profile`/`profileError`, `resetOwnPasswordSuccess`/`resetOwnPasswordError`, `authError`.
`accessError` с `payload.code`: `NO_SESSION` (→ `resume`, при отказе — разлогин) | `TIMEOUT` (сессия истекла по бездействию) |
`TOKEN_REVOKED` (→ разлогин сразу, без `resume`: иначе таймаут бездействия обходился бы) | `FORBIDDEN` | `FORBIDDEN_DID` (→ popup;
для `post/modes`, `post/scenarios`, `post/paramTitles` — `handleError` модуля: ожидающая правка отклоняется сразу, а не по таймауту) |
`MUST_CHANGE_PASSWORD` (→ переход на `/change-password`, сессия сохраняется).
Push датчиков: `type:'post', request:'sensors', payload:{ room, item_name, item_value }`.
Push уведомлений: `post/notificationEvent` (событие ON / сброс OFF); оповещения сценариев: `post/scenarioNotify`
`{ title, message, severity, level }` → всплывающее сообщение (`alarm` — тип `error`, не закрывается само).

Коды клиентских ошибок (`error.code`): `TIMEOUT`, `NO_CONNECTION`, `SUPERSEDED` — это **сетевые** ошибки;
остальные коды приходят от сервера.

### 5.2 Маршрутизация входящих (websocket.js → handleMessage)

Порядок проверок:
1. **`settlePending`** — ответ на auth-запрос (`AWAIT_MAP`) резолвит/реджектит ожидающий промис
2. `request === 'accessError'` → `auth/handleAccessError`
3. `type === 'error'` → `config/handleServerError` (ошибки модулей уходят в их `handleError`, остальные — popup)
4. `type === 'response'` → `notifications` → `scenarios` → `modes` → `paramTitles` (`handleResponse` возвращает `true`, если ответ свой) → иначе `config/handleConfigResponse`
5. `type === 'post'` (только если `response.name === dID`): `scenarioNotify` → `scenarios/handleNotify`,
   `notificationEvent` → `notifications/handleEvent`, остальное → `config/handleValueUpdate`

### 5.3 Отправка данных

```js
// Единственный способ — action websocket/send
await this.$store.dispatch('websocket/send', { type, request, name, payload });

// Уставка — через config/updateSetpointServer (берёт settingsData менеджера; проверяет name === dID)
await this.$store.dispatch('config/updateSetpointServer');
```

- Для auth-запросов `send` возвращает **промис** с ответом (таймаут 15 с → `TIMEOUT`). Для остальных — `null`.
- Если сокет не открыт, `send` сам вызывает `connect` (таймаут 8 с → `NO_CONNECTION`).
- Конфигурация запрашивается через `config/requestConfig` — **промис**, который разрешается при приходе `response/config` (таймаут 10 с). Не использовать polling.

### 5.4 Подключение и переподключение

- Одно соединение: параллельные `connect()` разделяют один промис
- Авто-реконнект: **без лимита попыток**, задержка `1 с · 2ⁿ`, потолок 30 с, плюс джиттер до 0.5 с
- Немедленная попытка при событиях `online` и `visibilitychange → visible`
- После **любого** открытия сокета (`websocket/onConnected`): `auth/resume`, затем данные — конфигурации нет → `initializeSetpointsManager` + `config/initialize`,
  есть → `config/refreshConfig`; плюс `modes/request`, `paramTitles/request`. При временном пароле данные не запрашиваются (их загрузит `App.vue`)
- Сокет хранится в state через `markRaw` (иначе сравнение `state.socket === socket` в `onclose` ложно)
- При обрыве все ожидающие auth-запросы отклоняются с `NO_CONNECTION` (не ждут 15 с)
- `auth/resume` при сетевой ошибке **не** разлогинивает пользователя — только при ответе сервера

---

## 6. РОУТИНГ И АВТОРИЗАЦИЯ

### 6.1 Структура маршрутов (`createWebHistory('/app/')`)

| path | name | Компонент | meta |
|------|------|-----------|------|
| `/` | — | `MainView` (оболочка) | `requiresAuth`, `requiredLevel: 1` |
| `/` (child `''`) | `Home` | `MainBody` | наследует |
| `/settings/:settingsType` | `DashboardSettings` | `MainBodySettings` (`props: setting_Type`) | `requiresAuth`, `requiredLevel: 2` |
| `/scenarios` | `Scenarios` | `ScenarioList` | `requiredLevel: 2`, `title: 'Сценарии'`, `switchTo: 'Modes'` |
| `/scenarios/new` | `ScenarioNew` | `ScenarioEditor` (`props: template` из query) | `requiredLevel: 2` |
| `/scenarios/:id` | `ScenarioEditor` | `ScenarioEditor` (`props: scenarioId`) | `requiredLevel: 2` |
| `/modes` | `Modes` | `ModeList` | `requiredLevel: 1`, `title: 'Режимы'`, `switchTo: 'Scenarios'` |
| `/profile` | `AppProfile` | `AppProfile` | `requiresAuth`, `requiredLevel: 1`, `title: 'Профиль'` |
| `/preferences` | `AppSettings` | `AppSettings` | `requiresAuth`, `requiredLevel: 1`, `title: 'Настройки'` |
| `/login` | `Login` | `AppLogin` | `public: true` |
| `/change-password` | `ChangePassword` | `ChangePassword` | `requiresAuth`, `requiredLevel: 1` |
| `/access-denied` | `AccessDenied` | `AccessDenied` | — |
| `/:pathMatch(.*)*` | — | redirect → `/` | — |

Дочерние маршруты `/scenarios*`, `/modes`, `/profile`, `/preferences` — внутри `MainView` (общая шапка; заголовок — `meta.title`,
`switchTo` — нажатие на заголовок переключает «Сценарии ↔ Режимы»).
`settingsType` ∈ `schedules` \| `statistics`. Маршрутов `/dashboard`, `/smart-home`, `/manufact-automatation`, `/users`,
`/devices`, `/messages` **нет**.

### 6.2 Уровни доступа

| level | Доступ |
|-------|--------|
| 0 | Не авторизован |
| 1 | Главный экран, режимы (просмотр), профиль, настройки браузера; получает уведомления |
| 2 | Расписания и аналитика, настройка уведомлений, сценарии, переключение режимов |
| 3 | Администратор: свои названия параметров (управление пользователями — только `server/scripts/authAdmin.js`; маршрута нет) |

Проверка `requiredLevel` на клиенте — только UX. **Права обязан проверять сервер** (`accessError/FORBIDDEN`).

### 6.3 Навигационный гард (navigationGuard)

Порядок:
1. `meta.public` → `next()`; исключение: `Login` при авторизованном → `next('/')` (при `mustChangePassword` шаг 4 затем уведёт на `/change-password`)
2. Нет `requiresAuth` у matched → `next()`
3. Не авторизован → `localStorage.redirectPath = to.fullPath` → `next('/login')`
4. `mustChangePassword` и путь ≠ `/change-password` → `next('/change-password')`
5. `requiredLevel` = максимум по всем matched; `level < required` → `next('/access-denied')`
6. иначе `next()`

- **Не изменять** логику гарда — только расширять `meta`
- `redirectPath` перед использованием валидируется (`AppLogin.safeRedirect`: начинается с `/`, не с `//`)

### 6.4 Жизненный цикл сессии

- Токен и пользователь — `localStorage.authSession` (`{ token, user, dID, level, mustChangePassword }`). **Пароль не хранится.**
- Авто-продление JWT: `auth/scheduleRefresh` (≈75 % срока жизни, не чаще раза в минуту)
- **Временный пароль.** Новый пользователь и пользователь после сброса пароля входят с `mustChangePassword: true`.
  Пока пароль не сменён или не оставлен, сервер отвечает `MUST_CHANGE_PASSWORD` на всё, кроме auth-запросов; гард пускает только на
  `/change-password`; `App.vue` и `websocket/onConnected` не загружают данные (`sessionReady`). Временный пароль **можно оставить**
  («Оставить текущий» = `changePassword` с тем же паролем — сервер снимает пометку); в остальных случаях новый пароль должен отличаться
  от текущего (`SAME_PASSWORD`). Минимальная длина — `auth/passwordMinLength` (из `loginSuccess`). После смены — переход на `redirectPath` или `/`
- **Сброс своего пароля** (Профиль → «Сбросить пароль», `auth/resetOwnPassword`): остаётся пароль по умолчанию, выданный администратором;
  сервер завершает все сессии пользователя, клиент выходит. Нет пароля по умолчанию — кнопка недоступна
- Выход / `accessError` / отклонённый `resume` → `auth/clearSession`: чистит `authSession`, `authData` (старый), `roomKey`, `paramKey`, `deviceKey`, `setpointKey`, `clearKey`,
  `RESET_SESSION_DATA`, `config/RESET`, `notifications/RESET`, `scenarios/RESET`, `modes/RESET`, `paramTitles/RESET`, закрывает dropdown

---

## 7. КЛЮЧИ И ИДЕНТИФИКАТОРЫ

### 7.1 Структура конфигурации устройства

```
config = {
  init: { limits: { Default, Temp, Hum, Bool, hours, minutes, … } },   // служебный
  newConfigID, password,                                               // служебные
  climate: { K1: { title, room, points: { power, mode, fan, setpoint, temp, link, auto, … } } },  // кондиционеры (п. 8.8)
  room01: {
    id, title, group,                  // group — заголовок группы на главном экране
    _meta: { 'sensors|dTemp02': { title } },   // необязательные заголовки карточек
    sensors:   { dTemp02: { type:'num', value, lastUpdate }, … },
    system:    { … },                  // выводятся картой наравне с sensors
    setpoints: { sTemp02: { type, value }, … }   // карточек НЕ создают
  },
  room02: { … }
}
```

- Комнаты: ключ `room01`, `room02`, … (`/^room\d+$/`); всё остальное в корне — служебное
- Датчики: префикс `d` (`dTemp`, `dHum`, `dPress`, `dPower`, `dMove`, `dFire`, `dLeak`, `dBat`, `dVoltage`, `dFrequency`, `dEnergy`)
- Актуаторы: префикс `a` (`aLamp`, `aFan`, `aPump`, `aValve`, `aRelay`, `aActuator`, `aSwitch`, `aController`)
- Уставки: префикс `s` (`sTemp`, `sHum`, `sActuator`, `sSwitch`), `dCurSetpoint`
- **Числовой суффикс** (`02`) связывает датчик и уставку: `dTemp02 ↔ sTemp02`. Совпадение по номеру строгое (без `startsWith`).
  Нет парной уставки → карточка read-only
- Ключи с **кириллической «С»** (`dСurrent`) совпадают с серверными. **Не «исправлять» на латиницу**

### 7.2 Очистка ключей

```js
// sync getter-фабрика: убирает префикс (1 символ) и числовой суффикс
this.$store.getters['config/clearKeySync']('dTemp02');   // → 'Temp'
```

Action `config/clearKey` **удалён**.

### 7.3 Единицы измерения (sortParams → getUnit)

```
Temp → °C,  Hum → %,  Press → hPa,  Power → W,  Сurrent → A (кир. «С»),
Voltage → V,  Frequency → Hz,  Energy → kWh,  Bat → %
```

### 7.4 localStorage-ключи

```
authSession         ← { token, user, dID, level, mustChangePassword }     (чистится при выходе)
roomKey, paramKey, deviceKey, setpointKey, clearKey                        (чистятся при выходе)
mainViewTab         ← 'control' | 'devices' | 'general' — активная вкладка главного экрана (UI-настройка, при выходе НЕ чистится)
typeSettingsKey     ← 'schedules' | 'statistics'  (невалидное → 'schedules')
notificationsRead:<dID> ← { id: eventId } — закрытые (прочитанные) уведомления: тот же eventId после перезагрузки не показывается снова
appearance          ← { theme, customColor } — тема фона (UI-настройка, при выходе НЕ чистится)
deviceMode          ← 'mobile' | 'desktop' — ТОЛЬКО явный выбор пользователя; ключа нет = «Авто». Автоопределение в localStorage не пишется
(mobile_navigation — устаревший ключ: удаляется при старте, не читается)
redirectPath        ← путь для редиректа после логина
{dID}_{configName}  ← резервный кэш списка настроек, напр. {dID}_schedules
```

`authData` (старый ключ) — только удаляется. Значения `'schedule'` (без «s») и `'setpoints'` в `typeSettingsKey` **недопустимы**.

---

## 8. КОМПОНЕНТНАЯ АРХИТЕКТУРА

### 8.1 MainView.vue — оболочка и оркестратор

- Родитель для всех экранов; управляет: `request`, `valueTitle`, `setpoint`, `screenData`, показом экрана изменения значения (`showSetpoint` из store)
- События `router-view`: `@getComponentData` → `getComponentData` (show/hide), `@updateTypeValue` → `editValueMainSetpoint`
- События `SetpointScreen`: `@update-value` → `onScreenUpdateValue`, `@close` → `onScreenClose`
- `getComponentData` запоминает **`request`** и **`valueTitle`** (`updateState.title`: `value` | `startTime` | `endTime` | `frequency` | …).
  `onScreenUpdateValue` обязан передавать их в `editValueMainSetpoint`. Нельзя жёстко подставлять `'setpoints'`/`'value'`:
  экраны настроек (расписание/аналитика) тоже открывают этот экран, и значение ушло бы на сервер как уставка
- Лимиты экрана — `settingsDataLimits` с подстановкой **поэлементно** (`??`); `null` → значение по умолчанию (не 0)
- Округление отправляемого значения — по точности шага (`roundByStep`, минимум 1 знак)
- `editValueMainSetpoint` ветвится по `request`: `setpoints` | `schedules` | `statistics`
- `provide/inject`: `getMainSetpointEl` → `.setpoint-screen` (клики по экрану не снимают выделение поля на экране настроек)
- `router-view :key="$route.fullPath"`; `active-tab` передаётся только главному экрану
- **Отправка на сервер — debounce 300 мс** (`sendChangedData`; значение подтверждено, прежние 2500 мс неактуальны); `flushPendingUpdate` — при закрытии экрана и размонтировании
- Шапка главного экрана: **одна активная вкладка** (`.top-nav--center`), клик/Enter/Space — следующая (`cycleTab`); выбор — `localStorage.mainViewTab`.
  Вкладки и подписи — только из `utils/mainTabs.js`. На остальных экранах — `<h2>{{ headerTitle }}</h2>` в `.header-center`
- Меню шапки: `Профиль`, `Сценарии` (с уровня 2), `Настройки`, `Выйти` (actions `profile`, `scenarios`, `settings`, `logout`).
  Режим устройства и тема фона выбираются на странице «Настройки» (`AppSettings.vue`)
- Строки режимов под шапкой главного экрана нет (убрана 27.12.2026); экран «Режимы» — из «Сценариев» (`switchTo`)
- `NotificationScreen` монтируется в `MainView` (рендерится в `<body>`), открывается `notifications/openEditor`
- На `SetpointScreen` передаётся `:mobile="isMobile"`

### 8.2 Поток данных

```
Сервер
  ↓ WebSocket message
websocket.js → handleMessage → settlePending | accessError | …
  ↓ dispatch
config.js → handleConfigResponse / handleValueUpdate
  ↓ commit
Vuex state (configs, schedules, statistics; notifications, scenarios, modes, paramTitles — свои модули)
  ↓ реактивность
MainBody.vue → computed groupedView  (+ «часы» now каждые 30 с для «N мин назад»)
  ↓ render
MainBodyValue.vue (карточка)
  ↓ @click (одинарный — выбор, двойной — настройки; окно 300 мс)
MainBody.vue → emit('getComponentData')
  ↓
MainView.vue → getComponentData / editValueMainSetpoint
  ↓ dispatch
store actions → websocket/send
  ↓
Сервер
```

### 8.3 Инициализация приложения

Порядок **не менять**:

1. `main.js`: `initializeStore` — восстановить сессию из `localStorage.authSession` и тему фона (`appearance/restore`)
2. `main.js`: `websocket/connect` → `websocket/whenSessionReady` (сокет при открытии сам вызывает `onConnected` → `auth/resume`)
   (ошибка/таймаут не блокируют старт; сеть недоступна → сессия сохраняется, WS переподключается в фоне)
3. `main.js`: `app.use(router)` → `app.mount('#app')`
4. `App.vue` (watch `sessionReady` = `isAuthenticated && !mustChangePassword`, `immediate`): `modes/request`, `paramTitles/request` (в фоне),
   `initializeSetpointsManager` → `config/initialize`
   (срабатывает при старте с восстановленной сессией, при входе без перезагрузки и после смены или подтверждения временного пароля)

Авто-логина по сохранённому паролю **нет** (пароль не хранится). Раньше его выполнял `App.mounted`.

### 8.4 MainBody.vue

- `groupedView` — **computed**: данные по WS обновляются сразу; зависит от `activeTab` (prop из MainView) и «часов» `now` (подписи «N мин назад»)
- Вкладки (`utils/mainTabs.js`):

  | key | Источник | Уставки |
  |-----|----------|---------|
  | `control` | комнаты `roomNN`, секция `sensors` + точки кондиционера `power`, `mode`, `fan` (`climateRoles`) | да (только для `sensors`) |
  | `devices` | комнаты `roomNN`, секция `system` | нет |
  | `general` | корневой объект `common`, секция `system` | нет |

- `common` — служебный ключ: **не комната**. Формат подтверждён сервером: теги Modbus с `room: "common", request: "system"` (`server/modbusMap.json`) пишутся в `config.common.system` (`config.js` исключает его из `allRooms`, иначе он мог стать выбранной комнатой)
- Заголовок группы: `room.group` → `room.title` → `roomKey`; карточка: `room._meta['секция|ключ'].title` → `getSensorTitle`
- Идентификатор карточки: `roomKey|paramKey|setpointKey` (`itemId`); выбор и двойной клик сравниваются **по ключу**, не по ссылке
- Карточки **без уставки** — только для чтения: одинарный клик ничего не выбирает и не пишет в payload (иначе в `payload.room` попадал бы `common`)
- Нет данных → «—» (раньше `0.0` / `OFF`); пока конфиг не пришёл — «Загрузка…»; ошибка загрузки — кнопка «Повторить»
- Двойной клик без уставки → popup «Уставка … не настроена»; тип настроек по умолчанию `'schedules'`
- Ничего не писать в `localStorage` из рендера

### 8.5 MainBodySettings.vue (+ Schedule / Statistic)

- Источник типа — параметр маршрута (`setting_Type`); переключение заголовка (`cycleTitle`) локальное
- Списки грузятся действием `settingsConfig/getConfigDataFromStore`; обновление — по `config/getConfigList(title, dID)` (deep-watch только по своему срезу)
- **Удаление отложенное**: элементы копятся в `pendingDeletes` и отправляются при закрытии экрана или размонтировании (`flushDeletions`, группировка по тип+комната+параметр)
- **Добавление**: проверка лимита (`config/checkLimitBeforeAdd`) → подбор времени (`generationTime`, без пересечений) →
  оптимистично в store (`addConfigLocally`) → `saveConfigItems` → при ошибке откат (`config/removeConfigItemsLocally`)
- Новый `id` = max(существующие ∪ ожидающие удаления) + 1
- Уведомлений на этом экране нет: они настраиваются с плашки параметра (`NotificationScreen.vue`, п. 8.8)
- Выделение поля: дочерние компоненты шлют `field-selected` с **разными ключами** (`scheduleId` / `statisticId`) — родитель хранит объект целиком
- Закрытие: `router.back()` только если `history.state.back` есть, иначе `router.push('/')`

### 8.6 SetpointScreen.vue

- Рендерится в `<body>` через собственный `Teleport`; в `MainView` оборачивать в `Teleport` **не нужно**
- Вход `setPoint` — `Number | Boolean | String`: `'ON'`/`'OFF'` и числовые строки нормализуются (`normalizeValue`); родитель — источник истины (в т.ч. при откате)
- Лимиты `limHigh/limLow/limStep` приходят из `MainView`; `null` внутри экрана → безопасные значения (диапазон не схлопывается)
- Шаг округляется до точности шага (`decimalsOf`, максимум 4 знака); выход за границу — **зажим**; на границе событие не шлётся
- Круговой свайп: центр кольца считается **при каждом касании** (`updateCenter`). Нельзя считать его в watcher на `visible` — компонент создаётся уже видимым, watcher не сработает
- Закрытие: кнопка ✕ и Escape; авто-скрытия по бездействию нет (прежняя панель `MainSetpoint.vue` с таймером 8 с удалена)
- `.setpoint-screen` — `touch-action: none; overscroll-behavior: contain` (страница под экраном не прокручивается)
- Кнопки −/+ и ✕ — настоящие `<button>` с `aria-label`; экран — `role="dialog"`

### 8.6.1 Иконки

```vue
<SensorIcon name="dTemp02" />                                  <!-- по ключу конфигурации -->
<SensorIcon name="dFire" :state="isAlarm ? 'alarm' : 'ok'" />  <!-- цвет по состоянию -->
<SensorIcon name="aFan" color="var(--green)" :size="32" title="Вентиляция" />
```

- Иконки — контуры на сетке 24×24, `stroke="currentColor"`: цвет = CSS `color` (prop `color`, класс состояния `ok|warn|alarm|off` или наследование)
- Корневой `<svg>` имеет класс `.sensor-svg` и модификаторы `.sensor-svg--ok|warn|alarm|off` (класс `.sensor-icon` занят подложкой плашки датчика)
- Акцентные детали (мишень уставок, пламя, «!», шкала вентилятора) — класс `.si-accent`, цвет `--icon-accent` (по умолчанию `--orange`; prop `accent`)
- Новая иконка: `<g id="si-<имя>">` в `SensorIconSprite.vue` + запись в `utils/sensorIcons.js`. Ключ с кириллической «С» (`dСurrent`) нормализуется автоматически
- Неизвестный ключ → иконка `unknown` («?»)
- Плашка датчика использует `<SensorIcon :name="paramKey" :state="…">`; тревога: ON у `dFire`/`dLeak` → `state="alarm"` (красная иконка)
- Не использовать `v-html` для иконок; не монтировать спрайт повторно (дубли `id`)

### 8.6.2 Режим устройства (ПК / мобильный)

- Единственный источник: геттер `config/isMobile`. Состояние: `deviceMode` (выбор пользователя) + `autoMobile` (автоопределение)
- `isMobile` = `deviceMode === 'auto' ? autoMobile : deviceMode === 'mobile'` — явный выбор всегда важнее автоопределения
- Автоопределение (`detectAutoMobile`): основной указатель **грубый** (`pointer: coarse`) либо мобильный user-agent без точного указателя. Ширина окна **не** учитывается (узкое окно на ПК остаётся ПК); iPadOS (UA «Mac») определяется по `pointer: coarse`
- Слежение на лету: подписка (один раз, в `config/detectDevice`) на `matchMedia` `(pointer: coarse|fine)`, `(hover: none)` и `resize` (с debounce) — подключили мышь к планшету, включили эмуляцию в DevTools и т. п.
- Выбор: `dispatch('config/setDeviceMode', 'auto' | 'mobile' | 'desktop')`; пишется в `localStorage.deviceMode` (`auto` — ключ удаляется)
- **Мобильный режим** `SetpointScreen`: кнопки −/+, круговое перетаскивание, стрелки клавиатуры. **Режим ПК**: кнопок −/+ нет; колесо мыши/трекпад, стрелки ↑↓←→, перетаскивание кольца мышью, клик по кругу переключает булево значение; снизу подсказка (`.setpoint-hint`), курсор «рука»
- Свайп/перетаскивание реализованы на **Pointer Events** (палец, мышь и стилус одним кодом); кольцу нужен `touch-action: none`
- Не писать результат автоопределения в `localStorage` и не использовать `window.innerWidth` как признак «мобильности»

### 8.7 Popup и Dropdown

```js
this.$store.dispatch('popup/show', { message, type: 'info'|'success'|'warning'|'error', duration: 3000 });
this.$store.dispatch('dropdown/show', { items: [{ label, action } | { divider: true }], anchorElement });
```

- Таймер закрытия popup — в `store/modules/popup.js` (новый popup перезапускает отсчёт); `duration: 0` — не закрывать
- `App.vue` обрабатывает действия меню: `profile`, `scenarios`, `settings` (→ `/preferences`), `logout`. Неизвестный action → `logger.warn`
- Пункт меню без обработчика **не добавлять**

### 8.8 Уведомления, сценарии, режимы, свои названия

Подробно — `server/docs/notifications.md`, `scenarios.md`, `modes.md`, `param-titles.md`. Главное для клиента:

- **Плашка** (`MainBodyValue`): иконка → `icon-click` → `MainBody.openNotification` (уровень ≥ 2 и есть значение) → `notifications/openEditor`;
  название/значения → `content-click` (выбор уставки, двойной — настройки). Активное уведомление — `.has-notification` (красная обводка), настроенное — `.sensor-notify-mark`
- **Экран уведомления** (`NotificationScreen`): закрытие сохраняет (`create` / `edit` / `delete`); блок «Название параметра» — уровень 3 (`paramTitles/save`)
- **Статус** меняется **только** по событиям сервера (`post/notificationEvent`); «прочитано» — только на клиенте (`notificationsRead:<dID>`)
- **Сценарии выполняет сервер.** Клиент хранит набор (`scenarios/data`), правки — по одной с ожиданием ответа (`scenarios/save`), журнал — `scenarios/requestLog` (раздел «Журнал» в `ScenarioList`)
- **Режимы**: переключение — `modes/toggle` (ждёт `modesSuccess`); пары взаимоисключения применяет сервер
- **Свои названия** накладываются на `room._meta` (`utils/paramTitles.overlayTitles`) — компоненты читают название как обычно
- **Кондиционеры** (`server/docs/climate.md`): описание — `config.climate` (собирает сервер по карте Modbus), чтение —
  только через `utils/climate.js`. Плашка точки кондиционера (`MainBody`, `climateId`) открывает `ClimateScreen`
  (`climate/open { id, role }`), а не экран уставки — кроме датчика с парной уставкой комнаты (`setpointKey`):
  он открывает экран уставки; с плашки питания, уставки, режима или скорости панель
  показывает только этот параметр (`focusRole`), с остальных — всю панель. Команда — `climate/send` (`post/<section> { room, item_name, item_value }`);
  значение на экране — из конфигурации (что вернул ПЛК), отправленное ждёт подтверждения (`pending`, 15 с).
  Режим и скорость показываются подписью варианта (`options`), а в уведомлениях и сценариях выбираются из
  вариантов; `value` плашки остаётся кодом. Права записи (`point.level`, `canWrite`) — подсказка интерфейса,
  проверяет их сервер. Нет связи (`link`) или включено автоуправление ПЛК (`auto`) — управление недоступно;
  переключатель автоуправления (`auto`, уровень 3) блокирует только отсутствие связи

---

## 9. СОРТИРОВКА И ВЫБОР — sortParams.js

### 9.1 Типы ключей

`'rooms'` | `'params'` | `'devices'` | `'setpoints'` (+ `'key'` для сброса `clearKey`)

### 9.2 Переключение и обновление

```js
dispatch('sortParams/switchSortKey', { sortingType: 'rooms', direction: 'next' | 'prev' })
dispatch('sortParams/updateSortKey', { type: 'rooms', newKey: 'room01' })   // newKey: null → сброс
```

`updateSortKey` пишет в `settingsData.payload` (через `updatePayloadData`) и в `localStorage`.
Невалидный сохранённый ключ при старте сбрасывается в `config/ensureSortingKeys`.

### 9.3 Перерисовка

`forceUpdate` / `SET_FORCE_UPDATE`, `sortType` / `setSortType` и `roomId` **удалены**: экраны обновляются через computed.
Состояние `sortParams` — только `roomTitle` и `paramTitle`.

### 9.4 Лимиты уставок (`sortParams/setLimits`)

- Источник: `config.init.limits[param]` → `config.init.limits.Default` → `{ low: 4, high: 40, step: 0.5 }`
- Особые: `frequency` `{0, 1440, 1}`, `sensityRate` `{0.1, 12, 0.1}`
- Значения приводятся к числам (в конфиге встречаются булевы)
- `valueType === 'deviation'` → `±round(high/4)`, шаг `step/10`
- Результат пишется **только** в `settingsData.limits` (root `updateLimitsData`); копии лимитов в `sortParams` нет
- `UPDATE_LIMITS_DATA` — частичное обновление (0 — валидный лимит)

---

## 10. НАСТРОЙКИ — settingsConfig.js / config.js

### 10.1 Типы конфигурации (typeSettingsKey)

`'schedules'` | `'statistics'` — хранится в `config.state.typeSettingsKey` и `localStorage`.
`'setpoints'` — это **request** уставок, а не тип экрана настроек.
Любое другое значение нормализуется в `'schedules'` (`config/SET_TYPE_SETTINGS_ITEM`).

### 10.2 Мутации и данные

- Константы `MUTATION_TYPES` **не используются**: мутации называются прямо (`SET_LOADING`, `SET_ERROR`)
- Данные списков живут в `config`: `state.schedules[dID][room][param] = [ … ]` (аналогично `statistics`)
- Мутации списков: `UPDATE_CONFIGDATA_LOCALLY`, `REMOVE_CONFIG_ITEMS`, `UPDATE_{SCHEDULE|STATISTIC}_VALUE`
- `config/RESET` — полный сброс данных пользователя

### 10.3 Формы элементов

```js
// schedule
{ id, room, param, startTime, endTime, value, value_type:'absolute', unit, days:[1..5], createdAt, updatedAt }
// statistic
{ id, room, param, value, setpoint, devSetpoint, changeSeason, savePeriod, sensityRate, createdAt, updatedAt }
```

Время — строка `"HH:MM"`; даты `createdAt`/`updatedAt` — МСК-строка.
`savePeriod` — минуты из `utils/savePeriod.js` (`SAVE_PERIODS`, `0` — «при отклонении», месяц = 43200).
Подпись строится из числа (`formatPeriodLabel`), поэтому старое значение 302400 показывается как «7 месяцев».

### 10.4 Пересечения времени

`checkOverlap` (mode `new`): при пересечении предлагает слот после последнего интервала; нет места до `23:59` → `newStartTime = null` и `message`
(вызывающий код **обязан** это обработать, а не создавать элемент с исходным временем). `edit`: подгоняет редактируемое поле к границе соседа.

---

## 11. ОБРАБОТКА ЗНАЧЕНИЙ И ВРЕМЯ

### 11.1 Типы значений (value_type)

- `'absolute'` — абсолютное значение
- `'deviation'` — отклонение от уставки
- Отображение карточки: `toFixed(1)`; `null/undefined` → «—»
- Точность редактирования — по шагу (п. 8.6), а не фиксированный `toFixed`

### 11.2 Типы запросов (request) в MainView

`setpoints` | `schedules` | `statistics`

### 11.3 Время

- Обмен с сервером — **московская строка** `"DD.MM.YYYY, HH:MM:SS"` (`nowMoscow()`)
- `parseMoscowDate` интерпретирует строку как МСК (UTC+3, без DST) **независимо от часового пояса устройства**
- `formatDate` показывает время/дату **по МСК**
- Время суток — `"HH:MM"`, функции `timeToMinutes` / `minutesToTime` (диапазон 0–1439; невалидное → `0` / `'00:00'`)
- `formatTimeWithHighlight` возвращает HTML для `v-html` и **экранирует** вход (строки времени приходят с сервера)

---

## 12. НОВЫЙ ФУНКЦИОНАЛ — ЧЕКЛИСТ

- [ ] Options API; события объявлены в `emits`
- [ ] `logger.*` вместо `console.log`; формат префиксов; секреты не логируются
- [ ] Новые WebSocket-сообщения следуют п. 5.1; запросы к серверу `await`-ятся, ошибки показываются пользователю
- [ ] Новые ключи конфигурации — по п. 7.1
- [ ] Новые store-поля — с getter'ом; user-bound данные сбрасываются при выходе (п. 4.3)
- [ ] Компонент читает store только через getters
- [ ] Новые маршруты с ограничением — `meta.requiresAuth` + `meta.requiredLevel`; права дублируются на сервере
- [ ] Уставки — только через ManageSetpoints / store actions
- [ ] Отправка на сервер — только через `websocket/send`
- [ ] Таймеры/слушатели (`setTimeout`, `setInterval`, `addEventListener`) освобождаются в `beforeUnmount`
- [ ] Запуск таймера идемпотентен (сначала `clearTimeout`)
- [ ] Стили — только в `mainStyle.css` в нужной секции, без `<style>` в компоненте (п. 15)
- [ ] Новые тексты ошибок для пользователя — через `popup/show`
- [ ] Для изменённых модулей обновлены/добавлены тесты (п. 14)

---

## 13. ЗАПРЕЩЕНО

- ❌ Переписывать компоненты на Composition API / `<script setup>`
- ❌ Мутировать `state` вне mutations
- ❌ Обращаться к `store.state` из компонентов (только getters/mapGetters)
- ❌ Создавать WebSocket-соединения в обход `websocket.js`
- ❌ Менять структуру сообщений протокола (п. 5.1) без согласования с сервером
- ❌ Менять порядок инициализации (п. 8.3)
- ❌ Активные `console.log` (только `logger.*`)
- ❌ Менять сигнатуры существующих actions/mutations/getters
- ❌ Хранить ключи выбора иначе, чем через `updatePayloadData` + `localStorage` (п. 4.4)
- ❌ Менять логику навигационного гарда (только расширять `meta`)
- ❌ `window.location.href` для внутренней навигации
- ❌ Хранить пароль или писать токен/пароль/`configData` в лог
- ❌ `<style>` (scoped или нет) в компонентах; повторный импорт `mainStyle.css` из компонентов
- ❌ Переименовывать ключи с кириллической «С» без синхронной правки сервера
- ❌ Сохранять результат автоопределения режима устройства в `localStorage` (только явный выбор пользователя)
- ❌ Опираться на отсутствие данных как на `0` / `OFF` (использовать `null` → «—»)
- ❌ Жёстко задавать `request: 'setpoints'` при передаче значения с `SetpointScreen` (использовать `request`/`valueTitle` из `getComponentData`)
- ❌ Дублировать список вкладок главного экрана (только `utils/mainTabs.js`)
- ❌ Считать геометрию (центр кольца и т.п.) в watcher на `visible` у компонентов, создаваемых через `v-if`

---

## 14. ТЕСТИРОВАНИЕ

### 14.1 Стек

| Слой | Инструмент |
|------|-----------|
| Test runner | Jest |
| Vue-компоненты | `@vue/test-utils` + `jest-environment-jsdom` |
| Покрытие | `jest --coverage` |
| Расположение | `src/tests/unit/` |

### 14.2 Именование

```
src/tests/unit/            ← все спеки в одной папке, без подпапок
  setup.js                 ← общий setup (глобальный мок $store и т.п.)
  router.spec.js  index.spec.js  auth.spec.js  config.spec.js  websocket.spec.js  sessionRestore.spec.js  sortParams.spec.js
  timeUtils.spec.js  timeFieldEditor.spec.js  checkOverlap.spec.js  savePeriod.spec.js  mainTabs.spec.js  log.spec.js
  App.spec.js  AppLogin.spec.js  AppProfile.spec.js  AppSettings.spec.js  ChangePassword.spec.js  AccessDenied.spec.js
  MainBodyValue.spec.js  MainBodyNotification.spec.js  MainViewSend.spec.js  SetpointScreen.spec.js
  notifications.spec.js  NotificationScreen.spec.js  NotificationPopup.spec.js  paramTitles.spec.js  modes.spec.js
  scenarios.spec.js  scenarioModel.spec.js  ScenarioCondition.spec.js  ScenarioScreens.spec.js  (scenarioFixtures.js — общие данные)
```

Имя файла = имя модуля (для компонентов — без префикса `App`) + `.spec.js`.

```
src/tests/integration/     ← связка клиент ↔ сервер (pnpm test:integration, jest.integration.config.js)
  clientServer.spec.js     ← настоящий store против настоящего сервера (server/tests/helpers/testServer.js)
  modbusClientServer.spec.js ← устройство Modbus TCP (эмулятор server/tests/helpers/modbusSlaveMock.js) ⇄ сервер ⇄ store
  climateClientServer.spec.js ← кондиционер: эмулятор ПЛК ⇄ сервер ⇄ store (climate/send, уровни, изменения с пульта)
```

Интеграционные тесты запускают `../server/serverapp.js` отдельным процессом (свободные порты, временный DATA_DIR) —
нужны установленные зависимости сервера. WebSocket в них настоящий (jsdom), без `MockWebSocket`; logger замокан.
Новый запрос к серверу, новое сообщение от сервера или изменение их формата — **добавить проверку** сюда
(со стороны клиента) и в `server/tests/integration/dashboard.integration.js` (со стороны протокола).

Перед коммитом: `npx jest`, `pnpm test:integration`, `npx vue-cli-service lint --no-fix`, сборка.

### 14.3 Структура тест-файла

```js
// 1. Моки модулей (jest.mock) — до импортов
// localStorage в jsdom настоящий; присваивание global.localStorage его НЕ подменяет.
// Для проверки вызовов: jest.spyOn(Storage.prototype, 'setItem'), затем spy.mockRestore()

// 2. Импорты
// 3. describe по функциональным группам; beforeEach сбрасывает моки
```

### 14.4 Правила

- Название: «что происходит» при «условии» (`'перенаправляет на /login если не аутентифицирован'`)
- Граничные случаи обязательны: числа (0, max, min, −1), уровни доступа (каждый level × каждый requiredLevel), время (`'00:00'`, `'23:59'`, невалидные), `null/undefined`
- Побочные эффекты проверять в обе стороны (`toHaveBeenCalledWith` и `not.toHaveBeenCalled`)
- Один тест — одна проверяемая вещь

### 14.5 Мокирование

`jest.doMock` + `jest.resetModules()` + `require` после мока. Реальный `store` в юнит-тестах гарда/утилит не импортировать.

Особенности текущего кода:
- **`websocket.js` держит состояние на уровне модуля** (`pending`, `connectPromise`, таймеры) → `jest.resetModules()` перед каждым тестом, `jest.useFakeTimers()`
- В jsdom нет рабочего `WebSocket` → мокать глобальный `WebSocket` (поля `readyState`, `send`, `close`, `onopen/onclose/onmessage`)
- `logger.js` читает `process.env` при импорте → задавать `VUE_APP_LOG_LEVEL` до `require`
- `auth.js` использует динамический `import('@/router/routes.js')` → мокать через `jest.mock('@/router/routes.js', () => ({ __esModule: true, default: mockRouter }))`
- Компонентам `$store` передавать через `global.mocks` (глобальный мок из `setup.js` иначе перекрывает его);
  для `mapActions('ns', …)` в мок-сторе нужен `_modulesNamespaceMap`

### 14.6 Роутер — обязательный минимум

- [ ] Маршрут есть в `router.getRoutes()` по `name` (`Home`, `DashboardSettings`, `Scenarios`, `ScenarioNew`, `ScenarioEditor`, `Modes`, `AppProfile`, `AppSettings`, `Login`, `ChangePassword`, `AccessDenied`)
- [ ] `meta` соответствует таблице п. 6.1
- [ ] Публичный: `meta.public === true`, `requiresAuth` отсутствует

Ветки `navigationGuard`:
- [ ] `public` → `next()`, `localStorage` не вызывается
- [ ] `Login` + авторизован → `next('/')`
- [ ] `!isAuthenticated` → `next('/login')` + `setItem('redirectPath', …)`
- [ ] `mustChangePassword` → `next('/change-password')`; на сам `ChangePassword` → `next()`
- [ ] `level < requiredLevel` → `next('/access-denied')`
- [ ] `level >= requiredLevel` → `next()`
- [ ] Без `requiresAuth` и без `public` → `next()`

### 14.7 Утилиты

```js
import { timeToMinutes, parseMoscowDate } from '@/utils/timeUtils'

test.each([['14:30', 870], ['00:00', 0], ['23:59', 1439], ['', 0], [null, 0], ['99:99', 0]])
('timeToMinutes(%p) === %i', (input, expected) => expect(timeToMinutes(input)).toBe(expected))

// МСК = UTC+3: результат не должен зависеть от TZ окружения
test('parseMoscowDate: 21:22:38 МСК = 18:22:38 UTC', () => {
  expect(parseMoscowDate('03.06.2026, 21:22:38')).toBe(Date.UTC(2026, 5, 3, 18, 22, 38))
})
```

Запускать тесты времени минимум в двух зонах (`TZ=UTC` и `TZ=America/New_York`).
Функции `getCurrentDateTime`, `getCurrentTimeString`, `validateScheduleTime` и `checkStartTimeOverlap/checkEndTimeOverlap` **удалены** — удалить и их тесты.

### 14.8 Чеклист нового теста

- [ ] Файл `*.spec.js` по п. 14.2
- [ ] Покрыты все ветки `if/else`; граничные значения
- [ ] Побочные эффекты (`localStorage`, `dispatch`, `commit`) проверены явно
- [ ] `test.each` для параметрических случаев
- [ ] Моки и таймеры сбрасываются в `beforeEach`
- [ ] Реальный Vuex store не импортируется напрямую

---

## 15. СТИЛИ — assets/mainStyle.css

- **Единственный** файл стилей; подключается **один раз** в `main.js` (`import '@/assets/mainStyle.css'`)
- В компонентах **нет** `<style>` (ни `scoped`, ни `src`). Новый стиль → в нужную секцию `mainStyle.css`
- Секции: 1 Переменные · 2 База · 3 Каркас · 4 Главный экран (4.2 «Настройки» и «Профиль») · 5 Иконки · 6 Экран изменения значения ·
  6.1 Экран уведомления · 6.2 Окно уведомления · 6.3 Сценарии и режимы · 7 Popup/Dropdown · 8 Формы/авторизация · 9 Настройки · 10 Медиа-запросы
- Цвета, тени — только через переменные `:root` (`--orange`, `--header_color`, `--shadow-card`, …)
- Сетка карточек управляется переменными на `.mainBody`: `--card-min` (мин. ширина плашки: 160px — на телефоне две в ряд; 220px на планшетах), `--card-max` (`none` на телефоне, 340px на планшетах), `--card-gap`; значения меняются в `@media`. Сетка группы комнат — `.room-group-items` (`auto-fill`, `minmax(var(--card-min), 1fr)`, карточки прижаты влево)
- Фон: задаётся на `.app` (градиент-затемнение + картинка темы `bg-theme--<тема>` из `assets/bg-*.webp` или свой цвет `bg-theme--color`; выбор — `appearance`); слои `.body`, `.mainBody` — `transparent`, поверх них фон не рисовать. `background-attachment: fixed` плохо работает на iOS Safari — при проблемах заменить на `position: fixed` псевдоэлемент
- «Стекло» (плашки, вкладки группировки): переменные `--glass`, `--glass-strong`, `--glass-blur` (`backdrop-filter`); тона уставки `--tone-cool` (синий) / `--tone-warm` (жёлтый)
- Тон плашки — необязательные классы на `.sensor-card`: `is-cool` (уставка ниже факта) и `is-warm` (уставка выше факта) красят иконку и значение уставки; без класса (датчик без уставки) — нейтральный серый
- Плашка датчика: `.sensor-card` → `.sensor-icon-wrapper` → `.sensor-icon` (круглая подложка) + `.sensor-content` (`.sensor-title`, `.sensor-values`, `.sensor-set-value`, `.sensor-actual-value`, `.unit`). Сама иконка — компонент `<SensorIcon>` с классом **`.sensor-svg`** (не `.sensor-icon`!), размер задавать `size="60%"` или в px
- Типографика экрана уставки совпадает с плашкой: уставка — 700 и цвет тона, факт — 500 и `rgba(255,255,255,.5)`, единица — `.unit` (400, 0.85em); экран рендерится в `<body>`, поэтому `font-family` и сглаживание заданы на `.setpoint-screen` явно (иначе шрифт не совпадёт с `.app`)
- Экран изменения значения: `.setpoint-screen` (+ `.setpoint-header`, `.setpoint-outer-ring`, `.setpoint-inner-circle`, `.setpoint-btn`, …). Стили старой панели (`.setpointBlock`, `.setpoint-overlay`, `.setpointValue*`) удалены вместе с `MainSetpoint.vue`
- Брейкпоинты: `376px` → `630px` → `980px` → `1200px`, затем `landscape ≤979px`, затем `≤400px`.
  **Порядок блоков важен** — более поздние переопределяют ранние. Не выносить `@media` внутрь секций
- Не вкладывать обычные правила внутрь `@media` «для удобства» (так стили мастера конфигурации когда-то перестали работать на узких экранах)
- Шапка: `.header-center` (обязателен `min-width: 0`), активная вкладка — `.top-nav.top-nav--center` с `.settings-block-title.clickable.selected` и `.tab-chevron`; разделитель — `.header-divider`. Inline-стили в шаблонах не использовать
- Общие статусные классы: `.error`, `.success`, `.warning`; загрузка экрана — `.loading`, ошибка загрузки — `.load-error`
- Страницы вне главного экрана (вход, профиль, смена пароля, 403): разделитель `.page-divider`, отступы `.page-content`, вторичная кнопка `.page-secondary-btn`.
  **Inline-стили (`style="…"`) в шаблонах не использовать**; динамические `:style` — только для вычисляемых значений (позиция меню, размер иконки)
- Каркас: `.app` занимает ровно экран (`height: 100dvh`), шапка `.header` — по содержимому, прокручивается только `.body` (`min-height: 0; overflow-y: auto`)
- Выделенная плашка `.sensor-card.selected`: оранжевая рамка, `--glass-strong` и увеличение `scale(1.1)` поверх соседних (`z-index: 1`)
- Hover у плашки — только в `@media (hover: hover)` и не у выбранной (`.sensor-card:not(.selected):hover`); на сенсорных экранах hover не задаётся
- Hover круглых кнопок «добавить/закрыть» (`.icon-settings`) — `transform` + `filter` в CSS; невидимые SVG-слои для hover в разметку не добавлять
- `public/` содержит только `index.html`, `manifest.json`, `favicon.ico`, `webicons/`. Второго CSS-файла в `public/` нет: все стили — в `mainStyle.css`.
  Пути в `index.html` — через `<%= BASE_URL %>` (приложение публикуется в `/app/`)
- `touch-action: manipulation` задаётся одним списком селекторов в секции «База» — новые кликабельные элементы добавлять туда
- Правило для класса, которого нет ни в одном шаблоне (проверка `grep -rn`), удалять; секции LEGACY нет
- Динамически собираемые классы (`popup-${type}`, `sensor-svg--${state}`, `bg-theme--${тема}`, `modes-strip-item--${режим}`, `scenario-node--${вид}`) и классы vue-router (`router-link-exact-active`) **не удалять** как «неиспользуемые»
- Именование: `kebab-case`; исторические исключения (`setpointValue_number`, `sensor-SetValue`) не переименовывать без правки шаблонов

---

## 16. РАСХОЖДЕНИЯ И ОТКРЫТЫЕ ВОПРОСЫ

Открытых вопросов нет. Новые расхождения между правилами и кодом заносить сюда таблицей «# | Что | Решение нужно».

Закрыто 16.12.2026:
- задержка отправки уставки — **300 мс** (п. 8.1);
- `AppProfile.vue` переписан на Options API; `MainBodySchedule.vue` объявляет `emits`;
- «1 месяц» у периода аналитики — месяц теперь 43200 мин, подпись строится из числа (п. 10.3);
- классы без CSS получили стили; `public/style.css` удалён, ссылки на отсутствующие иконки и второй манифест убраны (п. 15);
- формат `common` подтверждён сервером (п. 8.4); у плашки появился hover (п. 15);
- ранее: мастер `ConFiguration`/`MainFooter`, пароль мастера по умолчанию, устаревшие тесты, описание сервера (`server/rules.md`).

---

## 17. ЖУРНАЛ РЕВИЗИИ: что исправлено в этом документе

| Раздел | Было | Стало |
|--------|------|-------|
| 2 | `DashBoard.vue`, `AppPlace`, `MainHeader`, `UserConfig`, `InputDialog`; `tests/` в двух местах | Реальный список компонентов; `MainView`, `TopNav`, `MenuDropdown`, `ChangePassword`, `MainBodyNotifications`; `popup`/`dropdown` модули; `utils/*` |
| 3.2 | Три уровня логов; ошибки зависели от уровня | Пять уровней; `error` печатается всегда; запрет логировать секреты |
| 4 | Мутации `SET_ROOM_KEY` и др.; геттер `idSettingsKey` | Фактические мутации/actions/getters; запрет `store.state` в компонентах |
| 5.1–5.2 | Минимум типов запросов; нет `accessError`, `settlePending` | Полная таблица протокола, порядок маршрутизации |
| 5.4 | «до 8 попыток» | Бесконечный реконнект с потолком 30 с, авто-`resume`, `refreshConfig` |
| 6 | `/dashboard`, `/smart-home`, `/users`; `IntroduceHome` | `/`, `/settings/:settingsType`, `/configuration`, `/change-password`; base `/app/`; шаги гарда с `mustChangePassword` |
| 7.1 | Комнаты `rRoom1` | `room01`, структура `group/_meta/sensors/system/setpoints`, парный номер датчик↔уставка |
| 7.2 | `config/clearKey` action; `dTemp1 → dTemp` | Только getter `clearKeySync`: `dTemp02 → Temp` |
| 7.4 | `authData`; `typeSettingsKey = 'schedule'` | `authSession`; допустимы `schedules/notifications/statistics`; список очищаемых при выходе |
| 8.1 | События `@eventsMainBody`, `@swipe-*`, `handleMainBodyEvent`; отправка 2500 мс | Фактические события; 300 мс (расхождение — п. 16) |
| 8.3–8.4 | `App.mounted` с авто-логином по паролю; `DashBoard.created` создаёт менеджер | `main.js` + watch в `App.vue`; пароль не хранится; менеджер создаётся в `App.vue` |
| 9.3 | `MainBody` следит за `forceUpdate` | `computed`, `forceUpdate` не используется |
| 10.1–10.2 | `'schedule'`, `'setpoints'`; `MUTATION_TYPES` | `'schedules'`; мутации без констант |
| 11 | Округление `.toFixed(1/3/0)` | Точность по шагу; `null → «—»`; МСК-время независимо от TZ |
| 12–13 | Запрет менять `App.mounted` | Запреты на `window.location`, секреты в логах, `<style>` в компонентах, кириллические ключи |
| 14 | Пример теста `redirectPath = '/dashboard'`; `tests/` | Актуальные маршруты и ветки гарда; особенности мокирования `websocket.js`; тест `parseMoscowDate` |
| 15, 16, 17 | — | Новые разделы: стили, расхождения, журнал |
| 2.2, 8.1, 8.4, 8.6 (вторая ревизия) | `GroupTabs` + группировка в `sortParams`; панель `MainSetpoint` с таймером бездействия | Вкладки-разделы главного экрана (`utils/mainTabs.js`, `mainViewTab`); `SetpointScreen`; `GroupTabs.vue`, `MainSetpoint.vue` и их стили удалены |
| 8.1 | `onScreenUpdateValue` всегда `setpoints/value` | Передаёт `request`/`valueTitle` исходного события (иначе правка расписания уходила как уставка) |
| 8.4 | Карточки без уставки выбирались и писали `room: 'common'` в payload | Только чтение; `common` исключён из списка комнат |
| 8.6.2 | Переключатель Десктоп/Мобильный; автоопределение писалось в `mobile_navigation` как ручной выбор («залипало») | Меню `Авто / Десктоп / Мобильный`, `deviceMode` только для явного выбора, слежение за устройством на лету; на ПК у экрана уставки нет −/+ |
| 15 | Шрифты экрана уставки отличались от плашки (нет `font-family` из-за Teleport) | Те же семейство, жирность, цвета и тон (`utils/tone.js`) |
| 1, 2, 4, 5, 6, 9, 10, 14, 15, 16 (ревизия 16.12.2026) | Express; мастер `ConFiguration`, `/configuration`, `VUE_APP_FEATURE_CONFIGURATION`; `userConfigRequest/Edit`; `websocket/disconnect`; `forceUpdate`, `UPDATE_LIMITS`, `SET_PERMIT_*`, `resetSettingsData` и др. неиспользуемые getters/actions; `ChangePassword.vue`; `global.localStorage`-мок; секции CSS 10 и 12 | Сервер — только WebSocket; неиспользуемый код удалён; `AppChangePassword` и обязательная смена временного пароля (п. 6.4, `sessionReady`); `UNKNOWN_REQUEST`, `FORBIDDEN_DID`, `MUST_CHANGE_PASSWORD`; пользователи — только через `authAdmin.js`; актуальный список тестов и приёмы мокирования; CSS без мастера и LEGACY |
| 1, 2, 4–8, 10, 11, 14–16 (ревизия 19.12.2026, версия 3.0.0) | Уведомления — списки в настройках (`addnotifications` …, `MainBodyNotifications`); меню с режимом устройства; `AppChangePassword`; `TIMEOUT` → `resume`; профиль с уровня 2 | Перенос из homeAutomation: уведомления по условиям с плашки, сценарии (выполняет сервер, журнал), режимы, свои названия, темы фона, страница «Настройки», профиль со сбросом пароля; временный пароль можно оставить; `TIMEOUT` → выход (модель Igumen); не перенесены видео, Telegram, устройства, сообщения, пользователи, `service` |
| 3.1, 8.1, 8.4, 10.3, 15, 16 (ревизия 16.12.2026, вторая) | Исключение для `AppProfile`; «300 мс — расхождение»; формат `common` не подтверждён; `302400` = «1 месяц»; `public/style.css`; таблица открытых вопросов | Options API без исключений; 300 мс подтверждено; `common` подтверждён `modbusMap.json`; `utils/savePeriod.js`; правила каркаса, hover, страниц и `public/`; открытых вопросов нет |
