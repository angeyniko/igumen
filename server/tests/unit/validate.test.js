// tests/unit/validate.test.js
const {
  validType,
  validPost,
  isSafeKey,
  assertSafeKeys,
  checkSetpointValue,
  redactMessage,
} = require('../../services/validate');

describe('validType / validPost', () => {
  test('принимает известный type', () => {
    expect(validType({ type: 'get' }).error).toBeUndefined();
  });

  test('отклоняет неизвестный type', () => {
    expect(validType({ type: 'hack' }).error).toBeDefined();
  });

  test('post требует request, name и payload-объект', () => {
    expect(validPost({ type: 'post', request: 'x', name: 'd', payload: {} }).status).toBe('ok');
    expect(validPost({ type: 'post', request: 'x', name: 'd' }).error).toBeDefined();
    expect(validPost({ type: 'post', request: 'x', name: 'd', payload: 'str' }).error).toBeDefined();
  });
});

describe('isSafeKey / assertSafeKeys', () => {
  test.each(['__proto__', 'constructor', 'prototype', '', 'x'.repeat(129), 5, null])(
    'запрещает %p',
    (key) => expect(isSafeKey(key)).toBe(false)
  );

  test('разрешает обычные ключи', () => {
    expect(isSafeKey('room01')).toBe(true);
    expect(isSafeKey('Комната 1')).toBe(true);
  });

  test('assertSafeKeys бросает BAD_KEY и пропускает undefined', () => {
    expect(() => assertSafeKeys({ room: 'r1', param: undefined })).not.toThrow();
    expect(() => assertSafeKeys({ room: '__proto__' })).toThrow(expect.objectContaining({ code: 'BAD_KEY' }));
  });
});

describe('checkSetpointValue', () => {
  const config = {
    init: {
      limits: {
        Default: { low: 8, high: 36, step: 1 },
        Hum: { low: 14, high: 60, step: 1 },
      },
    },
  };

  test('значение в пределах лимита своего ключа', () => {
    expect(checkSetpointValue(config, 'Hum', 50)).toEqual({ ok: true, value: 50 });
  });

  test('вне пределов — OUT_OF_RANGE', () => {
    expect(checkSetpointValue(config, 'Hum', 61)).toMatchObject({ ok: false, code: 'OUT_OF_RANGE' });
    expect(checkSetpointValue(config, 'Hum', 13)).toMatchObject({ ok: false, code: 'OUT_OF_RANGE' });
  });

  test('неизвестный ключ проверяется по Default', () => {
    expect(checkSetpointValue(config, 'Temp', 40)).toMatchObject({ ok: false, code: 'OUT_OF_RANGE' });
    expect(checkSetpointValue(config, 'Temp', 22)).toMatchObject({ ok: true });
  });

  test('ключ из прототипа не используется как лимит', () => {
    expect(checkSetpointValue(config, 'toString', 40)).toMatchObject({ ok: false, code: 'OUT_OF_RANGE' });
  });

  test('числовая строка приводится к числу', () => {
    expect(checkSetpointValue(config, 'Hum', '20')).toEqual({ ok: true, value: 20 });
  });

  test('булевы значения разрешены', () => {
    expect(checkSetpointValue(config, 'Hum', true)).toEqual({ ok: true, value: true });
  });

  test.each([NaN, Infinity, 'abc', '', null, undefined, {}])('отклоняет %p', (v) => {
    expect(checkSetpointValue(config, 'Hum', v)).toMatchObject({ ok: false, code: 'BAD_VALUE' });
  });

  test('без лимитов в конфиге проверяет только число', () => {
    expect(checkSetpointValue({}, 'x', 1000)).toEqual({ ok: true, value: 1000 });
  });
});

describe('redactMessage', () => {
  test('маскирует пароли и токены на любой глубине', () => {
    const msg = Buffer.from(JSON.stringify({
      type: 'auth',
      payload: { username: 'u', password: 'secret', nested: { newPassword: 'n', token: 't' } },
    }));
    const out = redactMessage(msg);
    expect(out).not.toMatch(/secret|"n"|"t"/);
    expect(JSON.parse(out).payload).toEqual({ username: 'u', password: '***', nested: { newPassword: '***', token: '***' } });
  });

  test('не падает на не-JSON', () => {
    expect(redactMessage('not json')).toBe('<не JSON>');
  });
});
