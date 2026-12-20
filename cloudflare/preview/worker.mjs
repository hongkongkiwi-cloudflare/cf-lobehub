import { Container } from '@cloudflare/containers';

import { objectRequest } from './objects.mjs';
import route from './route.mjs';
import { inference, providers } from './services.mjs';

export { ContainerProxy } from '@cloudflare/containers';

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
};

export default {
  fetch(request, env) {
    if (new URL(request.url).pathname.startsWith('/objects/')) return objectRequest(request, env);
    return route(request, env);
  },
};
