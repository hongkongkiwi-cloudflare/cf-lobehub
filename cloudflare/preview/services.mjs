export const model = '@cf/openai/gpt-oss-20b';

export function providers(env) {
  const settings = {};
  if (env.AI) {
    Object.assign(settings, {
      OPENAI_API_KEY: 'internal-workers-ai',
      OPENAI_PROXY_URL: 'http://models.lobe.internal/v1',
      OPENAI_MODEL_LIST: '-all,+' + model + '=Workers AI',
      ENABLED_OPENAI: '1',
    });
  }
  if (env.OBJECTS && env.OBJECT_KEY) {
    Object.assign(settings, {
      S3_ACCESS_KEY_ID: 'preview',
      S3_SECRET_ACCESS_KEY: env.OBJECT_KEY,
      S3_REGION: 'auto',
      S3_BUCKET: 'objects',
      S3_ENDPOINT: env.APP_URL,
      S3_INTERNAL_ENDPOINT: 'http://objects.lobe.internal',
      S3_ENABLE_PATH_STYLE: '1',
      S3_SET_ACL: '0',
    });
  }
  if (env.REDIS) {
    Object.assign(settings, {
      REDIS_PROXY_URL: 'http://redis.lobe.internal/cmd',
    });
  }
  return settings;
}

export async function inference(request, env) {
  const path = new URL(request.url).pathname;
  if (request.headers.get('authorization') !== 'Bearer internal-workers-ai')
    return new Response(null, { status: 403 });
  if (path === '/v1/models' && request.method === 'GET')
    return Response.json({
      object: 'list',
      data: [{ id: model, object: 'model', owned_by: 'cloudflare' }],
    });
  if (path !== '/v1/chat/completions' || request.method !== 'POST')
    return new Response(null, { status: 404 });
  const input = await request.json();
  if (input.model !== model || !Array.isArray(input.messages))
    return new Response(null, { status: 400 });
  const options = {
    messages: input.messages,
    stream: input.stream === true,
    max_tokens: Math.min(2048, input.max_tokens || 2048),
  };
  if (input.tools) options.tools = input.tools;
  const output = await env.AI.run(model, options);
  if (options.stream)
    return new Response(output, {
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
    });
  return Response.json(output);
}
