# Release Sidebar

Pull requests run tests only. A manual build defaults to **assemble** and
keeps its artifacts in GitHub Actions for seven days. Do not sign, stage
or publish without explicit authorization. Public Sigstore logs record the
workflow identity, repository, commit and digest even for a private draft.
The first npm staging of a new name creates a **public** placeholder.

## Before distribution

- Use a reviewed commit on main. Protect the GitHub `release` environment
  with required reviewers and restrict it to main. Check the version in
  both package manifests and all native CI results. Never reuse a version.
- Sidebar's own code uses the [MIT license](../LICENSE). Keep the license
  and notices with copies. The root license does not relicense third-party
  components, the Effect reference or the vendored lint plugins.
- Review the exact binaries, the generated `THIRD-PARTY-NOTICES.txt` and the
  [rebuilding and relinking guide](../cli/licenses/RELINKING.md). Packaging
  collects all bundled production dependency license files (including the
  OpenTUI native notices, FFmpeg build information and root OAuth dependencies
  bundled into the CLI), plus `RELINKING.md`. The Bun notice is from
  [Bun 1.4.4](https://github.com/oven-sh/bun/blob/bun-v1.4.4/LICENSE.md).
  Update these notices and pinned source revisions whenever updating Bun,
  OpenTUI or bundled dependencies.
- Before distributing binaries, review the corresponding sources, build inputs
  and relinking instructions required by the statically linked LGPL components
  (Bun's JavaScriptCore/WebKit and TinyCC, and OpenTUI's FFmpeg). See
  [RELINKING.md](../cli/licenses/RELINKING.md) for the exact pinned commits,
  archive SHA-256 digests and relinking steps. Rehearse rebuilding from the
  exact release commit with the pinned Bun, OpenTUI and lockfile, and ensure
  corresponding sources remain available for the required period. Notices and
  technical guides alone do not constitute legal clearance. Never attach
  private source to a public release without permission.

## Friends beta

The [remote MCP path](beta.md) needs no release. Before inviting friends,
confirm the hosted pilot's `/.well-known/oauth-protected-resource/mcp`
answers, invite each person by email and handle, and have one person
complete the [first private exchange](beta.md#first-private-exchange).

Distributing the native client to friends also needs these steps. Each one
needs explicit authorization.

1. Merge to main with green **Verify** and **Native client** checks on all
   five platforms.
2. Complete the licensing review under [Before distribution](#before-distribution).
3. Run **Native client** in `assemble` mode, then `signed-draft`. Review the
   draft's binaries, notices and manifests.
4. Publish the GitHub release, or give friends the binaries and the
   `SHA256SUMS` digests through a trusted channel.
5. Optionally stage and approve the npm packages as described below. Until
   then, the `npx` commands in the [client guide](client.md) will fail.

## Native client

Run **Native client** on main. The three draft modes use the release
environment. None publishes a GitHub release or approves an npm package.

| Mode                         | Result                                                                        |
| ---------------------------- | ----------------------------------------------------------------------------- |
| `assemble`                   | Native binaries, npm tarballs, license files and SHA-256 manifests            |
| `private-draft`              | An unsigned GitHub draft with no Sigstore entry                               |
| `signed-draft`               | A draft with keyless Cosign bundles for both manifests and public log entries |
| `signed-draft-and-stage-npm` | A signed draft, then a separate npm staging job using GitHub OIDC             |

For [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/),
configure each package for `Surfside-Software/sidebar`, workflow `client.yml`,
environment `release`, with staging permission only. Use GitHub-hosted
runners and npm 11.15 or later. No long-lived token is needed. npm
provenance requires a public source repository and a public package.

If the names are new and do not yet have a trusted publisher, start with
`signed-draft`. After approval to expose the names, a maintainer can
[stage the verified tarballs](https://docs.npmjs.com/staged-publishing/)
from the release artifact with `npm stage publish ./<file>.tgz --access public`.
Configure trusted publishing once the packages exist. Review the actual
staged tarballs against the signed `packages.sha256` before approving
with 2FA. Approve the five native packages first and check availability
before approving the launcher. If staging stops partway, inspect the
queue and stage only the missing tarballs from the same verified build.

## Verify a download

Use Cosign 3 and the expected workflow identity. Download the digest
manifest and its matching Sigstore bundle alongside the binary. For
example, on Linux x64, run these commands in a clean download directory.

```sh
set -eu
issuer=https://token.actions.githubusercontent.com
workflow=https://github.com/Surfside-Software/sidebar/.github/workflows
cosign verify-blob --bundle SHA256SUMS.sigstore.json \
  --certificate-identity "$workflow/client.yml@refs/heads/main" \
  --certificate-oidc-issuer "$issuer" SHA256SUMS
grep '  sidebar-linux-x64$' SHA256SUMS | sha256sum --check -
```

For the npm tarballs, verify `packages.sha256` with
`packages.sha256.sigstore.json` and the same client identity, then run
`sha256sum --check packages.sha256` in the folder with all six tarballs.
Confirm the expected release version before installing. The npm launcher
checks the platform binary against the digest in its own manifest.
The standalone updater expects a trusted SHA-256 supplied by the operator.

For the [standalone image](deployment.md), verify the multi-platform
digest after a signed release. Replace the placeholder with the expected
digest and pin the same digest in Compose.

```sh
cosign verify --certificate-identity "$workflow/image.yml@refs/heads/main" \
  --certificate-oidc-issuer "$issuer" \
  "ghcr.io/surfside-software/sidebar@sha256:${DIGEST:?set DIGEST to the expected hex digest}"
```

GHCR receives the image before signing. If verification fails, stop
distribution and investigate that digest. Do not overwrite the tag.

## Desktop platforms

The pilot has no Windows Authenticode signature or Apple Developer ID
notarization. Sigstore verifies release origin separately. A downloaded
Windows CLI can trigger [SmartScreen](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation).
Smart App Control and organization policy can also restrict unsigned
executables installed by package managers. macOS Gatekeeper may require a
notarized build. Follow organizational policy when a device blocks a binary.
