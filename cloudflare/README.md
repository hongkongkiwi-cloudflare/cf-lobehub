# Cloudflare downstream plan

**Goal** — Run the LobeHub web app and server on Cloudflare with the smallest maintainable set of differences. Use [official LobeHub clients](https://github.com/lobehub/lobehub/releases) and keep their server API working.

**Architecture** — Track [canary](https://github.com/lobehub/lobehub/tree/canary) for early compatibility work. Track [stable releases](https://github.com/lobehub/lobehub/releases/latest) independently for production. Apply the same small, reviewed Cloudflare changes to each source tree. A canary commit can lack fixes present on the stable branch.

**Tech stack** — Git, GitHub Actions and HexyBot on Node 24 for maintenance. LobeHub uses Hono, Vite, Drizzle and PostgreSQL. The stable preview runs separately from canary. Production data services and promotion are still proposals.

## Daily review

[HexyBot upstream](../.github/workflows/hexybot-upstream.yml) runs at 06:17 Hong Kong time and on manual dispatch from `canary`. The pinned HexyBot Action reads the [repository policy](../.hexybot/upstream.json) and summarizes the public comparison. A capped report requires checking the full comparison. Git uses the actual snapshots for the candidate. The workflow has no model, deployment or App credentials.

1. Read the [adopted upstream SHA](upstream.sha) on `canary`. Fetch the official stable releases and verify [stable source records](stable.txt) against Git tags. Each line holds a tag, peeled commit and release ID. Tracking starts at v2.3.11. The file records discovery only.
2. If either source changed, use the last adopted upstream tree as the three-way merge base. The workflow keeps upstream Actions definitions in [an inactive directory](../.github/upstream-workflows), including new definitions. Only downstream workflows belong in the active directory. No incoming build script runs during import.
3. After pushing `hexybot/upstream`, the workflow runs `scripts/upstream.ts publish-pr` with `HEXYBOT_PR_TOKEN` (if configured) or `github.token` and `PR_FALLBACK=summary`. When organization policy blocks Actions from creating PRs (HTTP 403), open the [pending comparison](https://github.com/hongkongkiwi-cloudflare/cf-lobehub/compare/canary...hexybot/upstream?expand=1) from the run summary and create one review PR into this fork's `canary`. Subsequent runs append to that branch only when its tree can be reproduced. Do not edit it. Use a separate branch for adaptations.
4. Inspect migrations, auth, API contracts, lockfiles, agent instructions, deployment inputs and the actual source delta. Run appropriate upstream checks and the Cloudflare contract tests below as they become available. Passing importer tests alone says nothing about runtime compatibility. Use a merge commit and delete the merged review branch. Only merging advances the adopted SHA.

A conflict, changed license, moved tag, missing history or edited branch stops preparation, emits structured `status` and `handoff` outputs, and needs investigation. The default fetch covers 512 upstream commits, 64 downstream commits (both configurable via `upstreamDepth`/`downstreamDepth` policy or Action inputs) and up to 500 recent release entries. For a gap, fetch more history in an isolated clone, confirm ancestry and reconcile every missed stable source. Preserve manual commits. Rebuild the candidate on a separate branch and review the pin with the changes. Never reset the downstream to upstream or advance just the pin to silence a failure.

## Using the shared Action

Run `actionlint .github/workflows/hexybot-upstream.yml` here. Run `node --test test/upstream-tracking.test.ts` in the HexyBot checkout at the pinned version. Before upgrading, replay a known upstream interval and compare the resulting tree. Dispatch from this fork's default branch and confirm that unchanged inputs create no commit.

For another project, follow the [HexyBot enrollment guide](https://github.com/hexybot/hexybot/blob/main/docs/maintenance.md#track-a-public-downstream-project-pilot). Give it its own repository IDs, baseline, adapter directory and optional stable release records. Start with read-only permissions. Keep its compatibility tests local. Never copy LobeHub's pins or assume the source and destination branches match.

The root agent instructions, GitHub workflow and HexyBot policy live at their discovery paths. Remove those integrations if the fork stops tracking upstream. Keep the workflow archive inactive while tracking.

To pause updates, disable **HexyBot upstream** in Actions. To undo an accepted import, revert its merge including the pin and reconcile the review branch before resuming. Reverting source does not undo a database migration.

## Disposable Cloudflare preview

[The preview](preview/) runs the digest-pinned official server for [v2.3.11](https://github.com/lobehub/lobehub/releases/tag/v2.3.11) behind a Worker. This release serves Next.js. Canary uses Hono. Keep their health probes separate. No upstream source files are patched for the preview.

Use synthetic data only. The single container sleeps after five minutes idle. On every start it creates a new PostgreSQL 17 database with pgvector and fresh auth and encryption keys. Disk synchronization is disabled for this disposable database. Search uses the built-in `pg_like` mode without ParadeDB ranking. General outbound internet is disabled. The internal model endpoint routes requests to the Workers AI binding. Never attach live credentials, a real database or production traffic.

From `cloudflare/preview`, run `npm ci --ignore-scripts --workspaces=false`, then `node --test verify*.mjs`. The [contract workflow](../.github/workflows/cloudflare-preview.yml) also builds the image, checks its application version against the stable ledger and probes health, redirect, sign-in and anonymous session behavior. These checks exercise the pinned stable image. They do not certify the incoming canary build.

For browser access, visit the preview and enter the private preview key. The Worker issues an eight-hour Secure, HttpOnly cookie. Sign in to LobeHub separately using synthetic credentials. For automated probes provide the secret `PREVIEW_TOKEN` in the `x-preview-token` header. The Worker strips both the key and its session cookie before forwarding. With the token in the environment run `node smoke.mjs "$PREVIEW_ORIGIN"`. Keep the secret out of Git, URLs, logs and builds. Rotate it with Wrangler. To stop the preview, disable its public route and remove the preview container application.

For each new stable release compare the official release, source SHA and image version. Inspect the Docker Hub manifest with `docker buildx imagetools inspect lobehub/lobehub:VERSION` (omit the leading v). Update the digest and `version.txt` in a reviewed PR. Run both local and remote probes and record the Worker revision. Revert both pins and redeploy the previous reviewed overlay if the preview fails. Production requires the additional gates below.

## Cloudflare service adapters

- **Database.** Run `wrangler d1 execute "$DATABASE_NAME" --remote --file sessions.sql` before binding `SESSIONS`. D1 stores random preview session IDs and expiration times. Delete a row to revoke access. Without that binding the Worker verifies signed tickets locally. Application accounts, conversations, embeddings and migrations still require PostgreSQL. Never set DATABASE_URL to a D1 identifier. Port individual data access methods with parity tests for both engines before changing that contract.
- **Inference.** Set PREVIEW_ORIGIN to the trusted HTTPS origin for remote probes. The preview exposes one OpenAI-compatible model through a container-only hostname. The Worker delegates to Workers AI. Use `node probe-chat.mjs http://127.0.0.1:43210` with the local fake provider as in CI. Against the preview the same test creates a synthetic account and incurs one model request. No model provider token goes into the image.
- **Objects.** Bind a private R2 bucket as `OBJECTS` and generate a random `OBJECT_KEY` Worker secret. This key signs requests within this deployment and has no Cloudflare API privileges. LobeHub uses its existing S3 client. The adapter handles individual GET, HEAD, PUT (up to 32 MiB) and server DELETE requests. Presigned browser URLs expire and serve attachments from the same origin. Multipart operations, list and bulk deletion are unsupported. Keep the bucket private and separate for each deployment. Files outlive the disposable application database. Use synthetic objects and clean them up after testing.
- **Redis.** Bind a SQLite-backed `LobeRedis` Durable Object as `REDIS` to expose a strongly consistent, container-only Redis endpoint at `http://redis.lobe.internal/cmd`. When `REDIS_PROXY_URL` is set, `start.sh` launches a local RESP2 TCP bridge on `127.0.0.1:6379` (`redis-proxy.mjs`) and sets `REDIS_URL=redis://127.0.0.1:6379` without patching upstream. Without the `REDIS` binding, `REDIS_URL` stays unset and upstream disables its optional Redis client. Do not use eventually consistent KV for locks, claims or counters. Lua `EVAL` scripts and pub/sub still require a full Redis engine when scaling beyond single-instance coordination.

## Service scope and next steps (proposed)

1. **Capture the service contract.** Start with failing probes under `cloudflare/tests/` for a served SPA route, login and session renewal, model listing, streamed chat and cancellation, persistence after reconnect and cross-user isolation. Use a fake provider, disposable stores and the same fixtures against the upstream server and the Cloudflare preview. Record any intentional difference.
2. **Choose the smallest runtime change.** Try the Hono fetch handler and static assets on Workers. Inventory Node-only work in `apps/server/src/services/fileParse`, subprocesses, background jobs, Redis, long connections and upload limits. If a Node service is needed, test the unmodified server in a Cloudflare Container behind a Worker before porting internals. Test uploads against R2 through the existing S3 interface.
3. **Prove data compatibility.** Start with PostgreSQL and test [Hyperdrive](https://developers.cloudflare.com/hyperdrive/) for Worker connections. Check pool behavior, session semantics, migrations, JSONB, transactions, full-text search and vector ranking. [D1 uses SQLite semantics](https://developers.cloudflare.com/d1/). Evaluate a narrow D1 adapter only for an isolated workload that passes the same tests. Avoid forking the schema or translating arbitrary SQL.
4. **Limit local edits.** Keep a list here of every necessary upstream code change, its reason, contract test and removal condition. Prefer configuration, provider interfaces and upstreamable fixes. Currently there are no runtime patches. Keep upstream client sources intact to avoid deletion conflicts. Exclude desktop, mobile, CLI, SDK publishing, signing and update servers from our build. If an official client fails, reproduce against the official server first and prefer fixing the server boundary.
5. **Gate promotion.** Build the exact stable tag plus the reviewed overlay in isolation. Verify stable-only changes, schema upgrades and rollback using a disposable previous-version database. Exercise the same web and official-client probes against staging. Review [upstream license terms](../LICENSE) and permissions for the intended use before distributing a modified build.

## Releases (proposed)

- Refer users to the official release for clients and upstream notes. Ignore PR nightlies and desktop-only rebuilds for service deployment. Record why a stable version was skipped. Check server, web, shared packages, dependencies, migrations and build inputs before declaring it client-only.
- Give a verified service build its own version, for example `cf-v2.3.11.1`. Increment the suffix for a Cloudflare-only fix. Record the upstream tag and SHA, overlay commit, tested artifact digest, schema version, differences, checks and previous working deployment. Never label a canary build as stable.
- Require approval for production. Promote the tested artifact, verify the live version and health, then repeat the client smoke tests. Restore the previous version on failure only when its schema is compatible. Otherwise stop and follow the reviewed data recovery plan. Never republish official binaries or reuse upstream package identities.

## Reusable HexyBot features (proposed)

1. **Source registration and history.** Store repository IDs, tracked refs, release filters, accepted SHA, protected paths and budgets per installation. Separate discovered, proposed, merged, verified, released and deployed states. Test a fork, unrelated histories, missing pages, moved tags and replay after a crash.
2. **One review per source.** Rebuild the three-way candidate deterministically, report local changes and identify redundant patches. Use a scoped App publisher to maintain one draft with current CI and a compare link. Stop on human edits, permission changes or unresolved conflicts.
3. **Compatibility checks and targeted repair.** Run trusted tests against the baseline and candidate without publisher secrets. Give an agent only the failing contract and bounded code context. Require an independent rerun and a reviewed patch before adoption.
4. **Release and fleet tracking.** Show source lag, pending security fixes, patch count, failing contracts and deployed version for each enrolled service. Reuse a versioned workflow with repository-specific adapters. Test isolation and retry budgets on a second project before widening access.
