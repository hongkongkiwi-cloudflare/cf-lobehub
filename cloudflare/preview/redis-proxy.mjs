import net from 'node:net';
import { fileURLToPath } from 'node:url';

export function encodeResp(reply) {
  if (reply && typeof reply === 'object' && 'error' in reply) {
    return Buffer.from(`-${reply.error}\r\n`);
  }
  const value = reply && typeof reply === 'object' && 'ok' in reply ? reply.ok : reply;
  if (value === null || value === undefined) return Buffer.from('$-1\r\n');
  if (reply?.simple && typeof value === 'string') return Buffer.from(`+${value}\r\n`);
  if (typeof value === 'number') return Buffer.from(`:${Math.trunc(value)}\r\n`);
  if (typeof value === 'string') {
    const buf = Buffer.from(value, 'utf8');
    return Buffer.concat([Buffer.from(`$${buf.length}\r\n`), buf, Buffer.from('\r\n')]);
  }
  if (Array.isArray(value)) {
    const parts = [Buffer.from(`*${value.length}\r\n`)];
    for (const item of value) parts.push(encodeResp(item));
    return Buffer.concat(parts);
  }
  return Buffer.from('-ERR unsupported reply\r\n');
}

export function parseRespCommands(buffer) {
  const commands = [];
  let offset = 0;

  while (offset < buffer.length) {
    if (buffer[offset] === 42) {
      // '*' RESP array
      const lineEnd = buffer.indexOf('\r\n', offset);
      if (lineEnd === -1) break;
      const count = Number(buffer.subarray(offset + 1, lineEnd).toString('utf8'));
      if (!Number.isInteger(count) || count < 0) throw new Error('Invalid RESP array');
      let pos = lineEnd + 2;
      const args = [];
      let incomplete = false;
      for (let i = 0; i < count; i++) {
        if (pos >= buffer.length || buffer[pos] !== 36) {
          incomplete = true;
          break;
        }
        const lenEnd = buffer.indexOf('\r\n', pos);
        if (lenEnd === -1) {
          incomplete = true;
          break;
        }
        const len = Number(buffer.subarray(pos + 1, lenEnd).toString('utf8'));
        const argStart = lenEnd + 2;
        const argEnd = argStart + len;
        if (argEnd + 2 > buffer.length) {
          incomplete = true;
          break;
        }
        args.push(buffer.subarray(argStart, argEnd).toString('utf8'));
        pos = argEnd + 2;
      }
      if (incomplete) break;
      commands.push(args);
      offset = pos;
    } else {
      const lineEnd = buffer.indexOf('\r\n', offset);
      if (lineEnd === -1) break;
      const line = buffer.subarray(offset, lineEnd).toString('utf8').trim();
      if (line) commands.push(line.split(/\s+/));
      offset = lineEnd + 2;
    }
  }

  return { commands, rest: buffer.subarray(offset) };
}

export function createRespServer(dispatch) {
  return net.createServer((socket) => {
    let pending = Buffer.alloc(0);
    let queue = Promise.resolve();

    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      let parsed;
      try {
        parsed = parseRespCommands(pending);
      } catch (err) {
        socket.end(encodeResp({ error: `ERR ${err.message}` }));
        return;
      }
      pending = parsed.rest;
      if (parsed.commands.length === 0) return;

      const batch = parsed.commands;
      queue = queue.then(async () => {
        try {
          const results = await dispatch(batch);
          const out = Buffer.concat(results.map(encodeResp));
          if (!socket.destroyed) socket.write(out);
          if (batch.some((c) => String(c[0]).toUpperCase() === 'QUIT')) socket.end();
        } catch (err) {
          if (!socket.destroyed) {
            socket.write(encodeResp({ error: `ERR ${err instanceof Error ? err.message : String(err)}` }));
          }
        }
      });
    });
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const endpoint = process.env.REDIS_PROXY_URL;
  const token = process.env.REDIS_PROXY_TOKEN || 'internal-cf-redis';
  const port = Number(process.env.REDIS_PROXY_PORT || 6379);
  if (!endpoint) throw new Error('REDIS_PROXY_URL is required');

  const server = createRespServer(async (commands) => {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ commands }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`redis proxy HTTP ${response.status}`);
    const payload = await response.json();
    return payload.results;
  });

  server.listen(port, '127.0.0.1');
}
