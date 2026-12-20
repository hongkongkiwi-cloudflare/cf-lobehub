import { Container } from '@cloudflare/containers';

import route from './route.mjs';

export class LobePreview extends Container {
  defaultPort = 3210;
  sleepAfter = '5m';
  enableInternet = false;
  envVars = { APP_URL: this.env.APP_URL };

  async fetch(request) {
    await this.startAndWaitForPorts(3210, {
      abort: request.signal,
      instanceGetTimeoutMS: 30000,
      portReadyTimeoutMS: 90000,
    });
    return super.fetch(request);
  }
}

export default { fetch: route };
