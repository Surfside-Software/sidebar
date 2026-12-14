# Web deployment

Alchemy is the source of truth for the Worker and its Durable Object binding.
Use the development, staging, and production stages. Resource identities include
the stack and stage; never point a lower environment at the production database.

The stack uses Cloudflare.state(), a shared state store that works across machines
and GitHub runners. Bootstrap the store once using the pinned Alchemy CLI:

```sh
pnpm exec alchemy cloudflare bootstrap
```

Use a Cloudflare profile or the CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN
environment variables. Give the deploy credential only the permissions required
by the resources and shared state. Keep credentials in GitHub environment secrets
or a local shell/profile. Never expose them as Vite public variables.

## CI and promotion

Pull requests run checks and smoke tests. Pushes to main run those same checks.
After configuring credentials, set the repository variable DEPLOY_ENABLED=true.
Successful main builds then deploy to staging. There are no automatic PR previews.

Production is a manual promotion of a full commit SHA. The workflow verifies that
the exact SHA belongs to main and completed a successful staging deployment.
GitHub's production environment may additionally restrict who can run it.

Sidebar requires accounts. The deploy script still stops before staging.
The local pilot tests use a development-only synthetic mail binding. Keep
the deployment gate in place until real delivery, membership management,
identity migrations, managed secrets and hosted authorization tests are in
place. Production must never expose the development inbox or test mailbox.

Workers logs are enabled. Use structured Effect logs and spans, wrap secrets in
Redacted values, and keep request bodies, credentials, and personal data out of logs.

## Local verification

The smoke test serves the built Worker and client assets through Miniflare
with a SQLite-backed Durable Object. It requires no Cloudflare credentials.
Provisioning and production bindings still require separate staging checks.
