import { AwsV4Signer } from 'aws4fetch';

// Narrow S3 compatibility for single objects. Reject unsupported operations.
export async function objectRequest(request, env) {
  const url = new URL(request.url);
  const deny = () => new Response(null, { status: 403 });
  const query = url.searchParams;
  if (
    !env.OBJECT_KEY ||
    !env.OBJECTS ||
    !url.pathname.startsWith('/objects/') ||
    /[+]|%2f/i.test(url.pathname)
  )
    return deny();
  const names = [...query.keys()];
  if (names.length !== new Set(names).size || names.some((k) => !k || !/^x-amz-|^x-id$/i.test(k)))
    return deny();
  const auth = request.headers.get('authorization') || '';
  const browser = query.has('X-Amz-Signature');
  const signed = browser
    ? query.get('X-Amz-SignedHeaders')
    : auth.match(/SignedHeaders=([^,]+)/)?.[1];
  const datetime = browser ? query.get('X-Amz-Date') : request.headers.get('x-amz-date');
  const ttl = browser ? Number(query.get('X-Amz-Expires')) : 300;
  if (!signed || !/^\d{8}T\d{6}Z$/.test(datetime) || !(ttl > 0 && ttl <= 86400)) return deny();
  const stamp = Date.parse(
    datetime.replace(/^(....)(..)(..)T(..)(..)(..)Z$/, '$1-$2-$3T$4:$5:$6Z'),
  );
  if (!Number.isFinite(stamp) || stamp > Date.now() + 60000 || stamp + ttl * 1000 < Date.now())
    return deny();
  const headers = new Headers();
  for (const h of signed.split(';')) {
    if (h === 'host') continue;
    if (!/^[a-z0-9-]+$/.test(h) || !request.headers.has(h)) return deny();
    headers.set(h, request.headers.get(h));
  }
  const signature = query.get('X-Amz-Signature');
  query.delete('X-Amz-Signature');
  const signer = new AwsV4Signer({
    url: url.href,
    method: request.method,
    headers,
    allHeaders: true,
    signQuery: browser,
    datetime,
    service: 's3',
    region: 'auto',
    accessKeyId: 'preview',
    secretAccessKey: env.OBJECT_KEY,
  });
  if (browser ? signature !== (await signer.signature()) : auth !== (await signer.authHeader()))
    return deny();
  const key = decodeURIComponent(url.pathname.slice('/objects/'.length));
  if (!key || key.includes('\\')) return deny();
  const bucket = env.OBJECTS;
  if (request.method === 'DELETE' && !browser) {
    await bucket.delete(key);
    return new Response(null, { status: 204 });
  }
  if (request.method === 'PUT') {
    const size = Number(request.headers.get('content-length') ?? Infinity);
    if (size > 32 * 1024 * 1024) return new Response(null, { status: 413 });
    const saved = await bucket.put(key, request.body);
    return new Response(null, { headers: { ETag: saved.httpEtag } });
  }
  if (!['GET', 'HEAD'].includes(request.method)) return deny();
  const item = request.method === 'GET' ? await bucket.get(key) : await bucket.head(key);
  if (!item) return new Response(null, { status: 404 });
  return new Response(item.body ?? null, {
    headers: {
      'Content-Length': String(item.size),
      'ETag': item.httpEtag,
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
  });
}
