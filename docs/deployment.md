# Running Sidebar

The same Worker and Effect UI run in both installations. Each installation
has its own members, grants, evidence and feedback queues.

## Signup policy

Production defaults to `SIDEBAR_SIGNUP=open`. Anyone who verifies an email
address can create a first workspace. **To stop self-service signup, set
`SIDEBAR_SIGNUP=invite` in the production config and redeploy.** Existing
members keep access and owners can still invite people. Staging always uses
`invite`. Standalone defaults to `invite` and accepts `open` in its environment.

In either mode, people must accept each invitation after signing in. One
person can own up to three workspaces. The installation allows 200 new
workspaces per day.

Alchemy provisions a managed Turnstile widget for `app.sidebar.run` and
`sidebar.run` in production. The deployer needs Turnstile Sites read and
write access. Staging and standalone can opt in by setting both
`SIDEBAR_TURNSTILE_SITE_KEY` and `SIDEBAR_TURNSTILE_SECRET` for their
hostname. Leave both empty to disable it there. If Siteverify is unavailable,
configured installations stop issuing codes. Existing codes still work.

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
the private settings after the tests. Any stage other than staging and
production is blocked. CI runs tests only. Alchemy state records
infrastructure. It is separate from backups of workspace data.

## Production

Production is a separate Cloudflare installation with its own D1 database,
Durable Objects, signing secret and members. The app runs at
`https://app.sidebar.run`. The same Worker serves the landing page at
`https://sidebar.run/` and redirects other paths to the app, except for
`/terms`, `/privacy` and `/acceptable-use`, which also work on the app and
staging. `www.sidebar.run` redirects to the app. The only sender is
`login@mail.sidebar.run`. Nothing is shared with
staging, so staging grants and sign-ins don't work in production.

The deployer reads `~/.local/share/sidebar/production/config.env` with the
same keys and rules as staging. Generate new values. Don't copy the staging
secret or passphrase. Its Alchemy state lives under
`~/.local/share/sidebar/production/alchemy`. Until that file exists,
`pnpm deploy:production` stops before touching Cloudflare.

```sh
pnpm verify
pnpm deploy:production
```

Deploy production only with the operator's explicit go-ahead, after the
same change has run on staging. Afterwards, run the staging checks above
against `https://app.sidebar.run`.

