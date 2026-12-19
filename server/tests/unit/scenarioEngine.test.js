// tests/unit/scenarioEngine.test.js
// Движок сценариев сервера: переходы then / else, режим «тест», ручное управление, режимы работы,
// оповещения, ограничение частоты, задержки, новые значения из <dID>.json и из рассылки.
// Файлы, команды и время — подделки в памяти.
'use strict';

const { createScenarioEngine } = require('../../services/scenarioEngine');

const SC_HEAT = {
  title: 'Обогрев',
  when: { point: { room: 'room01', item: 'dTemp01' }, op: 'lt', value: 18 },
  then: [{ set: { room: 'room01', item: 'sTemp01' }, value: 24 }],
  else: [{ set: { room: 'room01', item: 'sTemp01' }, value: 20 }],
};

function setup({ scenarios = { heat: SC_HEAT }, temp = 20, settings = {}, modes = ['home'] } = {}) {
  let t = Date.parse('2026-12-19T09:00:00Z');
  let files = { settings, scenarios };
  let config = {
    room01: {
      sensors: { dTemp01: { value: temp, lastUpdate: 'u0' } },
      setpoints: { sTemp01: { value: 20 } },
      system: { aLamp01: { value: false } },
    },
  };
  let stamp = 0;
  const execute = jest.fn(async () => ({ ok: true }));
  const notify = jest.fn(() => 1);
  const engine = createScenarioEngine({
    readScenarios: async () => files,
    readConfig: async () => config,
    getModes: async () => modes,
    execute,
    notify,
    listDIDs: async () => ['igumen'],
    now: () => t,
    tickMs: 1000,
  });
  const setTemp = (v) => {
    config = JSON.parse(JSON.stringify(config));
    config.room01.sensors.dTemp01 = { value: v, lastUpdate: `u${++stamp}` };
  };
  const commands = () => execute.mock.calls.map(([a]) => [a.message.request, a.message.payload.setKey || a.message.payload.item_name, a.message.payload.value]);
  const flush = () => new Promise((r) => setImmediate(r));
  return {
    engine, execute, notify, commands, setTemp, flush,
    advance: (ms) => { t += ms; },
    setScenarios: (s) => { files = s; },
  };
}

describe('scenarioEngine: переходы', () => {
  test('старт применяет текущее состояние; переход — then, обратно — else', async () => {
    const { engine, commands, setTemp, flush, execute } = setup({ temp: 20 });
    await engine.tick('igumen');
    await flush();
    expect(commands()).toEqual([['setpoints', 'sTemp01', 20]]); // onStart: apply → else
    expect(execute.mock.calls[0][0]).toMatchObject({
      dID: 'igumen', clientId: null,
      message: { type: 'post', request: 'setpoints', name: 'igumen', payload: { room: 'room01', setKey: 'sTemp01', key: 'Temp', source: 'scenario', scenario: 'heat' } },
    });

    setTemp(17);
    await engine.tick('igumen');
    await flush();
    expect(commands().at(-1)).toEqual(['setpoints', 'sTemp01', 24]);

    await engine.tick('igumen'); // условие не изменилось — команд нет
    await flush();
    expect(commands()).toHaveLength(2);
  });

  test('новое значение из рассылки (onPost) вычисляется сразу, без такта', async () => {
    const { engine, commands, flush } = setup({ temp: 20 });
    await engine.tick('igumen');
    await engine.onPost('igumen', { type: 'post', request: 'sensors', name: 'igumen', payload: { room: 'room01', item_name: 'dTemp01', item_value: '17' } });
    await flush();
    expect(commands().at(-1)).toEqual(['setpoints', 'sTemp01', 24]);
  });

  test('режим «тест»: только журнал, без команд', async () => {
    const { engine, execute, flush } = setup({ scenarios: { heat: { ...SC_HEAT, mode: 'test' } } });
    await engine.tick('igumen');
    await flush();
    expect(execute).not.toHaveBeenCalled();
    const { log, states } = engine.getLog('igumen');
    expect(log.some((e) => e.ev === 'тест' && e.text.includes('sTemp01'))).toBe(true);
    expect(states).toEqual([expect.objectContaining({ id: 'heat', active: false })]);
  });

  test('сценарий с ошибкой отключается, остальные работают', async () => {
    const bad = { title: 'x', when: { point: { room: 'room01', item: 'dNone' }, op: 'gt', value: 1 }, then: [{ notify: 'x' }] };
    const { engine, commands, flush } = setup({ scenarios: { heat: SC_HEAT, bad } });
    await engine.tick('igumen');
    await flush();
    expect(engine.getLog('igumen').invalid.bad[0]).toMatch(/не найдена/);
    expect(commands()).toHaveLength(1);
  });
});

