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
exec node /app/startServer.js
