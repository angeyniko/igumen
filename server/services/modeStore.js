// services/modeStore.js
// Режимы работы объекта (docs/modes.md): <DATA_DIR>/<dID>_modes.json
//   { active: ["home"], changedAt, changedBy, source, history: [{ t, by, source, mode, on, active }] }
//
// Режимы: home — «Все дома», guard — «Охрана», eco — «Эко», normal — «Норма».
// Можно включить несколько, кроме взаимоисключающих пар (EXCLUSIVE): включение режима выключает
// его пару. Ни одного включённого режима — допустимо.
// «Все дома» включается только при ПЕРВОМ создании файла. Дальше режимы всегда читаются из файла:
// после перезапуска сервера (или пропадания питания) охрана не снимается сама.
//
// Условия сценариев на режимы вычисляет движок сценариев сервера (services/scenarioEngine.js),
// условия уведомлений — notificationService.
'use strict';

const { readFileIfExists, updateConfig } = require('./configStore');

const MODES = [
  { id: 'home', title: 'Все дома', icon: '🏠' },
  { id: 'guard', title: 'Охрана', icon: '🛡️' },
  { id: 'eco', title: 'Эко', icon: '🌿' },
  { id: 'normal', title: 'Норма', icon: '☀️' },
];
const MODE_IDS = MODES.map((m) => m.id);
const EXCLUSIVE = [['home', 'guard'], ['eco', 'normal']];
const DEFAULT_ACTIVE = ['home'];
const HISTORY_SIZE = 50;
const SOURCES = ['app', 'cli', 'default'];

const titleOf = (id) => MODES.find((m) => m.id === id)?.title || id;
const partnersOf = (id) => EXCLUSIVE.filter((pair) => pair.includes(id)).flat().filter((x) => x !== id);

function storeError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// Порядок — как в MODES, без повторов и неизвестных id
const normalize = (list) => MODE_IDS.filter((id) => (list || []).includes(id));

// Набор режимов без противоречий: null — всё в порядке, иначе текст ошибки
function conflictOf(active) {
  const pair = EXCLUSIVE.find(([a, b]) => active.includes(a) && active.includes(b));
  return pair ? `режимы «${titleOf(pair[0])}» и «${titleOf(pair[1])}» не включаются вместе` : null;
}

function createModeStore({ now = () => new Date().toISOString() } = {}) {
  const valid = (data) => data && Array.isArray(data.active);
  const initial = () => ({
    active: [...DEFAULT_ACTIVE], changedAt: now(), changedBy: null, source: 'default', history: [],
  });

  async function read(dID) {
    const file = await readFileIfExists(dID, 'modes');
    if (!file || !valid(file.data)) return null;
    return { ...file.data, active: normalize(file.data.active) };
  }

  // Режимы объекта; файла нет — создаётся с «Все дома» (единственный раз)
  async function get(dID) {
    const cur = await read(dID);
    if (cur) return cur;
    const { data } = await updateConfig(dID, 'modes', (draft) => {
      if (valid(draft)) return { skipWrite: true }; // файл успели создать параллельно
      Object.assign(draft, initial());
      return null;
    });
    return { ...data, active: normalize(data.active) };
  }

  // Изменение: { mode, on } — включить / выключить один режим (пара выключается сама);
  // { active: [...] } — весь набор (противоречие — ошибка). Возвращает { state, changed, off, prev }
  async function change(dID, request = {}, actor = null, source = 'app') {
    let result = null;
    await updateConfig(dID, 'modes', (draft) => {
      const cur = valid(draft) ? { ...draft, active: normalize(draft.active) } : initial();
      let next;
      let off = [];
      if (request.mode !== undefined) {
        if (!MODE_IDS.includes(request.mode)) throw storeError('BAD_MODE', `Неизвестный режим: ${request.mode}`);
        if (typeof request.on !== 'boolean') throw storeError('BAD_MODE', 'on — true или false');
        if (request.on) {
          off = partnersOf(request.mode).filter((id) => cur.active.includes(id));
          next = normalize([...cur.active.filter((id) => !off.includes(id)), request.mode]);
        } else {
          next = cur.active.filter((id) => id !== request.mode);
        }
      } else if (Array.isArray(request.active)) {
        const unknown = request.active.filter((id) => !MODE_IDS.includes(id));
        if (unknown.length) throw storeError('BAD_MODE', `Неизвестный режим: ${unknown.join(', ')}`);
        next = normalize(request.active);
        const conflict = conflictOf(next);
        if (conflict) throw storeError('MODE_CONFLICT', `Нельзя: ${conflict}`);
      } else {
        throw storeError('BAD_MODE', 'Нужно { mode, on } или { active: [...] }');
      }
      if (next.join() === cur.active.join()) {
        result = { state: cur, changed: false, off: [], prev: cur.active };
        // Файла не было — создаём его с текущими (по умолчанию) режимами
        if (valid(draft)) return { skipWrite: true };
        Object.assign(draft, cur);
        return null;
      }

      const t = now();
      const by = actor?.username || null;
      const src = SOURCES.includes(source) ? source : 'app';
      const entry = { t, by, source: src, active: next };
      if (request.mode !== undefined) Object.assign(entry, { mode: request.mode, on: request.on });
      const history = [entry, ...(cur.history || [])].slice(0, HISTORY_SIZE);
      const state = { active: next, changedAt: t, changedBy: by, source: src, history };
      for (const k of Object.keys(draft)) delete draft[k];
      Object.assign(draft, state);
      result = { state, changed: true, off, prev: cur.active };
      return null;
    });
    return result;
  }

  return { read, get, change };
}

// Текст для журнала: «Охрана включена (Все дома выключен)»
function describeChange({ mode, on, off = [] }, active) {
  if (mode) {
    const base = `${titleOf(mode)} — ${on ? 'включён' : 'выключен'}`;
    return off.length ? `${base} (${off.map(titleOf).join(', ')} — выключен)` : base;
  }
  return `режимы: ${active.length ? active.map(titleOf).join(', ') : 'ни один не выбран'}`;
}

module.exports = {
  createModeStore, MODES, MODE_IDS, EXCLUSIVE, DEFAULT_ACTIVE, titleOf, partnersOf, conflictOf, describeChange,
};
