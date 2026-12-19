// services/scenarioEngine.js
// Движок сценариев сервера (docs/scenarios.md). Условия и их вычисление — scenarioRules.js.
//
//   <dID>_scenarios.json ─▶ reload ─▶ compile (точки — из <dID>.json)
//   <dID>.json (значения) ─▶ tick: раз в SCENARIO_TICK_MS — время суток, forSec, stale,
//                             задержки, повторы, новые значения из файла
//   broadcast (данные NodeRED / Modbus TCP / Modbus RTU, команды) ─▶ onPost: новое значение сразу
//   команда пользователя (commandGateway, clientId ≠ null) ─▶ onManualCommand: сценарии не трогают
//                             точку manualOverrideSec секунд
//   смена режима (modeService) ─▶ onModes: точки mode|<id>
//
// Действия выполняются по переходу условия: стало истинным — then, ложным — else.
//   set    → commandGateway.execute (Modbus TCP / RTU или запись в <dID>.json + рассылка),
//            как команда пользователя, но без переопределения сценариев (source: 'scenario');
//   notify → post/scenarioNotify во все окна объекта с уровнем ≥ level.
// Журнал (последние LOG_SIZE записей) — get/scenarioLog.
'use strict';

const fs = require('fs').promises;
const path = require('path');
const WebSocket = require('ws');
const logger = require('./logger.js');
const SCN = require('./scenarioRules.js');

const STARTUP_GRACE_MS = 60 * 1000; // после старта onUnknown: 'else' не срабатывает, ждём данные
const LOG_SIZE = 200;
const DEFAULT_TICK_MS = 5000;

const firstOf = (v) => (Array.isArray(v) ? v[0] : v);
const itemKey = (request, room, item) => `${request}|${room}|${item}`;
// sTemp01 → Temp: ключ лимитов уставки, как у клиента (clearKey)
const limitKey = (setKey) => String(setKey).slice(1).replace(/\d+$/, '');

