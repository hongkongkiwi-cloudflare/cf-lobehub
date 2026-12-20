export const REDIS_TOKEN = 'internal-cf-redis';

function globToRegex(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp('^' + escaped + '$');
}

function wrongType() {
  return { error: 'WRONGTYPE Operation against a key holding the wrong kind of value' };
}

export class RedisEngine {
  constructor(sql, now = () => Date.now()) {
    this.sql = sql;
    this.now = now;
    this.sql.run(
      'CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, t TEXT NOT NULL, v TEXT NOT NULL, exp INTEGER)',
    );
  }

  #getRow(key) {
    const row = this.sql.all('SELECT k, t, v, exp FROM kv WHERE k = ?', key)[0];
    if (!row) return null;
    if (row.exp !== null && row.exp <= this.now()) {
      this.sql.run('DELETE FROM kv WHERE k = ?', key);
      return null;
    }
    return row;
  }

  #putRow(key, type, value, exp = null) {
    this.sql.run(
      'INSERT INTO kv (k, t, v, exp) VALUES (?, ?, ?, ?) ON CONFLICT(k) DO UPDATE SET t = excluded.t, v = excluded.v, exp = excluded.exp',
      key,
      type,
      value,
      exp,
    );
  }

  #deleteKeys(keys) {
    let count = 0;
    for (const k of keys) {
      if (this.#getRow(k)) {
        this.sql.run('DELETE FROM kv WHERE k = ?', k);
        count++;
      }
    }
    return count;
  }

  exec(args) {
    if (!Array.isArray(args) || args.length === 0) return { error: 'ERR empty command' };
    const cmd = String(args[0]).toUpperCase();
    const rest = args.slice(1).map((a) => (a === null || a === undefined ? '' : String(a)));
    const now = this.now();

    switch (cmd) {
      case 'PING':
        return { ok: rest[0] ?? 'PONG', simple: rest.length === 0 };
      case 'ECHO':
        return { ok: rest[0] ?? '' };
      case 'QUIT':
      case 'SELECT':
      case 'CLIENT':
        return { ok: 'OK', simple: true };
      case 'COMMAND':
        return { ok: [] };
      case 'INFO':
        return { ok: '# Server\r\nredis_version:7.2.0\r\n' };
      case 'HELLO':
        return { ok: ['server', 'cf-do-redis', 'version', '7.2.0', 'proto', 2] };

      case 'GET': {
        const row = this.#getRow(rest[0]);
        if (!row) return { ok: null };
        if (row.t !== 'string') return wrongType();
        return { ok: row.v };
      }

      case 'GETDEL': {
        const row = this.#getRow(rest[0]);
        if (!row) return { ok: null };
        if (row.t !== 'string') return wrongType();
        this.sql.run('DELETE FROM kv WHERE k = ?', rest[0]);
        return { ok: row.v };
      }

      case 'SET': {
        const [key, value, ...opts] = rest;
        if (key === undefined || value === undefined) return { error: 'ERR wrong number of arguments' };
        let nx = false;
        let xx = false;
        let get = false;
        let keepTtl = false;
        let exp = null;
        for (let i = 0; i < opts.length; i++) {
          const flag = opts[i].toUpperCase();
          if (flag === 'NX') nx = true;
          else if (flag === 'XX') xx = true;
          else if (flag === 'GET') get = true;
          else if (flag === 'KEEPTTL') keepTtl = true;
          else if (flag === 'EX') exp = now + Number(opts[++i]) * 1000;
          else if (flag === 'PX') exp = now + Number(opts[++i]);
          else if (flag === 'EXAT') exp = Number(opts[++i]) * 1000;
          else if (flag === 'PXAT') exp = Number(opts[++i]);
          else return { error: 'ERR syntax error' };
        }
        const existing = this.#getRow(key);
        if (get && existing && existing.t !== 'string') return wrongType();
        if ((nx && existing) || (xx && !existing)) return { ok: get ? (existing?.v ?? null) : null };
        const finalExp = keepTtl ? (existing?.exp ?? null) : exp;
        if (finalExp !== null && finalExp <= now) {
          this.sql.run('DELETE FROM kv WHERE k = ?', key);
        } else {
          this.#putRow(key, 'string', value, finalExp);
        }
        return get ? { ok: existing?.v ?? null } : { ok: 'OK', simple: true };
      }

      case 'SETEX': {
        const [key, seconds, value] = rest;
        const sec = Number(seconds);
        if (!Number.isFinite(sec) || sec <= 0) return { error: 'ERR invalid expire time' };
        this.#putRow(key, 'string', value, now + sec * 1000);
        return { ok: 'OK', simple: true };
      }

      case 'PSETEX': {
        const [key, ms, value] = rest;
        const ttl = Number(ms);
        if (!Number.isFinite(ttl) || ttl <= 0) return { error: 'ERR invalid expire time' };
        this.#putRow(key, 'string', value, now + ttl);
        return { ok: 'OK', simple: true };
      }

      case 'MGET':
        return {
          ok: rest.map((k) => {
            const row = this.#getRow(k);
            return row && row.t === 'string' ? row.v : null;
          }),
        };

      case 'MSET': {
        if (rest.length === 0 || rest.length % 2 !== 0) return { error: 'ERR wrong number of arguments' };
        for (let i = 0; i < rest.length; i += 2) {
          this.#putRow(rest[i], 'string', rest[i + 1], null);
        }
        return { ok: 'OK', simple: true };
      }

      case 'INCR':
      case 'DECR':
      case 'INCRBY':
      case 'DECRBY': {
        const key = rest[0];
        const delta =
          cmd === 'INCR' ? 1 : cmd === 'DECR' ? -1 : cmd === 'INCRBY' ? Number(rest[1]) : -Number(rest[1]);
        if (!Number.isInteger(delta)) return { error: 'ERR value is not an integer or out of range' };
        const row = this.#getRow(key);
        if (row && row.t !== 'string') return wrongType();
        const current = row ? Number(row.v) : 0;
        if (!Number.isInteger(current)) return { error: 'ERR value is not an integer or out of range' };
        const next = current + delta;
        this.#putRow(key, 'string', String(next), row?.exp ?? null);
        return { ok: next };
      }

      case 'DEL':
      case 'UNLINK':
        return { ok: this.#deleteKeys(rest) };

      case 'EXISTS': {
        let count = 0;
        for (const k of rest) if (this.#getRow(k)) count++;
        return { ok: count };
      }

      case 'EXPIRE':
      case 'PEXPIRE': {
        const key = rest[0];
        const row = this.#getRow(key);
        if (!row) return { ok: 0 };
        const ttl = Number(rest[1]) * (cmd === 'EXPIRE' ? 1000 : 1);
        if (ttl <= 0) {
          this.sql.run('DELETE FROM kv WHERE k = ?', key);
          return { ok: 1 };
        }
        this.sql.run('UPDATE kv SET exp = ? WHERE k = ?', now + ttl, key);
        return { ok: 1 };
      }

      case 'PERSIST': {
        const row = this.#getRow(rest[0]);
        if (!row || row.exp === null) return { ok: 0 };
        this.sql.run('UPDATE kv SET exp = NULL WHERE k = ?', rest[0]);
        return { ok: 1 };
      }

      case 'TTL':
      case 'PTTL': {
        const row = this.#getRow(rest[0]);
        if (!row) return { ok: -2 };
        if (row.exp === null) return { ok: -1 };
        const remaining = Math.max(0, row.exp - now);
        return { ok: cmd === 'PTTL' ? remaining : Math.ceil(remaining / 1000) };
      }

      case 'TYPE': {
        const row = this.#getRow(rest[0]);
        return { ok: row ? row.t : 'none', simple: true };
      }

      case 'SCAN': {
        const cursor = Math.max(0, Number(rest[0] || 0));
        let match = null;
        let count = 100;
        for (let i = 1; i < rest.length; i += 2) {
          const opt = rest[i]?.toUpperCase();
          if (opt === 'MATCH') match = globToRegex(rest[i + 1] ?? '*');
          else if (opt === 'COUNT') count = Math.max(1, Number(rest[i + 1] || 100));
        }
        this.sql.run('DELETE FROM kv WHERE exp IS NOT NULL AND exp <= ?', now);
        const rows = this.sql.all('SELECT k FROM kv ORDER BY k');
        const keys = rows.map((r) => r.k).filter((k) => !match || match.test(k));
        const slice = keys.slice(cursor, cursor + count);
        const nextCursor = cursor + count < keys.length ? String(cursor + count) : '0';
        return { ok: [nextCursor, slice] };
      }

      case 'HGET': {
        const row = this.#getRow(rest[0]);
        if (!row) return { ok: null };
        if (row.t !== 'hash') return wrongType();
        const map = JSON.parse(row.v);
        return { ok: Object.hasOwn(map, rest[1]) ? map[rest[1]] : null };
      }

      case 'HSET':
      case 'HMSET': {
        const [key, ...pairs] = rest;
        if (pairs.length === 0 || pairs.length % 2 !== 0) return { error: 'ERR wrong number of arguments' };
        const row = this.#getRow(key);
        if (row && row.t !== 'hash') return wrongType();
        const map = row ? JSON.parse(row.v) : {};
        let added = 0;
        for (let i = 0; i < pairs.length; i += 2) {
          if (!Object.hasOwn(map, pairs[i])) added++;
          map[pairs[i]] = pairs[i + 1];
        }
        this.#putRow(key, 'hash', JSON.stringify(map), row?.exp ?? null);
        return cmd === 'HMSET' ? { ok: 'OK', simple: true } : { ok: added };
      }

      case 'HMGET': {
        const [key, ...fields] = rest;
        const row = this.#getRow(key);
        if (row && row.t !== 'hash') return wrongType();
        const map = row ? JSON.parse(row.v) : {};
        return { ok: fields.map((f) => (Object.hasOwn(map, f) ? map[f] : null)) };
      }

      case 'HDEL': {
        const [key, ...fields] = rest;
        const row = this.#getRow(key);
        if (!row) return { ok: 0 };
        if (row.t !== 'hash') return wrongType();
        const map = JSON.parse(row.v);
        let removed = 0;
        for (const f of fields) {
          if (Object.hasOwn(map, f)) {
            delete map[f];
            removed++;
          }
        }
        if (Object.keys(map).length === 0) this.sql.run('DELETE FROM kv WHERE k = ?', key);
        else this.#putRow(key, 'hash', JSON.stringify(map), row.exp);
        return { ok: removed };
      }

      case 'HGETALL': {
        const row = this.#getRow(rest[0]);
        if (!row) return { ok: [] };
        if (row.t !== 'hash') return wrongType();
        const flat = [];
        for (const [k, v] of Object.entries(JSON.parse(row.v))) flat.push(k, v);
        return { ok: flat };
      }

      case 'HEXISTS': {
        const row = this.#getRow(rest[0]);
        if (!row) return { ok: 0 };
        if (row.t !== 'hash') return wrongType();
        return { ok: Object.hasOwn(JSON.parse(row.v), rest[1]) ? 1 : 0 };
      }

      case 'HLEN': {
        const row = this.#getRow(rest[0]);
        if (!row) return { ok: 0 };
        if (row.t !== 'hash') return wrongType();
        return { ok: Object.keys(JSON.parse(row.v)).length };
      }

      case 'HINCRBY': {
        const [key, field, inc] = rest;
        const delta = Number(inc);
        if (!Number.isInteger(delta)) return { error: 'ERR value is not an integer or out of range' };
        const row = this.#getRow(key);
        if (row && row.t !== 'hash') return wrongType();
        const map = row ? JSON.parse(row.v) : {};
        const current = Object.hasOwn(map, field) ? Number(map[field]) : 0;
        if (!Number.isInteger(current)) return { error: 'ERR hash value is not an integer' };
        const next = current + delta;
        map[field] = String(next);
        this.#putRow(key, 'hash', JSON.stringify(map), row?.exp ?? null);
        return { ok: next };
      }

      case 'LPUSH':
      case 'RPUSH': {
        const [key, ...vals] = rest;
        const row = this.#getRow(key);
        if (row && row.t !== 'list') return wrongType();
        const list = row ? JSON.parse(row.v) : [];
        for (const v of vals) {
          if (cmd === 'LPUSH') list.unshift(v);
          else list.push(v);
        }
        this.#putRow(key, 'list', JSON.stringify(list), row?.exp ?? null);
        return { ok: list.length };
      }

      case 'LPOP':
      case 'RPOP': {
        const row = this.#getRow(rest[0]);
        if (!row) return { ok: null };
        if (row.t !== 'list') return wrongType();
        const list = JSON.parse(row.v);
        const item = cmd === 'LPOP' ? list.shift() : list.pop();
        if (list.length === 0) this.sql.run('DELETE FROM kv WHERE k = ?', rest[0]);
        else this.#putRow(rest[0], 'list', JSON.stringify(list), row.exp);
        return { ok: item ?? null };
      }

      case 'LRANGE': {
        const row = this.#getRow(rest[0]);
        if (!row) return { ok: [] };
        if (row.t !== 'list') return wrongType();
        const list = JSON.parse(row.v);
        const len = list.length;
        let start = Number(rest[1]);
        let stop = Number(rest[2]);
        if (start < 0) start = Math.max(0, len + start);
        if (stop < 0) stop = len + stop;
        if (start >= len || start > stop) return { ok: [] };
        return { ok: list.slice(start, Math.min(len, stop + 1)) };
      }

      case 'LLEN': {
        const row = this.#getRow(rest[0]);
        if (!row) return { ok: 0 };
        if (row.t !== 'list') return wrongType();
        return { ok: JSON.parse(row.v).length };
      }

      case 'LTRIM': {
        const row = this.#getRow(rest[0]);
        if (!row) return { ok: 'OK', simple: true };
        if (row.t !== 'list') return wrongType();
        const list = JSON.parse(row.v);
        const len = list.length;
        let start = Number(rest[1]);
        let stop = Number(rest[2]);
        if (start < 0) start = Math.max(0, len + start);
        if (stop < 0) stop = len + stop;
        const trimmed = start >= len || start > stop ? [] : list.slice(start, Math.min(len, stop + 1));
        if (trimmed.length === 0) this.sql.run('DELETE FROM kv WHERE k = ?', rest[0]);
        else this.#putRow(rest[0], 'list', JSON.stringify(trimmed), row.exp);
        return { ok: 'OK', simple: true };
      }

      case 'SADD': {
        const [key, ...members] = rest;
        const row = this.#getRow(key);
        if (row && row.t !== 'set') return wrongType();
        const set = new Set(row ? JSON.parse(row.v) : []);
        let added = 0;
        for (const m of members) {
          if (!set.has(m)) {
            set.add(m);
            added++;
          }
        }
        this.#putRow(key, 'set', JSON.stringify([...set]), row?.exp ?? null);
        return { ok: added };
      }

      case 'SREM': {
        const [key, ...members] = rest;
        const row = this.#getRow(key);
        if (!row) return { ok: 0 };
        if (row.t !== 'set') return wrongType();
        const set = new Set(JSON.parse(row.v));
        let removed = 0;
        for (const m of members) if (set.delete(m)) removed++;
        if (set.size === 0) this.sql.run('DELETE FROM kv WHERE k = ?', key);
        else this.#putRow(key, 'set', JSON.stringify([...set]), row.exp);
        return { ok: removed };
      }

      case 'SMEMBERS': {
        const row = this.#getRow(rest[0]);
        if (!row) return { ok: [] };
        if (row.t !== 'set') return wrongType();
        return { ok: JSON.parse(row.v) };
      }

      case 'SISMEMBER': {
        const row = this.#getRow(rest[0]);
        if (!row) return { ok: 0 };
        if (row.t !== 'set') return wrongType();
        return { ok: new Set(JSON.parse(row.v)).has(rest[1]) ? 1 : 0 };
      }

      case 'SCARD': {
        const row = this.#getRow(rest[0]);
        if (!row) return { ok: 0 };
        if (row.t !== 'set') return wrongType();
        return { ok: JSON.parse(row.v).length };
      }

      default:
        return { error: `ERR unknown command '${cmd}'` };
    }
  }
}

export async function redisRequest(request, env) {
  if (!env.REDIS) return new Response(null, { status: 503 });
  if (request.headers.get('authorization') !== 'Bearer ' + REDIS_TOKEN)
    return new Response(null, { status: 403 });
  return env.REDIS.getByName('preview').fetch(request);
}
