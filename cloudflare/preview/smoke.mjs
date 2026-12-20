import assert from 'node:assert/strict';

const base = new URL(process.argv[2]);
assert(
  process.env.PREVIEW_TOKEN
    ? base.protocol === 'https:' && base.origin === process.env.PREVIEW_ORIGIN
    : base.hostname === '127.0.0.1',
);
const headers = process.env.PREVIEW_TOKEN ? { 'x-preview-token': process.env.PREVIEW_TOKEN } : {};
for (const path of ['/api/v1/health', '/', '/signin', '/api/auth/get-session']) {
  const response = await fetch(new URL(path, base), {
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(120000),
  });
  if (path === '/') {
    assert.equal(response.status, 302);
    const target = new URL(response.headers.get('location'), base);
    assert.equal(target.origin, base.origin);
    assert.equal(target.pathname, '/signin');
  } else {
    assert.equal(response.status, 200, path + ' status ' + response.status);
    if (path === '/api/v1/health') {
      const health = await response.json();
      assert.equal(health.status, 'ok');
      assert.equal(health.service, 'lobe-chat-api');
    } else if (path === '/signin') assert.match(await response.text(), /<html/i);
    else assert.equal(await response.json(), null);
  }
  process.stdout.write(`Passed ${path}\n`);
}
