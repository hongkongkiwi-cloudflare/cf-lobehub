import assert from 'node:assert/strict';
import test from 'node:test';

import route from './route.mjs';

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
