// tests/unit/logger.test.js
const logger = require('../../services/logger');

describe('logger', () => {
  let log;
  let warn;
  let error;

  beforeEach(() => {
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    error = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    logger.initLogging('silent');
  });

  test('уровень info: info и ошибки печатаются, dev — нет', () => {
    logger.initLogging('info');
    logger.logDevMessage('dev');
    logger.logInfoMessage('info');
    logger.logErrorMessage('err');
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('info');
    expect(error).toHaveBeenCalledWith('[ERROR] err');
  });

  test('уровень error: печатаются только ошибки', () => {
    logger.initLogging('error');
    logger.logInfoMessage('info');
    logger.logWarnMessage('warn');
    logger.logErrorMessage('err');
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
  });

  test('production — псевдоним info: ошибки не теряются', () => {
    logger.initLogging('production');
    logger.logErrorMessage('err');
    logger.logInfoMessage('info');
    expect(error).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(1);
  });

  test('dev печатает всё и передаёт дополнительные аргументы', () => {
    logger.initLogging('dev');
    const obj = { a: 1 };
    logger.logDevMessage('msg', obj);
    expect(log).toHaveBeenCalledWith('[DEV] msg', obj);
  });

  test('silent отключает и ошибки', () => {
    logger.initLogging('silent');
    logger.logErrorMessage('err');
    expect(error).not.toHaveBeenCalled();
  });

  test('неизвестный уровень трактуется как info', () => {
    expect(logger.resolveLevel('whatever')).toBe(logger.LEVELS.info);
  });
});