describe('scenarioEngine: ручное управление', () => {
  test('после команды пользователя сценарий не трогает точку manualOverrideSec, затем применяет своё', async () => {
    const { engine, commands, setTemp, advance, flush } = setup({ temp: 20, settings: { manualOverrideSec: 600 } });
    await engine.tick('igumen');
    await engine.onManualCommand('igumen', { type: 'post', request: 'setpoints', name: 'igumen', payload: { room: 'room01', setKey: 'sTemp01', value: 26 } });
    setTemp(17);
    await engine.tick('igumen');
    await flush();
    expect(commands()).toHaveLength(1); // только старт
    expect(engine.getLog('igumen').log.some((e) => e.ev === 'пропуск' || e.ev === 'ручное управление')).toBe(true);

    advance(601 * 1000);
    await engine.tick('igumen');
    await flush();
    expect(commands().at(-1)).toEqual(['setpoints', 'sTemp01', 24]);
  });

  test('команда самого сценария ручным управлением не считается', async () => {
    const { engine } = setup();
    await engine.tick('igumen');
    await engine.onManualCommand('igumen', { type: 'post', request: 'setpoints', name: 'igumen', payload: { room: 'room01', setKey: 'sTemp01', value: 1, source: 'scenario' } });
    expect(engine.getLog('igumen').log.some((e) => e.ev === 'ручное управление')).toBe(false);
  });
});

describe('scenarioEngine: режимы, оповещения, задержки, частота', () => {
  test('условие «режим»: смена режима — переход', async () => {
    const guard = { title: 'Охрана', when: { mode: 'guard' }, then: [{ set: { room: 'room01', item: 'aLamp01' }, value: true }], else: [] };
    const { engine, commands, flush } = setup({ scenarios: { guard } });
    await engine.tick('igumen');
    await engine.onModes('igumen', ['guard']);
    await flush();
    expect(commands()).toEqual([['system', 'aLamp01', true]]);
  });

  test('оповещение — на переходе, не на старте; с уровнем', async () => {
    const alarm = {
      title: 'Холодно', when: { point: { room: 'room01', item: 'dTemp01' }, op: 'lt', value: 10 },
      then: [{ notify: 'В зале холодно', severity: 'alarm', level: 2 }],
    };
    const { engine, notify, setTemp } = setup({ scenarios: { alarm }, temp: 5 });
    await engine.tick('igumen');
    expect(notify).not.toHaveBeenCalled(); // старт без оповещений
    setTemp(15);
    await engine.tick('igumen');
    setTemp(5);
    await engine.tick('igumen');
    expect(notify).toHaveBeenCalledWith('igumen', expect.objectContaining({ title: 'Холодно', message: 'В зале холодно', severity: 'alarm', level: 2 }));
  });

  test('действие с задержкой выполняется по такту, если состояние не сменилось', async () => {
    const delayed = { ...SC_HEAT, then: [{ set: { room: 'room01', item: 'sTemp01' }, value: 24, delaySec: 60 }], else: [] };
    const { engine, commands, setTemp, advance, flush } = setup({ scenarios: { delayed }, temp: 20 });
    await engine.tick('igumen');
    setTemp(17);
    await engine.tick('igumen');
    await flush();
    expect(commands()).toEqual([]);
    advance(61 * 1000);
    await engine.tick('igumen');
    await flush();
    expect(commands()).toEqual([['setpoints', 'sTemp01', 24]]);
  });

  test('больше maxCommandsPerMin команд в точку — ограничение и предупреждение', async () => {
    const { engine, commands, notify, setTemp, flush } = setup({ settings: { maxCommandsPerMin: 2 }, temp: 20 });
    await engine.tick('igumen');
    for (const v of [17, 20, 17]) {
      setTemp(v);
      await engine.tick('igumen');
    }
    await flush();
    expect(commands()).toHaveLength(2);
    expect(notify).toHaveBeenCalledWith('igumen', expect.objectContaining({ severity: 'warning', level: 2 }));
  });
});

describe('scenarioEngine: загрузка и обход', () => {
  test('правка сценариев — разбор заново; удаление файла — состояние сбрасывается', async () => {
    const { engine, setScenarios } = setup();
    await engine.tick('igumen');
    expect(engine.getLog('igumen').states).toHaveLength(1);
    setScenarios({ scenarios: { heat: SC_HEAT, heat2: { ...SC_HEAT, title: 'Ещё' } } });
    await engine.onScenariosChanged('igumen');
    expect(engine.getLog('igumen').states.map((s) => s.id).sort()).toEqual(['heat', 'heat2']);
    setScenarios(null);
    await engine.onScenariosChanged('igumen');
    expect(engine.getLog('igumen').states).toEqual([]);
  });

  test('onPost для объекта без сценариев ничего не делает', async () => {
    const { engine, execute } = setup();
    await engine.onPost('other', { type: 'post', request: 'sensors', payload: { room: 'r', item_name: 'x', item_value: 1 } });
    expect(execute).not.toHaveBeenCalled();
  });

  test('ошибка команды — в журнал сценария', async () => {
    const { engine, execute, flush } = setup();
    execute.mockResolvedValue({ ok: false, error: 'Устройство не ответило', code: 'TIMEOUT' });
    await engine.tick('igumen');
    await flush();
    await flush();
    expect(engine.getLog('igumen').log.some((e) => e.ev === 'ошибка команды' && e.text.includes('Устройство не ответило'))).toBe(true);
  });

  test('start / stop: обход по таймеру', async () => {
    jest.useFakeTimers();
    try {
      const { engine } = setup();
      const spy = jest.spyOn(engine, 'tick');
      engine.start();
      await jest.advanceTimersByTimeAsync(2500);
      engine.stop();
      expect(engine.getLog('igumen').running).toBe(false);
      spy.mockRestore();
    } finally {
      jest.useRealTimers();
    }
  });
});
