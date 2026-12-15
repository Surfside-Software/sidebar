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

## Terminal folder

The [combined CLI and OpenTUI starter](https://github.com/sc-frederick/project-kit/tree/fbf57ec0f07b1e2630a472d7073e57428656a932)
was generated as a folder with references skipped. It shares this workspace's
lockfile, TypeScript, Vite+, Effect diagnostics, pinned subtree and customized
lint plugins. The folder doctor assumes its own copies and reports those
missing. Keep the root pins when comparing future generator changes. The
CLI adds the kit's stricter type-aware contribution rules. OpenTUI's
`bun-ffi-structs` declares a TypeScript 5 peer. We use the repository compiler
and skip third-party declaration checking as in the web project.

Run `pnpm build:client` for the compiled executable, `pnpm --dir cli verify`
for the native tests, `pnpm --dir cli measure` for 30 cold processes with an
empty home and `pnpm --dir cli bench --check` for Strobe discovery. Hook
timings exclude network latency. See the [client guide](client.md).

The reference subtree and vendored lint plugins dominate the first diff.
For application review, use

```sh
git diff origin/main...HEAD -- . ':!repos/effect' ':!tools/oxlint' ':!pnpm-lock.yaml'
```

## Native packages

Build the client, then run `pnpm test:package` on Linux or macOS with
npm, pnpm and Bun available. This stages the current native package and
launcher under release/, packs both and serves them on an ephemeral
loopback registry for npx, bunx and pnpm dlx. It also changes one isolated
copy to verify rejection. No publishing credentials are required.

The Native client workflow runs native tests on glibc Linux and macOS
(x64 and arm64) and Windows x64. Manual runs collect the binaries, build
an exact set of platform packages, and generate SHA256SUMS and npm
tarballs. Choosing the draft option on main additionally requests the
release environment and creates a GitHub draft. Do not approve, publish
packages, expose a draft or release anything without authorization.
Recheck namespace ownership, licensing, platform signing and the version
before release. If approved, publish all five platform packages before
the launcher. Verify the release digests over a trusted channel.
