import { Container } from '@cloudflare/containers';
import { DurableObject } from 'cloudflare:workers';

import { objectRequest } from './objects.mjs';
import { RedisEngine, redisRequest } from './redis.mjs';
import route from './route.mjs';
import { inference, providers } from './services.mjs';

export { ContainerProxy } from '@cloudflare/containers';

export class LobeRedis extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.engine = new RedisEngine({
      all: (q, ...p) => this.ctx.storage.sql.exec(q, ...p).toArray(),
      run: (q, ...p) => {
        this.ctx.storage.sql.exec(q, ...p);
      },
    });
  }

  async fetch(request) {
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/cmd')
      return new Response(null, { status: 404 });
    const body = await request.json();
    if (!Array.isArray(body?.commands)) return new Response(null, { status: 400 });
    const results = this.ctx.storage.transactionSync(() =>
      body.commands.map((args) => this.engine.exec(args)),
    );
    return Response.json({ results });
  }
}

export class LobePreview extends Container {
  defaultPort = 3210;
  pingEndpoint = 'localhost/api/v1/health';
  sleepAfter = '5m';
  enableInternet = false;
  envVars = {
    ...providers(this.env),
    APP_URL: this.env.APP_URL,
    INTERNAL_APP_URL: 'http://127.0.0.1:3210',
  };

  async fetch(request) {
    if ((await this.getState()).status !== 'healthy')
      await this.startAndWaitForPorts(3210, {
        abort: request.signal,
        instanceGetTimeoutMS: 30000,
        portReadyTimeoutMS: 90000,
      });
    return super.fetch(request);
  }
}

// Assignment invokes the SDK registry setter. A class field shadows it.
LobePreview.outboundByHost = {
  'models.lobe.internal': inference,
  'objects.lobe.internal': objectRequest,
  'redis.lobe.internal': redisRequest,
};

export default {
  fetch(request, env) {
    if (new URL(request.url).pathname.startsWith('/objects/')) return objectRequest(request, env);
    return route(request, env);
  },
};
