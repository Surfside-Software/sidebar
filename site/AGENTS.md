# sidebar-site

Use pnpm and Vite+. Run pnpm verify before handing back implementation changes.
Project decisions and source provenance live in .project-kit/manifest.json.
Runtimes are pinned in mise.toml. If `node --version` differs from .node-version,
run commands through `mise exec --`.

## Effect and coding standards

The parent has an Effect reference for the app. The site uses the starter’s pinned version. Source, tests,
and ai-docs are read-only references. Import from installed packages, never repos/.
Use the installed version for site API signatures.

Parse external input with Effect Schema. Keep known failures typed, use
application services and Layers, and make runtime ownership and cleanup
explicit. Generic and Effect anti-slop rules are
vendored in tools/oxlint/anti-slop; preserve local customizations when updating.

## Contribution evidence

Keep each change focused on one behavior. Reproduce a bug before fixing it and
keep the regression test. For a new check, test a broken input and a valid one.
Exercise real boundaries or inject an adapter. Explain any narrowly scoped lint
exception at the affected line. Report commands run, results and untested cases.

## Svelte and design

Use SvelteKit 3 configuration in vite.config.ts, Svelte 5 runes, and #lib imports.
Use the Svelte coding skills and run their autofixer when editing components.

Read PRODUCT.md, DESIGN.md and .impeccable/surfaces/src-routes-page-svelte.md.
The exchange is the only animation. Respect reduced motion. Keep colors in
src/app.css and test design constraints in tests/ui-rules.test.ts. Check
the built Worker on a phone and desktop. Keep screenshots local.

## Runtime

These pages prerender with no browser JavaScript. Read Markdown from the
parent docs folder at build time. Keep the site independent of the parent
workspace, database, secrets and deployment. Read docs/deployment.md before
release changes. Scaffolding and verification never deploy or publish.