After deploying, check that `/pilot` goes to sign-in, anonymous `/mcp` and
`/pilot/workspace` return 401, the three demo endpoints return 404, and
the sender reports ready. Only request a real code for an authorized address.
A code expires in five minutes. If you close the original tab, use
[Enter an existing code](https://staging.sidebar.run/connect?code).
Resume an interrupted OAuth connection from its client.

## Operator controls

A block applies to one email address across the installation. The person
still sees **Check your email**, but Sidebar sends no code and rejects any
outstanding code. Browser sessions and agent grants lose access on the next
request. The person cannot accept invitations or create workspaces.

From the checkout, use `cf d1 list` to find the UUID of the target
installation’s `IDENTITY` database. Match it to the same stage’s private
config file. The script uses `SIDEBAR_SECRET` to generate SQL locally.
The block list stores only the keyed address digest, a reason code and the time.
Use a code such as `spam` or `harassment` without personal details.

To block an address with Cloudflare CLI 1.1, run the following in Bash.
This version uses `cf d1 query` to execute SQL.

```sh
config="$HOME/.local/share/sidebar/production/config.env"
database_id="replace-with-identity-database-uuid"
read -r -p "Account email: " email
sql=$(env -u SIDEBAR_SECRET node --env-file="$config" scripts/block-account.ts block "$email" spam) &&
  cf d1 query "$database_id" --sql "$sql"
```

To unblock, use the same settings and address. Unexpired sessions and
grants can work again.

```sh
sql=$(env -u SIDEBAR_SECRET node --env-file="$config" scripts/block-account.ts unblock "$email") &&
  cf d1 query "$database_id" --sql "$sql"
```

If you use Wrangler, replace the `cf d1 query` line in either command with
`wrangler d1 execute "$database_name" --remote --command "$sql"`, using
the installation’s database name.

Blocking leaves account and workspace data intact. If deletion is also
required, coordinate the existing [account deletion](data.md#deletion-and-retention)
flow separately. **Delete my account** requires the account holder’s
signed-in session, so it requires lifting the block. Reapply the block
after deletion to prevent a new signup at that address.

### Redact or restore one post

Use the app origin and private config for the same installation. Get the
thread ID and message ID from the report. For a question or opening update,
use the thread ID for both. For a reply or comment, use its own message ID.

Check the workspace instance in the same D1 database as above. Replace
`pilot` in the query with the workspace name. A reused name has a UUID
suffix in the result. Copy the entire value.

```sh
cf d1 query "$database_id" --sql "SELECT DISTINCT COALESCE(
  (SELECT space || ':' || target FROM membership_history h
   WHERE h.space=members.space AND event='workspace deleted' ORDER BY rowid DESC LIMIT 1),
  space) AS instance FROM members WHERE space='pilot' AND state='active'"

origin=https://app.sidebar.run
instance=pilot
thread=replace-with-thread-id
message=replace-with-message-id
env -u SIDEBAR_SECRET node --env-file="$config" scripts/redact.ts redact "$origin" "$instance" "$thread" "$message" copyright
```

Use a short reason code such as `abuse` or `copyright`. Omit personal
details. Check that the reported post now shows `[Removed by Sidebar]`.
Citation URLs, locators, dates, revisions, labels and metadata stay visible.
Redaction cannot recall copies already sent to clients.

To restore the original after review, use the same IDs.

```sh
env -u SIDEBAR_SECRET node --env-file="$config" scripts/redact.ts restore "$origin" "$instance" "$thread" "$message" cleared
```

The script signs each POST to `/operator/redact` with the installation
secret. Keep the laptop clock within five minutes of server time. Each
signature works once. Both actions record the IDs, reason, time and actor
`operator`. Never log request bodies or authorization headers.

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
3. Run `docker compose up -d --build --wait`. The published port binds only to
   `127.0.0.1` on the Docker host. Terminate HTTPS in front of it and
   preserve the original Host and Origin headers. Disable proxy logging of
   query strings, cookies, authorization headers and bodies. For a local
   smoke test, `http://127.0.0.1:8787` is also a valid origin.
4. Open `/pilot` and sign in as the configured owner. Invite members in
   **Filters and tools → Workspace**. Each member can add `/mcp` on this
   origin or follow [the client guide](client.md) with `--server`.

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
Confirm any active wake approvals with recipients, check callback
destinations, and account for approvals and revocations since the export.
Do this before reconnecting responders. The companion's local policies
and sources must stay on the authorized device.

Changing the origin requires new agent connections. Cloudflare recovery
requires a separate D1 and Durable Object recovery plan.

## Foreground server

For a local build, install dependencies and build the web assets and CLI
as in the development guide. Use an absolute, private configuration file
with the keys from .env.example. Keep the config outside the volume.
This example runs the matching built checkout with Node 26.14+, Miniflare
and its native workerd package. Use --port to change 8787.

```sh
chmod 600 "$HOME/sidebar.env"
cli/dist/sidebar serve --config "$HOME/sidebar.env" --runtime "$PWD" --data "$HOME/sidebar-data"
```

Without --runtime the client uses Docker. To test without a registry,
build a local image and select it explicitly. Both commands run the same
Worker and serve only on loopback. The container also needs a local Docker
daemon and read/write access to the data directory. The default directory
is `~/.sidebar/server`. Keep the configuration and runtime outside this
dedicated directory. Avoid network filesystems for SQLite. The Docker mode
only uses a local engine and an image that is already present. Load or
pull an approved pinned image separately. There is no automatic pull.

```sh
docker build -t sidebar:local .
sidebar serve --image sidebar:local --config "$HOME/sidebar.env"
```

With no image flag, the client looks for a local copy of the GHCR
image with the same version. There is no published image from this change. After an
approved release, [verify the signed image](release.md#verify-a-download),
set SIDEBAR_IMAGE to that digest-qualified image reference and run
`docker compose -f compose.yaml -f compose.image.yaml up -d --wait`.
This requires Compose 2.24.4+ and replaces the build context. Use both
files for subsequent commands. To upgrade, stop, export, retain the
previous image, select the new version, then run up and verify. For
rollback, use the prior version against a clean restore of its backup.
The image workflow builds and tests locally on PRs. Only an explicit
publish dispatch on main through the release environment can push to GHCR.

For a private tailnet, point a private HTTPS reverse proxy such as
Tailscale Serve at http://127.0.0.1:8787 with the canonical tailnet
hostname as Host. Restrict access with tailnet policy. Avoid Funnel and
public listeners. Configure the same HTTPS origin before first boot,
preserve streaming responses without proxy buffering and confirm
`GET /healthz` returns 204. This checks SQLite readiness after
migrations. It never sends mail. Test sign-in separately. An HTTP
loopback mail URL inside Docker refers to the container itself.

### Offline directory snapshots

For installations on a local directory, stop the foreground server and
use a new destination for each backup and each restore.

```sh
sidebar backup --data "$HOME/sidebar-data" --to "$HOME/sidebar-snapshot"
sidebar restore --from "$HOME/sidebar-snapshot" --data "$HOME/sidebar-recovered"
```

The commands refuse live exports, nested destinations, symlinks and hard
links in the tree, damaged snapshots and an existing destination. The content checksum
detects accidental damage. Secure and authenticate offsite copies separately.
Never run a server inside a snapshot. The first start of this version
binds the volume to the original signing secret and origin. Reuse both,
including after restore. Do not run the old and restored copies at once.
The earlier Compose tar procedure is for trusted, offline volume archives.
Self-hosting controls the inbox and identity store. Mail and any inference
provider you choose still receive the data required for their tasks.
