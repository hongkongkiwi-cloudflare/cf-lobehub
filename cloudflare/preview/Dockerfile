FROM lobehub/lobehub@sha256:77e574894fa72ae986d232d172556b36961da627987ef54a64d07ab635cf2d24 AS lobe
FROM pgvector/pgvector@sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061
COPY --from=lobe /bin/node /usr/local/bin/node
COPY --from=lobe /app /app
COPY start.sh /start.sh
COPY redis-proxy.mjs /redis-proxy.mjs
WORKDIR /app
ENV NODE_ENV=production PORT=3210 HOSTNAME=0.0.0.0 DATABASE_DRIVER=node FTS_SEARCH_PROVIDER=pg_like
COPY --from=lobe /bin/node /bin/node
COPY --chown=postgres:postgres cache/ /app/.next/server/route-cache/
USER postgres
ENTRYPOINT ["/bin/sh","/start.sh"]
