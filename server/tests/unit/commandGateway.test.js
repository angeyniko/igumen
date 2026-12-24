// tests/unit/commandGateway.test.js
// Единый механизм команд: проверка уставки, мост Modbus (результат устройства) или handlePost + рассылка.
'use strict';

const { createCommandGateway } = require('../../services/commandGateway');

const msg = (request = 'setpoints', payload = { room: 'room01', setKey: 'sTemp01', key: 'Temp', value: 22 }) =>
  ({ type: 'post', request, name: 'igumen', payload });

const CONFIG = { init: { limits: { Temp: { low: 8, high: 36, step: 0.5 } } } };

function setup({
  bridgeHandles = false, bridgeResult = { ok: true, value: 22 }, postResult = { ok: true, forward: true }, timeoutMs = 50,
  getLevel,
} = {}) {
  const handlePost = jest.fn(async () => postResult);
  const broadcast = jest.fn();
  const sendError = jest.fn();
  const onCommand = jest.fn();
  const bridge = {
    name: 'modbus',
    enabled: () => true,
    handleCommand: jest.fn((clientId, message, { onResult }) => {
      if (!bridgeHandles) return false;
      if (bridgeResult) setImmediate(() => onResult(bridgeResult));
      return true;
    }),
  };
  const gw = createCommandGateway({
    handlePost,
    broadcast,
    bridges: [{ name: 'off', enabled: () => false, handleCommand: jest.fn() }, bridge],
    readConfig: async () => CONFIG,
    sendError,
    onCommand,
    getLevel,
    timeoutMs,
  });
  return { gw, handlePost, broadcast, bridge, sendError, onCommand };
}

describe('commandGateway', () => {
  test('не тег Modbus: handlePost, затем рассылка остальным клиентам dID (отправитель исключается)', async () => {
    const { gw, handlePost, broadcast, onCommand } = setup();
    const res = await gw.execute({ dID: 'igumen', message: msg(), clientId: 'c1' });
    expect(res).toEqual({ ok: true, error: undefined, code: undefined, via: 'config' });
    expect(onCommand).toHaveBeenCalledWith('igumen', msg(), 'c1');
    expect(handlePost).toHaveBeenCalledWith('c1', msg());
    expect(broadcast).toHaveBeenCalledWith('c1', 'igumen', msg());
  });

  test('без соединения (движок сценариев): clientId null — рассылка всем клиентам dID', async () => {
    const { gw, broadcast, onCommand } = setup();
    await gw.execute({ dID: 'igumen', message: msg() });
    expect(onCommand).toHaveBeenCalledWith('igumen', msg(), null);
    expect(broadcast).toHaveBeenCalledWith(null, 'igumen', msg());
  });

  test('ошибка handlePost — результат с ошибкой, без рассылки', async () => {
    const { gw, broadcast } = setup({ postResult: { ok: false, forward: false, error: 'нет комнаты', code: 'SETPOINT_ERROR' } });
    expect(await gw.execute({ dID: 'igumen', message: msg() }))
      .toEqual({ ok: false, error: 'нет комнаты', code: 'SETPOINT_ERROR', via: 'config' });
    expect(broadcast).not.toHaveBeenCalled();
  });

  test('уставка вне лимитов: ни в устройство, ни в файл; ошибка отправителю', async () => {
    const { gw, bridge, handlePost, sendError } = setup({ bridgeHandles: true });
    const res = await gw.execute({ dID: 'igumen', message: msg('setpoints', { room: 'room01', setKey: 'sTemp01', key: 'Temp', value: 99 }), clientId: 'c1' });
    expect(res).toMatchObject({ ok: false, code: 'OUT_OF_RANGE' });
    expect(sendError).toHaveBeenCalledWith('c1', 'igumen', 'setpointError', expect.objectContaining({ code: 'OUT_OF_RANGE' }));
    expect(bridge.handleCommand).not.toHaveBeenCalled();
    expect(handlePost).not.toHaveBeenCalled();
  });

  test('тег Modbus: результат устройства, handlePost и рассылка не вызываются (мост делает сам)', async () => {
    const { gw, handlePost, broadcast, bridge } = setup({ bridgeHandles: true });
    expect(await gw.execute({ dID: 'igumen', message: msg(), clientId: 'c1' })).toEqual({ ok: true, value: 22, via: 'modbus' });
    expect(bridge.handleCommand).toHaveBeenCalledWith('c1', msg(), { onResult: expect.any(Function), level: null });
    expect(handlePost).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  test('мосту передаётся уровень автора команды; у сценария (без соединения) — null', async () => {
    const getLevel = jest.fn(() => 2);
    const { gw, bridge } = setup({ bridgeHandles: true, getLevel });
    await gw.execute({ dID: 'igumen', message: msg(), clientId: 'c1' });
    expect(getLevel).toHaveBeenCalledWith('c1');
    expect(bridge.handleCommand.mock.calls[0][2].level).toBe(2);
    await gw.execute({ dID: 'igumen', message: msg() });
    expect(bridge.handleCommand.mock.calls[1][2].level).toBeNull();
    expect(getLevel).toHaveBeenCalledTimes(1);
  });

  test('устройство не ответило — TIMEOUT', async () => {
    const { gw } = setup({ bridgeHandles: true, bridgeResult: null });
    expect(await gw.execute({ dID: 'igumen', message: msg() })).toMatchObject({ ok: false, code: 'TIMEOUT', via: 'modbus' });
  });

  test('запросы не к точкам (расписания, режимы, сценарии): мимо мостов; рассылка — только если forward', async () => {
    const { gw, bridge, broadcast, handlePost } = setup({ bridgeHandles: true, postResult: { ok: true, forward: false } });
    await gw.execute({ dID: 'igumen', message: msg('modes', { mode: 'guard', on: true }), clientId: 'c1' });
    expect(bridge.handleCommand).not.toHaveBeenCalled();
    expect(handlePost).toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });
});
