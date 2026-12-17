# Website deployment

The site has its own Alchemy stack, `sidebar-site`. It serves prerendered
assets with no storage bindings. CI only verifies the build. Run all site
commands from `site/`.

| Stage       | Domain                                       |
| ----------- | -------------------------------------------- |
| development | Local development, no custom domain          |
| staging     | site-staging.sidebar.run                     |
| production  | sidebar.run; www.sidebar.run redirects to it |

## Hostnames

The site owns `sidebar.run` and `www.sidebar.run`. The application's
production stage only uses `app.sidebar.run`. The zone also has Email Routing
MX records for the project mailboxes. Leave them in place. They coexist with
the Worker's custom domains.

Alchemy attaches `www.sidebar.run` as an alias. A zone redirect rule, created
outside Alchemy because the deploy profile can't manage zone rulesets, sends
it to the apex with a 301 and keeps the path and query string. Recreate it if
it's ever lost:

```sh
cf rulesets entrypoint replace http_request_dynamic_redirect -z sidebar.run --body '{"rules":[{"expression":"(http.host eq \"www.sidebar.run\")","action":"redirect","action_parameters":{"from_value":{"status_code":301,"target_url":{"expression":"concat(\"https://sidebar.run\", http.request.uri.path)"},"preserve_query_string":true}},"description":"www.sidebar.run to sidebar.run"}]}'
```

This replaces the zone's whole dynamic-redirect entrypoint. Add any other
redirect rules to the same body.

Always Use HTTPS is on for the zone, also set outside Alchemy with the `cf`
login.

Never remove `domain` from the production stage. On every deploy Alchemy
detaches any custom domain on the Worker that the stage doesn't declare.
Removing it took sidebar.run offline for about seven minutes on 2026-12-17.

Use a Cloudflare profile or set `CLOUDFLARE_ACCOUNT_ID` and
`CLOUDFLARE_API_TOKEN` in the operator’s shell. The account needs permission
to deploy Workers and attach custom domains.
Keep credentials out of public Vite variables.

Alchemy stores local state in the deploying checkout’s ignored `.alchemy/`
directory. Use one persistent checkout for both stages, back up the state
privately and restore it before moving deployment to a different machine.

## Browser scripts

The site’s [response headers](../_headers) allow local styles, images and fonts.
Keep styles in stylesheets and scripts out of the generated pages. Browsers
remember HTTPS for one day on the site hostname only. Check the
[security contact](../static/.well-known/security.txt) on each release and
renew it before the listed expiry date.

A Cloudflare configuration rule disables Real User Monitoring
(`disable_rum`) on `sidebar.run`, `www.sidebar.run` and
`site-staging.sidebar.run`. Without this rule, the edge can inject a
Web Analytics script into the prerendered HTML. Check the served HTML
on each stage for unexpected scripts. Keep the rule scoped to the site.

## Manual promotion

After authorization, use a clean checkout and run `pnpm verify`, followed
by `pnpm deploy:staging`. Record the full commit SHA. Check the staging
home page, the raw and rendered guides, robots, share card, sitemap and agent
indexes. Canonical URLs point to production in both stages.

After production approval, set `STAGED_COMMIT` to the full SHA tested on
staging and run `pnpm deploy:production` from that same commit. The script
checks the working tree and compares the SHA. The operator verifies the staging
result. Confirm that the www redirect preserves paths and query strings.
To roll back, verify and promote the previous known good commit through the
same stages with the same state.
