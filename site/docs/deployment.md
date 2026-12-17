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

`sidebar.run` and `www.sidebar.run` are custom domains of the production
Worker, `sidebar-site-website-production-gsb5mbgmps3ptpz4`, attached on
2026-12-17. The production stage declares no domain, because Alchemy's deploy
profile can't attach domains or manage rulesets on this zone. Like tsdraft.com,
a production deploy replaces the Worker's code under the same name, so the
domains stay attached. To let Alchemy own them, give its token Workers custom
domains and zone rulesets on the zone, then add the domain back to the
production stage.

Two zone settings are also made outside Alchemy, with the `cf` CLI's login.
Always Use HTTPS is on. A dynamic redirect rule sends `www.sidebar.run` to the
apex with a 301 and keeps the path and query string. Redirect rules run before
Workers, so `www.sidebar.run` stays attached to the Worker. Recreate the rule
if it's ever lost:

```sh
cf rulesets entrypoint replace http_request_dynamic_redirect -z sidebar.run --body '{"rules":[{"expression":"(http.host eq \"www.sidebar.run\")","action":"redirect","action_parameters":{"from_value":{"status_code":301,"target_url":{"expression":"concat(\"https://sidebar.run\", http.request.uri.path)"},"preserve_query_string":true}},"description":"www.sidebar.run to sidebar.run"}]}'
```

This replaces the zone's whole dynamic-redirect entrypoint. Add any other
redirect rules to the same body.

Use a Cloudflare profile or set `CLOUDFLARE_ACCOUNT_ID` and
`CLOUDFLARE_API_TOKEN` in the operator’s shell. The account needs permission
to deploy Workers and attach custom domains.
Keep credentials out of public Vite variables.

Alchemy stores local state in the deploying checkout’s ignored `.alchemy/`
directory. Use one persistent checkout for both stages, back up the state
privately and restore it before moving deployment to a different machine.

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
