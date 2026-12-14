# Development

The [web starter](https://github.com/sc-frederick/project-kit/tree/563129e82b4d48644b75286d00f78ce571dae480)
supplies the build conventions, diagnostics, linting, deployment guard and CI.
The original generator baseline in .project-kit supports future three-way updates.
Review any update patch for SvelteKit-specific changes before applying it.

Sidebar uses Effect UI and Alchemy's Cloudflare EffectUI target. The upstream
web doctor assumes SvelteKit and reports missing `@sveltejs/kit` and
`svelte-check` on this profile. Use `pnpm verify` to check the actual stack.
Alchemy’s Distilled dependencies declare an Effect 4.1 peer range. Alchemy
itself requires Effect 4.2. Recheck with `pnpm peers check` on upgrades.

## Source references

Pin Effect and its platform packages together. The starter's references
command takes the revision from the generator's toolchain. Check that revision
against the app's exact version first. If they differ, use the matching
upstream release commit directly in a clean checkout.

```sh
git subtree pull --prefix=repos/effect https://github.com/Effect-TS/effect.git <release-sha> --squash
```

Record that SHA in .project-kit/manifest.json. The reference includes UI,
runtime, tests and agent documentation. Keep it out of application imports,
formatting, linting and file watchers.

The vendored Oxlint plugins have separate provenance in
tools/oxlint/anti-slop/provenance.json. Compare the upstream src directory and
license against the recorded revision, preserve local edits and reconcile the
explicit list of enabled generic and Effect rules in tools/lint.ts.

## Verification

Run `pnpm install --frozen-lockfile` and `pnpm effect:setup` after changing
the checkout or toolchain. `pnpm verify` builds the Worker and portable
clients, then starts a disposable server on port 4173. Install Chromium
with `pnpm exec playwright install chromium` first. `pnpm test:auth`
is the subset that gates staging. Neither command needs cloud credentials.

`pnpm build:client` produces four Node entry points, client guidance and
checksums under `release/sidebar`. Copy the whole directory. Use
`sha256sum -c SHA256SUMS` in the copy to verify the transfer. Generate
a new local profile with the destination computer's browser.

The reference subtree and vendored lint plugins dominate the first diff.
For application review, use

```sh
git diff origin/main...HEAD -- . ':!repos/effect' ':!tools/oxlint' ':!pnpm-lock.yaml'
```