function createScenarioEngine({
  readScenarios,              // async (dID) => { settings, scenarios } | null
  readConfig,                 // async (dID) => объект <dID>.json | null
  getModes = async () => null, // async (dID) => ['home', …]
  execute,                    // async ({ dID, message, clientId }) => { ok, error?, code? }
  notify = () => 0,           // (dID, { title, message, severity, level, scenario }) => отправлено окон
  listDIDs = async () => [],  // dID, у которых есть файл сценариев
  now = Date.now,
  tickMs = DEFAULT_TICK_MS,
}) {
  const states = new Map();   // dID -> состояние движка объекта
  const chains = new Map();   // dID -> Promise: события одного dID строго по очереди
  let timer = null;
  let running = false;

  function queue(dID, fn) {
    const prev = chains.get(dID) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    chains.set(dID, run);
    run.finally(() => { if (chains.get(dID) === run) chains.delete(dID); }).catch(() => {});
    return run;
  }

  function newState(dID) {
    return {
      dID, raw: null, compiled: null, nr: { points: Object.create(null) }, pointsSig: '',
      startedAt: now(), values: Object.create(null), seen: Object.create(null),
      st: Object.create(null), claims: Object.create(null), rate: Object.create(null), rateWarned: Object.create(null),
      modes: null, log: [],
    };
  }

  function log(S, id, ev, text, important = true) {
    const e = { t: new Date(now()).toISOString(), id, ev, text };
    S.log.push(e);
    if (S.log.length > LOG_SIZE) S.log.splice(0, S.log.length - LOG_SIZE);
    if (important) logger.logInfoMessage(`[scenarioEngine] - ${S.dID}/${id}: ${ev} — ${text}`);
  }

  const findSc = (S, id) => (S.compiled ? S.compiled.list.find((x) => x.id === id) : null);

  // ── Загрузка сценариев ────────────────────────────────────────────────
  function load(S, raw, source) {
    const prev = S.compiled;
    S.raw = raw;
    const c = SCN.compile(raw, S.nr);
    // Состояние неизменённых сценариев сохраняется; изменённые и удалённые начинают заново
    for (const id of Object.keys(S.st)) {
      if (!prev || !c.raws[id] || prev.raws[id] !== c.raws[id] || !c.list.find((x) => x.id === id)) delete S.st[id];
    }
    for (const [key, cl] of Object.entries(S.claims)) {
      if (cl.by !== 'manual' && !S.st[cl.by]) delete S.claims[key];
    }
    S.compiled = c;
    for (const [id, errs] of Object.entries(c.invalid)) log(S, id, 'ошибка', `${errs.join('; ')} — отключён`);
    log(S, '*', 'загружено', `${source}: сценариев ${c.list.length}, с ошибками ${Object.keys(c.invalid).length}`);
  }

  // Новые значения из <dID>.json; новые точки — повод разобрать сценарии заново
  async function syncConfig(S) {
    let config = null;
    try {
      config = await readConfig(S.dID);
    } catch (e) {
      logger.logErrorMessage(`[scenarioEngine] - ${S.dID}: чтение конфигурации: ${e.message}`);
      return [];
    }
    if (!config) return [];
    const points = SCN.pointsOf(config);
    const sig = Object.keys(points).sort().join(',');
    if (sig !== S.pointsSig) {
      S.pointsSig = sig;
      S.nr = { points };
      if (S.raw) load(S, S.raw, 'новые точки конфигурации');
    }
    const changed = [];
    const t = now();
    for (const [key, { value, stamp }] of Object.entries(SCN.valuesOf(config))) {
      if (S.seen[key] === stamp) continue;
      S.seen[key] = stamp;
      const prev = S.values[key];
      if (!prev || prev.value !== value) changed.push(key);
      S.values[key] = { value, ts: t };
    }
    return changed;
  }

  // Режимы → точки mode|<id>; ключи, значение которых изменилось
  function applyModes(S, active, source) {
    const ts = now();
    const changed = [];
    for (const [key, value] of Object.entries(SCN.modeValues(active))) {
      const prev = S.values[key];
      if (!prev || prev.value !== value) changed.push(key);
      S.values[key] = { value, ts };
    }
    S.modes = (Array.isArray(active) ? active : []).filter((id) => SCN.MODES.includes(id));
    if (changed.length) log(S, '*', 'режимы', `${source}: ${S.modes.length ? S.modes.join(', ') : 'ни один не выбран'}`, false);
    return changed;
  }

  // ── Команды ───────────────────────────────────────────────────────────
  // Точку держит сценарий старшего приоритета, пока его состояние не сменилось;
  // после ручной команды — каждый сценарий ждёт свой manualOverrideSec
  function blockedBy(S, sc, key) {
    const cl = S.claims[key];
    if (!cl) return null;
    if (cl.by === 'manual') return now() - cl.ts < sc.opt.overrideSec * 1000 ? 'ручное управление' : null;
    if (cl.by === sc.id || cl.priority <= sc.priority) return null;
    const holder = findSc(S, cl.by);
    const hs = S.st[cl.by];
    return holder && holder.enabled && hs && hs.active === cl.state ? `сценарий «${holder.title}»` : null;
  }

  // Сценарий снова применяет текущее состояние к точке (точку отпустили)
  function reapply(S, sc, key) {
    const st = S.st[sc.id];
    if (!sc.enabled || !st || st.active === null) return;
    for (const act of (st.active ? sc.then : sc.else)) {
      if (act && act.k === 'set' && act.key === key && !act.delaySec) execSet(S, sc, act, st.active);
    }
  }

  function releaseClaims(S, sc, state) {
    const keep = new Set((state ? sc.then : sc.else).filter((a) => a && a.k === 'set').map((a) => a.key));
    const freed = [];
    for (const [key, cl] of Object.entries(S.claims)) {
      if (cl.by === sc.id && !keep.has(key)) {
        delete S.claims[key];
        freed.push(key);
      }
    }
    return freed;
  }

  function rateOk(S, key, settings) {
    const t = now();
    const list = (S.rate[key] || []).filter((x) => t - x < 60000);
    S.rate[key] = list;
    if (list.length < settings.maxCommandsPerMin) {
      list.push(t);
      delete S.rateWarned[key];
      return true;
    }
    return false;
  }

  function commandFor(S, key, value, sc) {
    const [request, room, item] = key.split('|');
    const payload = { room, value, item_value: value, source: 'scenario', scenario: sc.id };
    if (request === 'setpoints') Object.assign(payload, { setKey: item, key: limitKey(item) });
    else Object.assign(payload, { item_name: item });
    return { type: 'post', request, name: S.dID, payload };
  }

  function execSet(S, sc, act, state) {
    const [, room, item] = act.key.split('|');
    const why = blockedBy(S, sc, act.key);
    if (why) {
      log(S, sc.id, 'пропуск', `${room}/${item}: точку держит ${why}`, false);
      return;
    }
    const value = SCN.actionValue(act, S.values);
    if (value === undefined) {
      log(S, sc.id, 'пропуск', `${room}/${item}: нет значения источника`);
      return;
    }
    if (sc.mode === 'test') {
      log(S, sc.id, 'тест', `${room}/${item} ← ${JSON.stringify(value)}`);
      return;
    }
    const settings = S.compiled.settings;
    if (!rateOk(S, act.key, settings)) {
      if (!S.rateWarned[act.key]) {
        S.rateWarned[act.key] = true;
        notify(S.dID, {
          title: 'Сценарии', severity: 'warning', level: 2, scenario: sc.id,
          message: `Слишком частые команды в ${room}/${item} (больше ${settings.maxCommandsPerMin} в минуту) — проверьте сценарии`,
        });
      }
      log(S, sc.id, 'ограничение', `${item}: больше ${settings.maxCommandsPerMin} команд в минуту`);
      return;
    }
    S.claims[act.key] = { by: sc.id, priority: sc.priority, state, ts: now() };
    log(S, sc.id, 'команда', `${room}/${item} ← ${JSON.stringify(value)}`);
    Promise.resolve()
      .then(() => execute({ dID: S.dID, message: commandFor(S, act.key, value, sc), clientId: null }))
      .then((r) => {
        if (r && r.ok === false) log(S, sc.id, 'ошибка команды', `${room}/${item}: ${r.error || r.code || 'не выполнено'}`);
      })
      .catch((e) => log(S, sc.id, 'ошибка команды', `${room}/${item}: ${e.message}`));
  }

  function exec(S, sc, act, state, flags = {}) {
    if (act.k === 'set') return execSet(S, sc, act, state);
    if (act.k === 'notify') {
      if (flags.start || flags.repeat) return undefined; // оповещения — только на настоящем переходе
      if (sc.mode === 'test') return log(S, sc.id, 'тест', `оповещение: ${act.text}`);
      notify(S.dID, { title: sc.title, message: act.text, severity: act.severity, level: act.level, scenario: sc.id });
      log(S, sc.id, 'оповещение', act.text);
    }
    return undefined;
  }

  function runActions(S, sc, st, state, flags) {
    st.lastRun = now();
    for (const act of (state ? sc.then : sc.else)) {
      if (!act) continue;
      if (act.delaySec > 0) {
        if (!flags.repeat) st.pending.push({ at: now() + act.delaySec * 1000, act, state }); // повтор отложенные не трогает
        continue;
      }
      exec(S, sc, act, state, flags);
    }
  }

  // ── Вычисление сценария ───────────────────────────────────────────────
  function step(S, sc) {
    if (!sc.enabled) return;
    const t = now();
    const st = S.st[sc.id] = S.st[sc.id] || { active: null, since: t, mem: {}, pending: [], lastRun: 0 };
    const settings = S.compiled.settings;
    let r = SCN.evaluate(sc.when, { values: S.values, now: t, tzOffsetMin: settings.tzOffsetMin, startedAt: S.startedAt, mem: st.mem });
    if (r === null) {
      if (sc.opt.onUnknown !== 'else' || t - S.startedAt < STARTUP_GRACE_MS) return;
      r = false;
    }
    if (st.active === null) {
      st.active = r;
      st.since = t;
      log(S, sc.id, r ? 'старт: активен' : 'старт: неактивен', sc.opt.onStart === 'apply' ? 'применено' : 'без действий');
      if (sc.opt.onStart === 'apply') runActions(S, sc, st, r, { start: true });
      return;
    }
    if (r !== st.active) {
      const hold = (st.active ? sc.opt.minOnSec : sc.opt.minOffSec) * 1000;
      if (t - st.since < hold) return; // минимальное время в состоянии
      st.active = r;
      st.since = t;
      st.pending = st.pending.filter((p) => p.state === r); // отложенные действия прежнего состояния отменяются
      log(S, sc.id, r ? 'сработал' : 'отпустил', r ? 'then' : 'else');
      const freed = releaseClaims(S, sc, r);
      runActions(S, sc, st, r, {});
      // Освобождённые точки применяют другие сценарии (старший приоритет — первым)
      for (const key of freed) {
        for (const other of S.compiled.list) if (other !== sc && other.targets.includes(key) && !S.claims[key]) reapply(S, other, key);
      }
      return;
    }
    if (sc.opt.repeatSec > 0 && t - st.lastRun >= sc.opt.repeatSec * 1000) runActions(S, sc, st, r, { repeat: true });
  }

  function runPending(S) {
    const t = now();
    for (const sc of S.compiled.list) {
      const st = S.st[sc.id];
      if (!st || !st.pending.length) continue;
      const due = st.pending.filter((p) => p.at <= t);
      st.pending = st.pending.filter((p) => p.at > t);
      for (const p of due) if (p.state === st.active && sc.enabled) exec(S, sc, p.act, p.state, {});
    }
  }

  // Окончилось ручное управление для сценария → он применяет своё состояние к точке
  function expireManual(S) {
    const t = now();
    for (const [key, cl] of Object.entries(S.claims)) {
      if (cl.by !== 'manual') continue;
      const users = S.compiled.list.filter((sc) => sc.targets.includes(key));
      for (const sc of users) {
        if (cl.done.includes(sc.id) || t - cl.ts < sc.opt.overrideSec * 1000) continue;
        cl.done.push(sc.id);
        reapply(S, sc, key);
        if (S.claims[key] !== cl) break; // точку занял сценарий
      }
      if (S.claims[key] === cl && users.every((sc) => cl.done.includes(sc.id))) delete S.claims[key];
    }
  }

  function evaluateAll(S, changedKeys = null) {
    if (!S.compiled) return;
    for (const sc of S.compiled.list) {
      if (!changedKeys || sc.refs.some((k) => changedKeys.includes(k))) step(S, sc);
    }
  }

  // ── Состояние dID ─────────────────────────────────────────────────────
  // Первое обращение: сценарии, конфигурация и режимы объекта
  async function ensure(dID) {
    let S = states.get(dID);
    if (S) return S;
    const raw = await readScenarios(dID);
    if (!raw) return null;
    S = newState(dID);
    states.set(dID, S);
    await syncConfig(S);
    load(S, raw, 'файл');
    try {
      const active = await getModes(dID);
      if (Array.isArray(active)) applyModes(S, active, 'файл режимов');
    } catch (e) {
      logger.logErrorMessage(`[scenarioEngine] - ${dID}: режимы: ${e.message}`);
    }
    return S;
  }

  function parseCommand(message) {
    const p = message?.payload || {};
    const request = message?.request;
    if (!SCN.REQUESTS.includes(request)) return null;
    const room = firstOf(p.room);
    const item = request === 'setpoints'
      ? (p.setKey || p.item_name || (p.key !== undefined ? `s${p.key}` : null))
      : (p.item_name || p.key || null);
    if (!room || !item) return null;
    const raw = p.item_value !== undefined ? firstOf(p.item_value) : p.value;
    return { key: itemKey(request, room, item), room, item, value: raw === undefined ? undefined : SCN.normalize(raw), source: p.source };
  }

  // ── События ───────────────────────────────────────────────────────────
  // Таймер: новые значения из файла, ручное управление, задержки, все сценарии
  function tick(dID) {
    return queue(dID, async () => {
      const S = await ensure(dID);
      if (!S || !S.compiled) return;
      await syncConfig(S);
      expireManual(S);
      runPending(S);
      evaluateAll(S);
    });
  }

  // Значение пришло от устройства или командой (broadcast): сценарии с этой точкой — сразу
  function onPost(dID, message) {
    if (!states.has(dID)) return Promise.resolve();
    const cmd = parseCommand(message);
    if (!cmd || cmd.value === undefined) return Promise.resolve();
    return queue(dID, async () => {
      const S = states.get(dID);
      if (!S) return;
      const prev = S.values[cmd.key];
      S.values[cmd.key] = { value: cmd.value, ts: now() };
      if (!prev || prev.value !== cmd.value) evaluateAll(S, [cmd.key]);
    });
  }

  // Команда пользователя: сценарии не меняют точку manualOverrideSec секунд
  function onManualCommand(dID, message) {
    const cmd = parseCommand(message);
    if (!cmd || cmd.source === 'scenario') return Promise.resolve();
    return queue(dID, async () => {
      const S = await ensure(dID);
      if (!S || !S.compiled) return;
      const users = S.compiled.list.filter((sc) => sc.targets.includes(cmd.key));
      if (!users.length) return;
      S.claims[cmd.key] = { by: 'manual', ts: now(), done: [] };
      const sec = Math.max(...users.map((sc) => sc.opt.overrideSec));
      log(S, '*', 'ручное управление', `${cmd.room}/${cmd.item}: сценарии не меняют точку до ${Math.round(sec / 60)} мин (у каждого свой срок)`);
    });
  }

  function onModes(dID, active) {
    return queue(dID, async () => {
      const S = await ensure(dID);
      if (!S) return;
      const changed = applyModes(S, active, 'приложение');
      if (changed.length) evaluateAll(S, changed);
    });
  }

  // Файл сценариев изменился (scenarioService): разобрать заново и вычислить все
  function onScenariosChanged(dID) {
    return queue(dID, async () => {
      const raw = await readScenarios(dID);
      const S = states.get(dID);
      if (!S) {
        if (raw) await ensure(dID).then((s) => s && evaluateAll(s));
        return;
      }
      if (!raw) {
        states.delete(dID);
        return;
      }
      load(S, raw, 'приложение');
      evaluateAll(S);
    });
  }

  // Журнал и состояние сценариев объекта (get/scenarioLog)
  function getLog(dID, limit = 50) {
    const S = states.get(dID);
    if (!S || !S.compiled) return { running: Boolean(timer), states: [], invalid: {}, log: [] };
    return {
      running: Boolean(timer),
      states: S.compiled.list.map((sc) => {
        const st = S.st[sc.id] || {};
        return {
          id: sc.id,
          active: st.active === undefined ? null : st.active,
          since: st.since ? new Date(st.since).toISOString() : null,
          pending: (st.pending || []).length,
        };
      }),
      invalid: S.compiled.invalid,
      log: S.log.slice(-limit).reverse(),
    };
  }

  async function tickAll() {
    if (running) return;
    running = true;
    try {
      const dIDs = new Set([...(await listDIDs()), ...states.keys()]);
      for (const dID of dIDs) {
        try {
          await tick(dID);
        } catch (e) {
          logger.logErrorMessage(`[scenarioEngine] - ${dID}: ${e.message}`);
        }
      }
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer) return;
    const run = () => tickAll().catch((e) => logger.logErrorMessage(`[scenarioEngine] - обход: ${e.message}`));
    timer = setInterval(run, tickMs);
    timer.unref?.();
    run();
    logger.logInfoMessage(`[scenarioEngine] - запущен, такт ${tickMs} мс`);
  }

  function stop() {
    clearInterval(timer);
    timer = null;
  }

  return { start, stop, tick, tickAll, onPost, onManualCommand, onModes, onScenariosChanged, getLog, _states: states };
}

