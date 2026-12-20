export default async function route(request, env) {
  const key = request.headers.get('x-preview-token');
  if (!env.PREVIEW_TOKEN || key !== env.PREVIEW_TOKEN) {
    return new Response('Forbidden', { status: 403 });
  }
  const forwarded = new Request(request);
  forwarded.headers.delete('x-preview-token');
  try {
    return await env.LOBE.getByName('preview').fetch(forwarded);
  } catch (error) {
    if (!(error instanceof Error && error.message.includes('no container instance'))) throw error;
    return new Response('Preview starting', { status: 503, headers: { 'Retry-After': '30' } });
  }
}
