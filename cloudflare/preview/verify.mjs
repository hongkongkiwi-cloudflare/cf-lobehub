import assert from 'node:assert/strict';
import test from 'node:test';

import route from './route.mjs';
import { inference, model, providers } from './services.mjs';

test('rejects missing and incorrect credentials before starting a container', async () => {
  for (const token of [undefined, 'wrong']) {
    const request = new Request('https://example.org/', {
      headers: token ? { 'x-preview-token': token } : {},
    });
    assert.equal((await route(request, { PREVIEW_TOKEN: 'test' })).status, 403);
    assert.equal((await route(request, {})).status, 403);
  }
});

test('keeps the preview key outside the server and preserves the stream', async () => {
  const response = new Response('stream');
  const request = new Request('https://example.org/foo', {
    headers: { 'x-preview-token': 'test' },
  });
  const env = {
    PREVIEW_TOKEN: 'test',
    LOBE: {
      getByName(name) {
        assert.equal(name, 'preview');
        return {
          fetch(req) {
            assert.equal(req.headers.has('x-preview-token'), false);
            return response;
          },
        };
      },
    },
  };
  assert.equal(await route(request, env), response);
});

test('a provisioning delay returns a retryable response', async () => {
  const request = new Request('https://example.org/', { headers: { 'x-preview-token': 'test' } });
  const env = {
    PREVIEW_TOKEN: 'test',
    LOBE: {
      getByName() {
        return {
          async fetch() {
            throw new Error(
              'there is no container instance that can be provided to this durable object',
            );
          },
        };
      },
    },
  };
  const result = await route(request, env);
  assert.equal(result.status, 503);
  assert.equal(result.headers.get('retry-after'), '30');
});

test('browser login is same-origin, time limited and does not leak the key or cookie', async () => {
  const origin = 'https://example.org';
  const env = {
    PREVIEW_TOKEN: 'synthetic-secret',
    LOBE: {
      getByName: () => ({
        fetch(req) {
          assert.equal(req.headers.get('cookie'), 'app=1');
          return new Response('ok');
        },
      }),
    },
  };
  const browser = new Request(origin, { headers: { accept: 'text/html' } });
  assert.match(await (await route(browser, env)).text(), /type="password"/);
  const login = (source, key) =>
    route(
      new Request(origin + '/_preview/login', {
        method: 'POST',
        headers: { 'origin': source, 'content-length': '24' },
        body: new URLSearchParams({ key }),
      }),
      env,
    );
  assert.equal((await login('https://other.org', env.PREVIEW_TOKEN)).status, 403);
  assert.equal((await login(origin, 'wrong')).status, 403);
  const res = await login(origin, env.PREVIEW_TOKEN);
  assert.equal(res.status, 303);
  const value = res.headers.get('set-cookie');
  assert.match(value, /Max-Age=28800; Secure; HttpOnly; SameSite=Lax/);
  assert.ok(!value.includes(env.PREVIEW_TOKEN));
  const check = (cookie) =>
    route(new Request(origin, { headers: { cookie: 'app=1; ' + cookie } }), env);
  assert.equal((await check(value.split(';')[0])).status, 200);
  assert.equal((await check(value.split(';')[0] + 'X')).status, 403);
  env.PREVIEW_TOKEN = 'rotated';
  assert.equal((await check(value.split(';')[0])).status, 403);
});

test('D1 can revoke a live preview session without changing the preview key', async () => {
  const sessions = new Map();
  const env = {
    PREVIEW_TOKEN: 'test',
    SESSIONS: {
      prepare(sql) {
        return {
          bind(id, expires) {
            return {
              async run() {
                if (sql.startsWith('INSERT')) sessions.set(id, expires);
              },
              async first() {
                return sessions.has(id) ? { active: 1 } : null;
              },
            };
          },
        };
      },
    },
    LOBE: { getByName: () => ({ fetch: () => new Response('ok') }) },
  };
  const response = await route(
    new Request('https://example.org/_preview/login', {
      method: 'POST',
      headers: { 'content-length': '8', 'origin': 'https://example.org' },
      body: new URLSearchParams({ key: 'test' }),
    }),
    env,
  );
  assert.equal(sessions.size, 1);
  const headers = { cookie: response.headers.get('set-cookie').split(';')[0] };
  assert.equal((await route(new Request('https://example.org', { headers }), env)).status, 200);
  sessions.clear();
  assert.equal((await route(new Request('https://example.org', { headers }), env)).status, 403);
});

test('Workers AI limits models and preserves chat streaming', async () => {
  const env = {
    AI: {
      run: async (id, input) => {
        assert.equal(id, model);
        assert.equal(input.max_tokens, 2048);
        return new Response('data: [DONE]\n\n').body;
      },
    },
  };
  const settings = providers(env);
  const send = (id) =>
    inference(
      new Request(settings.OPENAI_PROXY_URL + '/chat/completions', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + settings.OPENAI_API_KEY },
        body: JSON.stringify({ model: id, stream: true, messages: [], max_tokens: 10000 }),
      }),
      env,
    );
  assert.equal((await send('other')).status, 400);
  assert.equal(await (await send(model)).text(), 'data: [DONE]\n\n');
});
test('R2 keeps ACLs off and only activates with a binding and signing secret', () => {
  const env = { OBJECTS: {}, APP_URL: 'https://example.org' };
  assert.deepEqual(providers(env), {});
  const bound = providers({ ...env, OBJECT_KEY: 'synthetic' });
  assert.equal(bound.S3_SET_ACL, '0');
  assert.equal(bound.S3_REGION, 'auto');
  assert.equal(bound.S3_ENABLE_PATH_STYLE, '1');
});
