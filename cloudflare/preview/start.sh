#!/bin/sh
set -eu
umask 077
# This preview has no persistent volume or external database credentials.
export PGDATA="$(mktemp -d)"
random_secret() { node -p "require('crypto').randomBytes(32).toString('hex')"; }
password="$(random_secret)"
printf '%s\n' "$password" > "$PGDATA.pass"
initdb --no-sync --auth-local=trust --auth-host=scram-sha-256 --pwfile="$PGDATA.pass" --no-locale --encoding=UTF8 >/dev/null
rm "$PGDATA.pass"
pg_ctl -o "-F -h 127.0.0.1 -k $PGDATA" -w start
export DATABASE_URL="postgresql://postgres:$password@127.0.0.1:5432/postgres"
export KEY_VAULTS_SECRET="$(node -p "require('crypto').randomBytes(32).toString('base64')")"
export AUTH_SECRET="$(random_secret)"
if [ -n "${REDIS_PROXY_URL:-}" ]; then
  node /redis-proxy.mjs &
  node -e "
    const net = require('net');
    const wait = (n) => {
      const s = net.connect(6379, '127.0.0.1');
      s.once('connect', () => { s.destroy(); process.exit(0); });
      s.once('error', () => n > 0 ? setTimeout(() => wait(n - 1), 50) : process.exit(1));
    };
    wait(100);
  "
  export REDIS_URL="redis://127.0.0.1:6379"
fi
exec node /app/startServer.js
