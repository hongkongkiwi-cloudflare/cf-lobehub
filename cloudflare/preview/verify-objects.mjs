import assert from 'node:assert/strict';
import test from 'node:test';

import { AwsClient } from 'aws4fetch';

import { objectRequest } from './objects.mjs';

test('signed object writes and reads are restricted to their exact method and key', async () => {
  const env = {
    OBJECT_KEY: 'test-only',
    OBJECTS: {
      put: async (key, body) => {
        assert.equal(key, 'hello world');
        assert.equal(await new Response(body).text(), 'content');
        return { httpEtag: '"test"' };
      },
    },
  };
  const client = new AwsClient({
    accessKeyId: 'preview',
    secretAccessKey: env.OBJECT_KEY,
    service: 's3',
    region: 'auto',
  });
  const url = 'https://example.org/objects/hello%20world?X-Amz-Expires=60';
  const signed = await client.sign(url, { method: 'PUT', aws: { signQuery: true } });
  const put = (u) =>
    objectRequest(
      new Request(u, { method: 'PUT', headers: { 'content-length': '7' }, body: 'content' }),
      env,
    );
  assert.equal((await put(signed.url)).status, 200);
  assert.equal((await put(signed.url.replace('hello', 'other'))).status, 403);
  assert.equal((await objectRequest(new Request(signed.url), env)).status, 403);
  assert.equal((await put(url)).status, 403);
});
