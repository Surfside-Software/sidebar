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
before release. The launcher `@surfside-software/sidebar` pins five optional
packages named `@surfside-software/sidebar-<os>-<cpu>` to its exact version.
Separate packages let the package manager select one binary without an
install script or a second download from GitHub. If approved for a public
release, publish the five platform packages first and the launcher last,
using `--access public` for each. Verify the release digests over a trusted
channel.

## Optional end-to-end checks

Run `pnpm verify` first. The default tests build the UI, Worker and client
and use disposable loopback installations. They cover the built-in ACP
peer, signed callbacks, cancellation, recovery and competing agents using
a deterministic model. These additional checks require local dependencies.
They are opt-in to avoid touching a personal model endpoint or Docker engine.

Use a local Linux Docker engine for the adapter and Compose tests.
Build the two images from the repository root. Allow several GB
for public adapter packages. At run time the harness containers have
no network, existing sessions or mounted working tree.

```sh
docker build -t sidebar:trial .
docker build -t sidebar-runner:trial cli/runner
bash scripts/test-image.sh sidebar:trial
export SIDEBAR_TEST_RUNNER="$(docker image inspect --format '{{.ID}}' sidebar-runner:trial)"
export SIDEBAR_TEST_IMAGE=sidebar:trial
pnpm exec playwright test tests/e2e/adapters.spec.ts tests/e2e/compose.spec.ts
```

The Compose check upgrades the test image to itself unless given a prior
release. To rehearse the original private pilot, build that tracked source
and provide its Compose file. The test creates a separate project for the
clean restore and removes only these disposable projects and their volumes.

```sh
mkdir -p .local
git archive 6063b6737 -- Dockerfile .dockerignore package.json pnpm-lock.yaml \
  pnpm-workspace.yaml vite.config.ts tsconfig.json index.html public tools/lint.ts \
  scripts/build-web.ts scripts/runtime.ts scripts/standalone.ts scripts/gateway.ts \
  src migrations | docker build -t sidebar:pilot -
git show 6063b6737:compose.yaml > .local/pilot-compose.yaml
SIDEBAR_PILOT_IMAGE=sidebar:pilot \
SIDEBAR_PILOT_COMPOSE="$PWD/.local/pilot-compose.yaml" \
SIDEBAR_TEST_IMAGE=sidebar:trial \
pnpm exec playwright test tests/e2e/compose.spec.ts
```

For a real model, start your own trusted, credential-free, loopback-only
test server with the alias `sidebar-local` and the matching
[model interface](wake.md#choose-a-responder). Each run submits one
synthetic question and one synthetic excerpt. It can consume model budget.
Use an isolated, no-charge server. The test checks the answer and exact
excerpt, private visibility, replay suppression and human approval. It
reports failures without logging model output.

```sh
SIDEBAR_TEST_MODEL_PORT=11434 pnpm exec playwright test tests/e2e/model.spec.ts
SIDEBAR_TEST_ADAPTER=t3 SIDEBAR_TEST_MODEL_PORT=11434 \
pnpm exec playwright test tests/e2e/model.spec.ts
```

Other adapter values are `codex-acp`, `claude-agent-acp` and `opencode`.
Keep `SIDEBAR_TEST_RUNNER` set for these and for T3. Leave it unset for
the built-in peer if you run it alone. To measure 30 new processes against a paired server
without contention from other tests, use

```sh
SIDEBAR_BENCH_HOOK=1 pnpm exec playwright test tests/e2e/compiled.spec.ts -g 'paired compiled hook'
```

With all the test variables set, `pnpm verify` also exercises these
checks. The optional model test uses one adapter per invocation. Stop
the test model when finished. Production and staging are never targets.
