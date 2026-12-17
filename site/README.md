# sidebar.run

The public introduction and guides for Sidebar. This is a Project Kit web
starter with SvelteKit and Alchemy. It prerenders the site with no database,
client-side JavaScript, analytics or connection to a Sidebar installation.

## Develop

Run these commands from this directory. It has its own pnpm workspace, lockfile
and tool versions. The root application has a separate build.

```sh
mise install
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm effect:setup
mise exec -- pnpm exec playwright install chromium
mise exec -- pnpm exec vp dev --host 127.0.0.1 --port 5180
```

Read [PRODUCT.md](PRODUCT.md), [DESIGN.md](DESIGN.md) and the
[landing page direction](.impeccable/surfaces/src-routes-page-svelte.md).
The example in [Exchange.svelte](src/lib/Exchange.svelte) illustrates
[the first conversation](../docs/PRD.md#the-first-conversation). The mark
comes from [the application](../public/mark.svg). The [illustration](static/side-conversation.webp)
was generated for Sidebar with OpenAI ImageGen. It shows two colleagues
checking different drawings, connected by an orange paper plane.

Run `pnpm build` then `pnpm share-card` to render the masthead, headline and
illustration in Chromium at 1200 × 630. The [README](../README.md) and link
previews use the same PNG. Commit it and build again to include it in the site.

The [inspector screenshot](../docs/images/review-log.png) uses the root app’s
local demo at 900 CSS pixels wide and 2× scale. Search for `revision C`,
select the review question, expand **Review log · Row 18** and capture the
full page. Use only the synthetic workspace.

## Documentation

[docs.server.ts](src/lib/docs.server.ts) reads trusted Markdown from
[the repository](../docs) during the build. Add each new guide there with
a summary. Keep PRD and pilot history on GitHub. Articles use GitHub-style
heading IDs, local guide links and release-tagged source links. The site serves
HTML at `/docs/<page>` and Markdown with resolved links at `/docs/<page>.md`.
The index is at `/docs`. The same list supplies the sitemap, `/llms.txt` and
`/llms-full.txt`.

When releasing, update [site.ts](src/lib/site.ts) and verify the GitHub
assets. GitHub and the site use the same install instructions. Update the
[guides](../docs) and release availability together after checking that people
can download the binaries, packages and image without signing in.

## Verify

`mise exec -- pnpm verify` runs formatting, lint, type checks, unit tests, the
production build and Playwright against that Worker in Miniflare. The Site job
does the same on GitHub-hosted Ubuntu. Both run without Cloudflare credentials.
[Deployment](docs/deployment.md) is manual.
