// tests/unit/paramTitles.test.js
// Свои названия параметров: файл (временный DATA_DIR, tests/setup.js), рассылка окнам объекта,
// переименование в уведомлении параметра.
'use strict';

const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const { createParamTitleService } = require('../../services/paramTitleService');
const { fileCache } = require('../../services/configStore');
const names = require('../../services/paramNames');
const cfg = require('../../services/authConfig');
const { LOCAL_ONLY_POST } = require('../../services/messageHandlers');

const DATA = process.env.DATA_DIR;

function setup({ notification } = {}) {
  const socket = { readyState: WebSocket.OPEN, send: jest.fn() };
  const other = { readyState: WebSocket.OPEN, send: jest.fn() };
  const sessions = { a: { dID: 'igumen' }, x: { dID: 'dacha' } };
  const notif = { applyChange: jest.fn(async () => ({})) };
  if (notification) {
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(path.join(DATA, 'igumen_notification.json'), JSON.stringify({ [notification.id]: notification }));
  }
  const service = createParamTitleService({
    wsManager: {
      getUserConnections: (_t, dID) => Object.keys(sessions).filter((k) => sessions[k].dID === dID)
        .map((k) => ({ clientId: k, connection: { ws: k === 'a' ? socket : other } })),
    },
    auth: { getSession: (id) => sessions[id] },
    now: () => Date.UTC(2026, 11, 19, 9, 0, 0),
    defaultTitle: (item) => names.paramTitle(item),
    getNotificationService: () => notif,
  });
  return { service, socket, other, notif };
}

beforeEach(() => {
  fs.rmSync(DATA, { recursive: true, force: true });
  fileCache.clear();
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('paramTitleService', () => {
  test('нет файла — пусто; своё название записывается, рассылается окнам объекта; пустое — возвращает стандартное', async () => {
    const { service, socket, other } = setup();
    expect(await service.list('igumen')).toEqual({});
    const r = await service.change('igumen', { room: 'room01', section: 'sensors', item: 'dTemp02', title: '  Температура на улице ' }, { username: 'ivan' });
    expect(r).toEqual({ key: 'room01|sensors|dTemp02', title: 'Температура на улице', delivered: 1 });
    const file = JSON.parse(fs.readFileSync(path.join(DATA, 'igumen_titles.json'), 'utf8'));
    expect(file['room01|sensors|dTemp02']).toMatchObject({ title: 'Температура на улице', updatedBy: 'ivan' });
    expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual({
      type: 'response', request: 'paramTitles', name: 'igumen', payload: { items: { 'room01|sensors|dTemp02': 'Температура на улице' }, labels: {} },
    });
    expect(other.send).not.toHaveBeenCalled();
    fileCache.clear();
    expect(await service.list('igumen')).toEqual({ 'room01|sensors|dTemp02': 'Температура на улице' });
    await service.change('igumen', { room: 'room01', section: 'sensors', item: 'dTemp02', title: '' });
    expect(await service.list('igumen')).toEqual({});
  });

  test('проверки: раздел, длина, ключи', async () => {
    const { service } = setup();
    const base = { room: 'room01', section: 'sensors', item: 'dTemp02', title: 'x' };
    await expect(service.change('igumen', { ...base, section: 'evil' })).rejects.toMatchObject({ code: 'BAD_TITLE' });
    await expect(service.change('igumen', { ...base, title: 'x'.repeat(61) })).rejects.toMatchObject({ code: 'BAD_TITLE' });
    await expect(service.change('igumen', { ...base, room: '../x' })).rejects.toMatchObject({ code: 'BAD_TITLE' });
  });

  test('уведомление параметра получает новое название, при сбросе — стандартное', async () => {
    const item = { id: 'room01:sensors:dTemp02', room: 'room01', section: 'sensors', item: 'dTemp02', title: 'Температура', condition: { op: 'gt', value: 1 } };
    const { service, notif } = setup({ notification: item });
    await service.change('igumen', { room: 'room01', section: 'sensors', item: 'dTemp02', title: 'На улице' }, { username: 'ivan' });
    expect(notif.applyChange).toHaveBeenCalledWith('igumen', 'edit', expect.objectContaining({ title: 'На улице', room: 'room01' }), { username: 'ivan' });
    // как настоящая служба уведомлений: правка записана в файл
    fs.writeFileSync(path.join(DATA, 'igumen_notification.json'), JSON.stringify({ [item.id]: { ...item, title: 'На улице' } }));
    fileCache.clear();
    await service.change('igumen', { room: 'room01', section: 'sensors', item: 'dTemp02', title: '' });
    expect(notif.applyChange).toHaveBeenCalledTimes(2);
    expect(notif.applyChange).toHaveBeenLastCalledWith('igumen', 'edit', expect.objectContaining({ title: 'Температура' }), undefined);
  });

  test('стандартные названия: по ключу без номера, своё — из meta, иначе ключ', () => {
    expect(names.paramTitle('dTemp01')).toBe('Температура');
    expect(names.paramTitle('dTemp01', { title: 'Улица' })).toBe('Улица');
    expect(names.paramTitle('xUnknown')).toBe('xUnknown');
  });

  test('уровни: смотреть — 1, менять — 3; рассылает служба', () => {
    expect(cfg.REQUIRED_LEVEL.get.paramTitles).toBe(1);
    expect(cfg.REQUIRED_LEVEL.post.paramTitles).toBe(3);
    expect(LOCAL_ONLY_POST.has('paramTitles')).toBe(true);
  });
});
