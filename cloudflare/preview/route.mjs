const name = '__Host-lobe-preview';
const age = 28800;
const encoder = new TextEncoder();

async function ticket(secret, expires, id) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode('preview/' + expires + '/' + id),
  );
  return expires + '.' + id + '.' + btoa(String.fromCharCode(...new Uint8Array(signature)));
}

function login(failed = false) {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>LobeHub preview</title><style>
body{background:#f5f6f8;color:#172034;font:16px/1.5 system-ui;margin:0;padding:10vh 5vw}
main{max-width:24rem;margin:auto;background:white;padding:2rem;border:1px solid #dde1e7;border-radius:1rem}
h1{letter-spacing:-.04em;margin:0}p{color:#536077}input,button{font:inherit;padding:.7rem;width:100%;box-sizing:border-box;border:1px solid #aeb8ca;border-radius:.5rem;margin:.4rem 0 1rem}
button{background:#172034;color:white;cursor:pointer}small{color:#536077}</style>
<main><h1>LobeHub preview</h1><p>Enter the private preview key to continue to LobeHub sign-in.</p>
${failed ? '<p role="alert">The key was incorrect. Try again.</p>' : ''}
<form method="post" action="/_preview/login"><label>Preview key<input type="password" name="key" required autocomplete="current-password"></label><button>Continue</button></form>
<small>Access lasts eight hours. Use test data only. This preview resets when the container stops.</small></main></html>`,
    {
      status: failed ? 403 : 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      },
    },
  );
}

export default async function route(request, env) {
  const url = new URL(request.url);
  const now = Math.floor(Date.now() / 1000);
  const deny = () => new Response('Forbidden', { status: 403 });
  if (!env.PREVIEW_TOKEN) return deny();
  if (url.pathname === '/_preview/login' && request.method === 'POST') {
    if (
      request.headers.get('origin') !== url.origin ||
      !request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded') ||
      Number(request.headers.get('content-length') ?? Infinity) > 1024
    )
      return deny();
    if ((await request.formData()).get('key') !== env.PREVIEW_TOKEN) return login(true);
    const id = crypto.randomUUID();
    const value = await ticket(env.PREVIEW_TOKEN, now + age, id);
    if (env.SESSIONS) {
      await env.SESSIONS.prepare('DELETE FROM preview_sessions WHERE expires <= ?').bind(now).run();
      await env.SESSIONS.prepare('INSERT INTO preview_sessions (id,expires) VALUES (?,?)')
        .bind(id, now + age)
        .run();
    }
    return new Response(null, {
      status: 303,
      headers: {
        'Location': '/',
        'Cache-Control': 'no-store',
        'Set-Cookie':
          name + '=' + value + '; Path=/; Max-Age=' + age + '; Secure; HttpOnly; SameSite=Lax',
      },
    });
  }
  const cookies = (request.headers.get('cookie') ?? '')
    .split(';')
    .map((x) => x.trim())
    .filter(Boolean);
  const value = cookies.find((x) => x.startsWith(name + '='))?.slice(name.length + 1);
  const [expiry, id] = value?.split('.') ?? [];
  const expires = Number(expiry);
  if (
    request.headers.get('x-preview-token') !== env.PREVIEW_TOKEN &&
    !(
      expires > now &&
      expires <= now + age &&
      id &&
      value === (await ticket(env.PREVIEW_TOKEN, expires, id)) &&
      (!env.SESSIONS ||
        (await env.SESSIONS.prepare(
          'SELECT 1 AS active FROM preview_sessions WHERE id=? AND expires>?',
        )
          .bind(id, now)
          .first()))
    )
  ) {
    return request.method === 'GET' && request.headers.get('accept')?.includes('text/html')
      ? login()
      : deny();
  }
  const forwarded = new Request(request);
  const remaining = cookies.filter((x) => !x.startsWith(name + '=')).join('; ');
  if (remaining) forwarded.headers.set('cookie', remaining);
  else forwarded.headers.delete('cookie');
  forwarded.headers.delete('x-preview-token');
  try {
    return await env.LOBE.getByName('preview').fetch(forwarded);
  } catch (error) {
    if (!(error instanceof Error && error.message.includes('no container instance'))) throw error;
    return new Response('Preview starting', { status: 503, headers: { 'Retry-After': '30' } });
  }
}