// ── Зависимости сервера ─────────────────────────────────────────────────
async function listScenarioDIDs() {
  const { resolveConfigPath } = require('./configStore');
  const dir = path.dirname(resolveConfigPath('x', 'scenarios'));
  let names;
  try {
    names = await fs.readdir(dir);
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  return names
    .map((n) => /^([A-Za-z0-9_-]{1,64})_scenarios\.json$/.exec(n))
    .filter(Boolean)
    .map((m) => m[1]);
}

// Оповещение сценария — во все окна объекта с уровнем не ниже level
function notifyVue(dID, payload) {
  const wsManager = require('../classes/wsManager.js');
  const auth = require('./auth.js');
  const raw = JSON.stringify({
    type: 'post', request: 'scenarioNotify', name: dID, payload: { ...payload, time: new Date().toISOString() },
  });
  let sent = 0;
  for (const { clientId, connection } of wsManager.getUserConnections('VUE_connections', dID)) {
    const s = auth.getSession(clientId);
    if (!s || s.dID !== dID || s.level < (payload.level || 1)) continue;
    if (!connection.ws || connection.ws.readyState !== WebSocket.OPEN) continue;
    try {
      connection.ws.send(raw);
      sent++;
    } catch (e) {
      logger.logErrorMessage(`[scenarioEngine] - оповещение → ${clientId}: ${e.message}`);
    }
  }
  return sent;
}

let instance = null;
let executor = null;

// commandGateway создаёт serverapp: движок получает его при запуске
function setExecutor(fn) {
  executor = fn;
}

function get() {
  if (!instance) {
    const { readFileIfExists } = require('./configStore');
    const tick = parseInt(process.env.SCENARIO_TICK_MS, 10);
    instance = createScenarioEngine({
      readScenarios: async (dID) => (await readFileIfExists(dID, 'scenarios'))?.data || null,
      readConfig: async (dID) => (await readFileIfExists(dID, 'config'))?.data || null,
      getModes: async (dID) => require('./modeService.js').get().getActive(dID),
      execute: (args) => {
        if (!executor) return Promise.resolve({ ok: false, error: 'Команды недоступны', code: 'NO_GATEWAY' });
        return executor(args);
      },
      notify: notifyVue,
      listDIDs: listScenarioDIDs,
      tickMs: Number.isFinite(tick) && tick >= 1000 ? tick : DEFAULT_TICK_MS,
    });
  }
  return instance;
}

module.exports = { createScenarioEngine, get, setExecutor, DEFAULT_TICK_MS };
