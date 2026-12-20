import assert from 'node:assert/strict';

const base = new URL(process.argv[2]);
const key = process.env.PREVIEW_TOKEN;
assert(
  key
    ? base.protocol === 'https:' && base.origin === process.env.PREVIEW_ORIGIN
    : base.hostname === '127.0.0.1',
);

function authHeaders(cookie) {
  return {
    'content-type': 'application/json',
    'origin': base.origin,
    ...(key ? { 'x-preview-token': key } : {}),
    ...(cookie ? { cookie } : {}),
  };
}

async function signUp(label) {
  const email = `contract-${label}-${crypto.randomUUID()}@example.com`;
  const password = crypto.randomUUID() + '!Aa';
  const res = await fetch(new URL('/api/auth/sign-up/email', base), {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ email, password, name: `Contract ${label}` }),
    redirect: 'manual',
    signal: AbortSignal.timeout(90000),
  });
  assert.equal(res.ok, true, `sign-up ${label} failed with ${res.status}`);
  const cookie = res.headers
    .getSetCookie()
    .map((x) => x.split(';')[0])
    .join('; ');
  assert(cookie, `sign-up ${label} returned no session cookie`);
  return { cookie, email, password };
}

// 1. Health & anonymous redirect
const health = await fetch(new URL('/api/v1/health', base), {
  headers: key ? { 'x-preview-token': key } : {},
  signal: AbortSignal.timeout(120000),
});
assert.equal(health.status, 200);
assert.equal((await health.json()).status, 'ok');

const root = await fetch(new URL('/', base), {
  headers: key ? { 'x-preview-token': key } : {},
  redirect: 'manual',
});
assert.equal(root.status, 302);
assert.equal(new URL(root.headers.get('location'), base).pathname, '/signin');

// 2. Sign-up, session persistence, and cross-user isolation
const userA = await signUp('a');
const userB = await signUp('b');

const [sessionA, sessionB, anonSession] = await Promise.all([
  fetch(new URL('/api/auth/get-session', base), { headers: authHeaders(userA.cookie) }),
  fetch(new URL('/api/auth/get-session', base), { headers: authHeaders(userB.cookie) }),
  fetch(new URL('/api/auth/get-session', base), { headers: authHeaders() }),
]);

const dataA = await sessionA.json();
const dataB = await sessionB.json();
assert.equal(dataA.user.email, userA.email);
assert.equal(dataB.user.email, userB.email);
assert.notEqual(dataA.user.id, dataB.user.id);
assert.equal(await anonSession.json(), null);

// 3. Streamed chat completion
const chat = await fetch(new URL('/webapi/chat/openai', base), {
  method: 'POST',
  headers: authHeaders(userA.cookie),
  body: JSON.stringify({
    model: '@cf/openai/gpt-oss-20b',
    messages: [{ role: 'user', content: 'Reply with just the word ORANGE' }],
    stream: true,
  }),
  signal: AbortSignal.timeout(90000),
});
assert.equal(chat.ok, true, `chat failed with ${chat.status}`);
assert.match(chat.headers.get('content-type') || '', /^text\/event-stream/);
const sse = await chat.text();
const answer = [...sse.matchAll(/^event: text\r?\ndata: (.*)$/gm)]
  .map(([, text]) => JSON.parse(text))
  .join('');
assert.match(answer, /ORANGE/i);

// 4. Stream cancellation (abort mid-request does not wedge the server)
const controller = new AbortController();
const aborted = fetch(new URL('/webapi/chat/openai', base), {
  method: 'POST',
  headers: authHeaders(userA.cookie),
  body: JSON.stringify({
    model: '@cf/openai/gpt-oss-20b',
    messages: [{ role: 'user', content: 'Reply with just the word ORANGE' }],
    stream: true,
  }),
  signal: controller.signal,
}).catch((err) => err);
controller.abort();
const abortResult = await aborted;
assert.equal(abortResult instanceof Error && abortResult.name === 'AbortError', true);

// 5. Server remains healthy after cancellation
const healthAfter = await fetch(new URL('/api/v1/health', base), {
  headers: key ? { 'x-preview-token': key } : {},
  signal: AbortSignal.timeout(30000),
});
assert.equal(healthAfter.status, 200);

process.stdout.write('Passed service contract suite (health, auth, isolation, stream, cancel)\n');
