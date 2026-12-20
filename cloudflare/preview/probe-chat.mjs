import assert from 'node:assert/strict';

const base = new URL(process.argv[2]);
const key = process.env.PREVIEW_TOKEN;
assert(
  key
    ? base.protocol === 'https:' && base.origin === process.env.PREVIEW_ORIGIN
    : base.hostname === '127.0.0.1',
);
const headers = {
  'content-type': 'application/json',
  'origin': base.origin,
  ...(key ? { 'x-preview-token': key } : {}),
};
const email = 'probe-' + crypto.randomUUID() + '@example.com';
const password = crypto.randomUUID() + '!Aa';
async function send(path, body) {
  const response = await fetch(new URL(path, base), {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    redirect: 'manual',
    signal: AbortSignal.timeout(90000),
  });
  process.stdout.write(path + ' ' + response.status + '\n');
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    process.stdout.write(
      JSON.stringify([error.code, error.errorType, error.message?.slice(0, 90)]) + '\n',
    );
  }
  assert.equal(response.ok, true);
  return response;
}
const signup = await send('/api/auth/sign-up/email', { email, password, name: 'Synthetic test' });
headers.cookie = signup.headers
  .getSetCookie()
  .map((x) => x.split(';')[0])
  .join('; ');
assert(headers.cookie);
const session = await fetch(new URL('/api/auth/get-session', base), { headers });
assert.equal((await session.json()).user.email, email);
const chat = await send('/webapi/chat/openai', {
  model: '@cf/openai/gpt-oss-20b',
  messages: [{ role: 'user', content: 'Reply with just the word ORANGE' }],
  stream: true,
});
const data = await chat.text();
assert.match(chat.headers.get('content-type'), /^text\/event-stream/);
const answer = [...data.matchAll(/^event: text\r?\ndata: (.*)$/gm)]
  .map(([, text]) => JSON.parse(text))
  .join('');
assert.match(answer, /ORANGE/i);
process.stdout.write('Verified streamed reply\n');
