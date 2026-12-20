import assert from 'node:assert/strict';
import net from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { REDIS_TOKEN, RedisEngine, redisRequest } from './redis.mjs';
import { createRespServer, encodeResp } from './redis-proxy.mjs';
import { providers } from './services.mjs';

function makeEngine(clock = { now: 1000 }) {
  const db = new DatabaseSync(':memory:');
  const engine = new RedisEngine(
    {
      all: (q, ...p) => db.prepare(q).all(...p),
      run: (q, ...p) => {
        db.prepare(q).run(...p);
      },
    },
    () => clock.now,
  );
  return { clock, db, engine };
}

test('RedisEngine supports strings, locks, TTL expiry, GETDEL, counters, and SCAN', () => {
  const { clock, engine } = makeEngine({ now: 10_000 });

  assert.deepEqual(engine.exec(['PING']), { ok: 'PONG', simple: true });
  assert.deepEqual(engine.exec(['SET', 'lock:1', 'owner-a', 'NX', 'EX', '10']), {
    ok: 'OK',
    simple: true,
  });
  assert.deepEqual(engine.exec(['SET', 'lock:1', 'owner-b', 'NX', 'EX', '10']), { ok: null });
  assert.deepEqual(engine.exec(['TTL', 'lock:1']), { ok: 10 });
  assert.deepEqual(engine.exec(['GET', 'lock:1']), { ok: 'owner-a' });

  clock.now = 21_000;
  assert.deepEqual(engine.exec(['GET', 'lock:1']), { ok: null });
  assert.deepEqual(engine.exec(['TTL', 'lock:1']), { ok: -2 });

  assert.deepEqual(engine.exec(['SET', 'ticket:1', 'secret']), { ok: 'OK', simple: true });
  assert.deepEqual(engine.exec(['GETDEL', 'ticket:1']), { ok: 'secret' });
  assert.deepEqual(engine.exec(['GET', 'ticket:1']), { ok: null });

  assert.deepEqual(engine.exec(['INCR', 'hits']), { ok: 1 });
  assert.deepEqual(engine.exec(['INCRBY', 'hits', '4']), { ok: 5 });
  assert.deepEqual(engine.exec(['DECR', 'hits']), { ok: 4 });

  engine.exec(['MSET', 'ns:a', '1', 'ns:b', '2', 'other:c', '3']);
  assert.deepEqual(engine.exec(['MGET', 'ns:a', 'missing', 'ns:b']), { ok: ['1', null, '2'] });
  assert.deepEqual(engine.exec(['SCAN', '0', 'MATCH', 'ns:*', 'COUNT', '10']), {
    ok: ['0', ['ns:a', 'ns:b']],
  });
});

test('RedisEngine supports hashes, lists, and sets', () => {
  const { engine } = makeEngine();

  assert.deepEqual(engine.exec(['HSET', 'h', 'a', '1', 'b', '2']), { ok: 2 });
  assert.deepEqual(engine.exec(['HGET', 'h', 'a']), { ok: '1' });
  assert.deepEqual(engine.exec(['HINCRBY', 'h', 'a', '5']), { ok: 6 });
  assert.deepEqual(engine.exec(['HGETALL', 'h']), { ok: ['a', '6', 'b', '2'] });
  assert.deepEqual(engine.exec(['HDEL', 'h', 'b']), { ok: 1 });

  assert.deepEqual(engine.exec(['RPUSH', 'q', 'one', 'two', 'three']), { ok: 3 });
  assert.deepEqual(engine.exec(['LRANGE', 'q', '0', '-1']), { ok: ['one', 'two', 'three'] });
  assert.deepEqual(engine.exec(['LPOP', 'q']), { ok: 'one' });
  assert.deepEqual(engine.exec(['LLEN', 'q']), { ok: 2 });

  assert.deepEqual(engine.exec(['SADD', 's', 'x', 'y', 'x']), { ok: 2 });
  assert.deepEqual(engine.exec(['SISMEMBER', 's', 'x']), { ok: 1 });
  assert.deepEqual(engine.exec(['SCARD', 's']), { ok: 2 });
  assert.deepEqual(engine.exec(['SREM', 's', 'x']), { ok: 1 });
});

test('redisRequest enforces bearer token and binding, and providers wires REDIS_PROXY_URL', async () => {
  assert.deepEqual(providers({}), {});
  assert.deepEqual(providers({ REDIS: {} }), { REDIS_PROXY_URL: 'http://redis.lobe.internal/cmd' });

  assert.equal((await redisRequest(new Request('http://redis.lobe.internal/cmd'), {})).status, 503);
  const env = {
    REDIS: {
      getByName: (name) => ({
        fetch: async () => Response.json({ name }),
      }),
    },
  };
  assert.equal(
    (await redisRequest(new Request('http://redis.lobe.internal/cmd'), env)).status,
    403,
  );
  const ok = await redisRequest(
    new Request('http://redis.lobe.internal/cmd', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + REDIS_TOKEN },
    }),
    env,
  );
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { name: 'preview' });
});

test('RESP2 TCP proxy executes pipelined commands against RedisEngine', async () => {
  const { engine } = makeEngine();
  const server = createRespServer(async (commands) => commands.map((args) => engine.exec(args)));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const reply = await new Promise((resolve, reject) => {
      const chunks = [];
      const socket = net.connect(port, '127.0.0.1', () => {
        const req = Buffer.concat([
          encodeResp(['SET', 'k', 'hello']),
          encodeResp(['GET', 'k']),
          encodeResp(['QUIT']),
        ]);
        socket.write(req);
      });
      socket.on('data', (c) => chunks.push(c));
      socket.on('error', reject);
      socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    assert.equal(reply, '+OK\r\n$5\r\nhello\r\n+OK\r\n');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
