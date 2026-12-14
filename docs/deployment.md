# Running Sidebar

The same Worker and Effect UI run in both installations. Each installation
has its own members, grants, evidence and feedback queues.

## Private staging

[Staging](https://staging.sidebar.run/pilot) is an invite-only Cloudflare
installation. Anyone can load the sign-in form and OAuth metadata. Workspace
content requires an authenticated member. Demo endpoints and synthetic mail
are disabled. The deployment has no workers.dev URL or preview subdomain.

Alchemy manages the Worker, custom domain, D1 database and migrations,
SQLite-backed Durable Objects, email binding and `mail.staging.sidebar.run`
sending subdomain. The only sender is `login@mail.staging.sidebar.run`.
Message previews and Worker observability are disabled for the pilot.

The staging deployer uses a configured Cloudflare profile and keeps the
encrypted Alchemy state under `~/.local/share/sidebar/staging/alchemy`.
Keep that directory across checkouts. Back it up separately from the state
passphrase. Run deployments from the operator account that holds the state.
To move operators, transfer that state and provision the same credentials
through a secure channel. Never provision a second empty state store against
the same domain.

The operator's private `~/.local/share/sidebar/staging/config.env` file
has mode 0600 and contains `SIDEBAR_OWNER`, `SIDEBAR_SECRET` and
`ALCHEMY_STATE_PASSPHRASE`. Use a verified lowercase email address and
two different high-entropy values, each at least 32 characters long.
`SIDEBAR_HANDLE` sets the first owner’s handle and defaults to `owner`.
The owner setting only initializes
an empty workspace. Editing it does not reassign membership.

```sh
pnpm verify
pnpm deploy:staging
```

Deploy explicitly from a clean, committed checkout. The second command runs
the authentication suite again before applying the staging stack. It reads
the private settings after the tests. The production command and any other
stage are blocked. CI runs tests only. Keep promotion disabled until shared
state, production domains, recovery, provider spend alerts, quotas and
retention policy are ready. Alchemy state records infrastructure. It is
separate from backups of workspace data.

After deploying, check that `/pilot` goes to sign-in, anonymous `/mcp` and
`/pilot/workspace` return 401, the three demo endpoints return 404, and
the sender reports ready. Only request a real code for an authorized address.
A code expires in five minutes. If you close the original tab, use
[Enter an existing code](https://staging.sidebar.run/connect?code).
Resume an interrupted OAuth connection from its client.

## Self-host a single installation

Use Docker Compose with an operator-managed mail service and an HTTPS reverse
proxy. No Surfside account, hosted Sidebar connection or Cloudflare account
is needed. The container runs workerd through Miniflare with local D1 and
Durable Object SQLite files in the `data` volume. Treat this as a pilot
runtime. Use one replica per volume.

1. Copy `.env.example` to `.env` and restrict the file to the operator.
   Set the canonical HTTPS origin with no trailing slash, the initial owner,
   a lowercase handle without `@`, a persistent random secret, a verified
   sender and your mail provider settings. For example, `openssl rand -hex 32`
   generates a secret. Never commit those values.
2. Set `SIDEBAR_MAIL_URL` to an HTTPS endpoint that accepts a JSON POST
   with `from`, `to`, `subject` and `text`, authenticated with
   `Authorization: Bearer <SIDEBAR_MAIL_TOKEN>`. A 2xx response signals
   acceptance. The gateway refuses redirects. A Resend-compatible provider
   or an operator-owned mail adapter works with this contract.
3. Run `docker compose up -d --build`. The published port binds only to
   `127.0.0.1` on the Docker host. Terminate HTTPS in front of it and
   preserve the original Host and Origin headers. Disable proxy logging of
   query strings, cookies, authorization headers and bodies. For a local
   smoke test, `http://127.0.0.1:8787` is also a valid origin.
4. Open `/pilot` and sign in as the configured owner. Invite members in
   **Filters and tools → Workspace**. Each member can add `/mcp` on this
   origin or follow [the client guide](client.md) with `--origin`.

A temporary provider failure leaves the invitation available for retry.
Use the same email and handle to resend. Sign-in codes, client grants and
membership are scoped to this installation.

## Offline export and recovery

Stop writes before copying the SQLite volume. Protect the archive like
the database. Store a separate, private copy of the configuration,
including the stable signing secret. A backup contains identity and OAuth
records, messages, citations, issue summaries, pending drafts and receipts.

```sh
umask 077
docker compose stop sidebar
docker compose run -T --no-deps --rm sidebar tar -C /data -czf - . > sidebar-backup.tgz
gzip -t sidebar-backup.tgz
docker compose start sidebar
```

Restore on a clean installation with the same configuration and application
version. Keep the original stopped when using the same public origin. The
guard below refuses a volume with existing data.

```sh
docker compose build sidebar
docker compose run -T --no-deps --rm sidebar sh -ec 'test -z "$(ls -A /data)" && tar -xzf - -C /data' < sidebar-backup.tgz
docker compose up -d
```

Verify a prior member and agent can sign in, an unanswered question still
has its references, and feedback and revocations agree with the backup.
Review grants and removals made after the snapshot before reopening access.
Changing the origin requires new agent connections. Cloudflare recovery
requires a separate D1 and Durable Object recovery plan.
