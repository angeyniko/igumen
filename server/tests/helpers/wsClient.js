// tests/helpers/wsClient.js — WebSocket-клиент для интеграционных тестов: шлёт сообщения так же, как
// приложение, и ждёт ответы по условию.
//   const c = await connectClient(url);
//   const msg = await c.request({ type: 'auth', request: 'login', … }, (m) => m.request === 'loginSuccess');
//   await c.expect((m) => m.request === 'modes');        // первое ещё не взятое подходящее сообщение
//   await c.expectNone((m) => m.request === 'x', 300);   // за 300 мс такого не пришло
'use strict';

const WebSocket = require('ws');

const DEFAULT_TIMEOUT = 5000;

function connectClient(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    const taken = new Set();
    const waiters = [];

    function take(pred) {
      for (let i = 0; i < messages.length; i += 1) {
        if (!taken.has(i) && pred(messages[i])) {
          taken.add(i);
          return messages[i];
        }
      }
      return null;
    }

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      messages.push(msg);
      for (const w of waiters.slice()) {
        const found = take(w.pred);
        if (found) {
          waiters.splice(waiters.indexOf(w), 1);
          clearTimeout(w.timer);
          w.resolve(found);
        }
      }
    });

    const client = {
      ws,
      messages,
      send(obj) {
        ws.send(JSON.stringify(obj));
      },
      expect(pred, timeout = DEFAULT_TIMEOUT) {
        const found = take(pred);
        if (found) return Promise.resolve(found);
        return new Promise((res, rej) => {
          const w = { pred, resolve: res };
          w.timer = setTimeout(() => {
            waiters.splice(waiters.indexOf(w), 1);
            const seen = messages.map((m) => `${m.type}/${m.request}`).join(', ');
            rej(new Error(`Нет ожидаемого сообщения за ${timeout} мс. Получены: ${seen}`));
          }, timeout);
          waiters.push(w);
        });
      },
      async expectNone(pred, ms = 300) {
        await new Promise((r) => setTimeout(r, ms));
        const found = messages.find((m, i) => !taken.has(i) && pred(m));
        if (found) throw new Error(`Неожиданное сообщение ${found.type}/${found.request}`);
      },
      request(obj, pred, timeout) {
        client.send(obj);
        return client.expect(pred, timeout);
      },
      close() {
        return new Promise((r) => {
          if (ws.readyState === WebSocket.CLOSED) return r();
          ws.once('close', r);
          ws.close();
        });
      },
    };

    ws.once('open', () => resolve(client));
    ws.once('error', reject);
  });
}

// Вход: возвращает payload loginSuccess
async function login(client, username, password) {
  const res = await client.request(
    { type: 'auth', request: 'login', name: '', payload: { username, password } },
    (m) => m.request === 'loginSuccess' || m.request === 'loginError',
  );
  if (res.request !== 'loginSuccess') throw new Error(`login ${username}: ${JSON.stringify(res.payload)}`);
  return res.payload;
}

module.exports = { connectClient, login };
