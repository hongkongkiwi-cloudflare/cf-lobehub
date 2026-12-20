import { Container } from '@cloudflare/containers';

import route from './route.mjs';

export class LobePreview extends Container {
  defaultPort = 3210;
  pingEndpoint = 'localhost/api/v1/health';
  sleepAfter = '5m';
  enableInternet = false;
  envVars = { APP_URL: this.env.APP_URL, INTERNAL_APP_URL: 'http://127.0.0.1:3210' };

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

export default { fetch: route };
