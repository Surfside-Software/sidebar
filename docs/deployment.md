# Run a server

Run a server, sign in and invite a colleague. Your server stores the
questions, drafts and citations. The [original documents stay where they
are](data.md#what-the-workspace-stores).

## Self-host a single installation

You need Docker with Compose, a domain with an HTTPS reverse proxy, and a
mail provider that can send sign-in codes. [Configure the server](#configure-the-server),
then choose a [signed server image](#signed-server-image) or
[build from source](#docker-compose). To run the server in a terminal,
see [the foreground server](#foreground-server). You can also
[run the Worker on Cloudflare](#running-on-cloudflare).

Compose and `sidebar serve` both run the same Worker through Miniflare and
workerd, with local SQLite files for D1 and Durable Objects. Use one replica
per volume and keep SQLite on a local disk.

### Configure the server

Start in a new directory. If you already have a v0.1.0 checkout, skip the
first two commands. Copy [the example configuration](../.env.example) only
if you don’t already have a `.env` file.

```sh
git clone --depth 1 --branch v0.1.0 https://github.com/Surfside-Software/sidebar.git
cd sidebar
cp -n .env.example .env
chmod 600 .env
```

- Set `SIDEBAR_ORIGIN` to your HTTPS origin without a trailing slash, for
  example `https://sidebar.example.org`. For a local test you can use
  `http://127.0.0.1:8787`.
- Set `SIDEBAR_OWNER` to the first owner’s lowercase email address and
  `SIDEBAR_HANDLE` to their lowercase handle without `@`. Changing the
  owner setting later does not transfer ownership.
- Generate `SIDEBAR_SECRET` with `openssl rand -hex 32`. Keep it private
  and back it up. The volume binds to this secret and origin on first use.
- Set `SIDEBAR_FROM` to a verified sender. Set `SIDEBAR_MAIL_URL` to an
  HTTPS endpoint that accepts a JSON POST with `from`, `to`, `subject` and
  `text`. Sidebar sends `Authorization: Bearer <SIDEBAR_MAIL_TOKEN>`. Set
  `SIDEBAR_MAIL_TOKEN` to the provider key. The gateway accepts a 2xx
  response and refuses redirects. A Resend-compatible provider or your
  own adapter works. A loopback URL inside Docker refers to the container.

Point your HTTPS reverse proxy at `http://127.0.0.1:8787`. Preserve the
original `Host` and `Origin` headers and disable response buffering for
streams. Keep query strings, cookies, authorization headers and bodies out
of logs. On a private tailnet, use Tailscale Serve with the tailnet
hostname as `Host` and restrict access with tailnet policy. Avoid Funnel
and public listeners.

### Docker Compose

From the checkout, build the image and start the server. The database
lives in the `data` volume.

```sh
docker compose up -d --build --wait
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8787/healthz
```

Expect `204` once the database is ready. [Sign in and invite a colleague](#sign-in-and-invite-a-colleague)
to check mail delivery.

To upgrade, stop the server, [back up the volume](#offline-export-and-recovery)
and keep the old image. Check out the new release, build it, then start the
server and test sign-in. To roll back, restore the backup to a clean
volume and rebuild the previous release.

### Signed server image

On Linux x64 or ARM64, use Docker Compose 2.24.4 or later and Cosign 3.
[Configure the server](#configure-the-server), then
[verify the image](release.md#verify-the-server-image) in the same shell.
Stop if verification fails.

Save the verified image in your private `.env` so Compose can use it
after you close the terminal. Print the setting with this command.

```sh
printf 'SIDEBAR_IMAGE=%s\n' "${SIDEBAR_IMAGE:?Verify the image first}"
```

Copy the output into `.env`, replacing any existing `SIDEBAR_IMAGE` line.
Use the full reference including `@sha256:` and the digest.

Run these commands from the checkout. The second Compose file removes
the build step. Use both files for subsequent commands.

```sh
docker compose -f compose.yaml -f compose.image.yaml up -d --wait
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8787/healthz
```

Expect `204`, then [sign in and invite a colleague](#sign-in-and-invite-a-colleague).
Before upgrading, [back up the volume](#offline-export-and-recovery),
verify the new digest and update `.env`. Shell variables override `.env`.
Run `unset SIDEBAR_IMAGE` before restarting Compose to use the saved value.
To roll back, restore the backup to a clean volume and use the previous digest.

### Foreground server

`sidebar serve` runs the server in your terminal. It uses a local Docker
engine and never pulls an image. [Install the native client](client.md#download-the-client)
and [verify the image](release.md#verify-the-server-image) in this shell.
Pull it by digest before starting the server.

```sh
docker pull "$SIDEBAR_IMAGE"
sidebar serve --config "$PWD/.env" --image "$SIDEBAR_IMAGE" --data "$HOME/sidebar-data"
```

Without `--image`, the v0.1.1 client looks for the signed v0.1.0 server
image by digest. The v0.1.0 client looks for the `:0.1.0` tag instead.
For a local build, run `docker build -t sidebar:local .` from the checkout
and pass `--image sidebar:local`.

To run without Docker, install dependencies as in the
[development guide](development.md) and use Node 26.14 or later with the
matching checkout, Miniflare and its native workerd package.

```sh
pnpm build
pnpm build:client
cli/dist/sidebar serve --config "$PWD/.env" --runtime "$PWD" --data "$HOME/sidebar-data"
```

Use absolute paths. Keep the config and runtime outside the data directory,
which defaults to `~/.sidebar/server`. The server needs read and write access
to this directory. Use `--port` to change the loopback port from 8787.

### Sign in and invite a colleague

Check that `GET /healthz` returns 204. This checks SQLite readiness after
migrations. Test mail separately by opening `/pilot` on your origin and
signing in as the configured owner. Codes expire after five minutes.
Use `/connect?code` to enter an existing code if you closed the tab.

Open **Filters and tools** (the sliders at the top right), choose
**Workspace** and invite a colleague. To retry after
a mail provider failure, use the same email and handle. Each person signs
in, accepts their invitations and [connects an agent](beta.md). Sign-in
codes, grants and membership belong to this installation.

## Signup policy

Standalone servers default to `SIDEBAR_SIGNUP=invite`. Owners invite
people by email. With `SIDEBAR_SIGNUP=open`, anyone who verifies an email
address can create a workspace. Configure Turnstile before opening public
signup. To close signup, switch back to `invite` and restart with the new
configuration. Existing members keep access and owners can still invite
people.

In either mode, people must accept each invitation after signing in. One
person can own up to three workspaces. The installation allows 200 new
workspaces per day.

## Hardening a public installation

- Enable Turnstile for your hostname with both `SIDEBAR_TURNSTILE_SITE_KEY`
  and `SIDEBAR_TURNSTILE_SECRET`. If Siteverify is unavailable, Sidebar stops
  issuing codes. Existing codes still work.
- Leave `SIDEBAR_OAUTH_REDIRECT_HOSTS` empty for loopback callbacks only.
  For web clients, list only trusted HTTPS callback hostnames, separated
  by commas. Each must match exactly.
- Review the [abuse limits](data.md#pilot-limits) for codes, invitations,
  agent requests and storage. Rate-limit public traffic at your reverse proxy.
- Review [deletion and retention](data.md#deletion-and-retention) with users.
  Set a backup expiry schedule. Routine cleanup leaves threads and the
  originals of redacted posts intact.
- Set spend limits and billing alerts with your hosting and email providers.
  Monitor usage before raising quotas.

## Running on Cloudflare

You can deploy the same Worker to your own Cloudflare account with Alchemy.
First adapt the zone, domains, redirects and mail sender in
[`alchemy.run.ts`](../alchemy.run.ts) and [`src/hosting.ts`](../src/hosting.ts).
Review the public pages and policy links for your installation. The
`production` stack defaults to open signup and provisions a managed
Turnstile widget. Set `SIDEBAR_SIGNUP=invite` explicitly for private use.

Configure your Cloudflare profile and store `SIDEBAR_OWNER`, `SIDEBAR_HANDLE`,
`SIDEBAR_SECRET`, `SIDEBAR_SIGNUP` and `ALCHEMY_STATE_PASSPHRASE` in
`~/.local/share/sidebar/production/config.env` (mode 0600). Use separate
random values of at least 32 characters for the secret and passphrase.
Back up the encrypted Alchemy state in the adjacent `alchemy` directory
separately from the passphrase and workspace data.

From a clean, committed checkout of your configured fork, run `pnpm verify`
before deploying. The `pnpm deploy:production` script reruns authentication
tests, then applies the stack. Check the sender is ready, anonymous requests
to `/mcp` and `/pilot/workspace` return 401 and the demo endpoints return 404.

## Operator controls

These examples use Cloudflare D1 and the private config for your installation.
Run them from a checkout with dependencies installed. Substitute your own
config path, database ID and origin.

### Block or unblock an account

A block applies to one email address across the installation. The person
still sees **Check your email**, but Sidebar sends no code and rejects any
outstanding code. Browser sessions and agent grants lose access on the next
request. The person cannot accept invitations or create workspaces.

Use `cf d1 list` to find the UUID of the target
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

origin=https://sidebar.example.org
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
secret. Keep the operator’s clock within five minutes of server time. Each
signature works once. Both actions record the IDs, reason, time and actor
`operator`. Never log request bodies or authorization headers.

## Offline export and recovery

These commands assume a source build. With a [signed image](#signed-server-image),
set `SIDEBAR_IMAGE` to the verified reference, pass
`-f compose.yaml -f compose.image.yaml` after every `docker compose`
and replace `build sidebar` with `pull sidebar`.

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
Never run a server inside a snapshot. Reuse the original signing secret and origin
after restore. Do not run the old and restored copies at once.
The earlier Compose tar procedure is for trusted, offline volume archives.
Self-hosting controls the inbox and identity store. Mail and any inference
provider you choose still receive the data required for their tasks.
