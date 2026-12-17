# Releases and signatures

[Install the native client](client.md#download-the-client) with npm or
[verify a standalone download](#verify-a-download). Check the
[desktop platform notes](#desktop-platforms) if your system blocks it.
Server operators can [verify the signed container image](#verify-the-server-image).

## Before distribution

Pull requests run tests only. A manual build defaults to **assemble** and
keeps its artifacts in GitHub Actions for seven days. Do not sign, stage
or publish without explicit authorization. Public Sigstore logs record the
workflow identity, repository, commit and digest even for a private draft.
The first npm staging of a new name creates a **public** placeholder.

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

## Release artifacts

The [v0.1.0 GitHub release](https://github.com/Surfside-Software/sidebar/releases/tag/v0.1.0)
has binaries for five platforms with a signed checksum manifest. The
[signed server image](#verify-the-server-image) supports Linux x64 and ARM64.
The [npm launcher](https://www.npmjs.com/package/@surfside-software/sidebar)
selects one of five optional packages. Each contains the same binary
as the corresponding GitHub download.

| GitHub binary           | npm package                               |
| ----------------------- | ----------------------------------------- |
| `sidebar-linux-x64`     | `@surfside-software/sidebar-linux-x64`    |
| `sidebar-linux-arm64`   | `@surfside-software/sidebar-linux-arm64`  |
| `sidebar-darwin-x64`    | `@surfside-software/sidebar-darwin-x64`   |
| `sidebar-darwin-arm64`  | `@surfside-software/sidebar-darwin-arm64` |
| `sidebar-win32-x64.exe` | `@surfside-software/sidebar-win32-x64`    |

## Native client

Check **Verify** on main, then run **Native client** manually in `assemble`
mode to test all five platforms. Pull requests test Linux x64 only. Review
the binaries and notices before signing. The three draft modes use the
release environment. A maintainer must separately authorize and publish
the GitHub release and approve the npm packages.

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

On macOS, use `shasum -a 256 sidebar-darwin-arm64` for Apple silicon or
`shasum -a 256 sidebar-darwin-x64` for Intel. On Windows, use
`certutil -hashfile sidebar-win32-x64.exe SHA256`. Compare the result to
the matching entry in the verified manifest before running the binary.

The release’s `packages.sha256` lists the six npm tarballs from the same
build. To check a package yourself, download that manifest and
`packages.sha256.sigstore.json` into an empty folder. On Linux, verify
the manifest and compare the launcher archive against it.

```sh
set -eu
issuer=https://token.actions.githubusercontent.com
workflow=https://github.com/Surfside-Software/sidebar/.github/workflows
cosign verify-blob --bundle packages.sha256.sigstore.json \
  --certificate-identity "$workflow/client.yml@refs/heads/main" \
  --certificate-oidc-issuer "$issuer" packages.sha256
npm pack --ignore-scripts @surfside-software/sidebar@0.1.0
grep -F '  ./surfside-software-sidebar-0.1.0.tgz' packages.sha256 | sha256sum --check -
```

For a full release check, run `sha256sum --check packages.sha256` in
the folder with all six tarballs. The npm launcher checks the platform
binary against the digest in its own manifest.
The standalone updater expects a trusted SHA-256 supplied by the operator.

## Verify the server image

The [v0.1.0 server image](https://github.com/orgs/Surfside-Software/packages/container/sidebar/1790620842?tag=0.1.0)
uses one signed index for Linux x64 and ARM64. The
[release workflow](https://github.com/Surfside-Software/sidebar/actions/runs/50125356205)
built the image from [`32c7bdc`](https://github.com/Surfside-Software/sidebar/commit/32c7bdc81e22bf49657adb92fee8c274750cd7c1).
The server code matches the [v0.1.0 tag](https://github.com/Surfside-Software/sidebar/tree/v0.1.0).
Use Cosign 3 to check the index against
the expected GitHub Actions identity.

```sh
unset SIDEBAR_IMAGE
image=ghcr.io/surfside-software/sidebar@sha256:9706c54d3f168e144db0ff60984046165a73bb069069650cd50554c735e74bc9
workflow=https://github.com/Surfside-Software/sidebar/.github/workflows
cosign verify --certificate-identity "$workflow/image.yml@refs/heads/main" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com "$image" &&
  export SIDEBAR_IMAGE="$image"
```

If verification fails, stop. A successful check sets `SIDEBAR_IMAGE` for
[Docker Compose](deployment.md#signed-server-image) or
[`sidebar serve`](deployment.md#foreground-server) in this shell.

For a new release, inspect the version tag with
`docker buildx imagetools inspect ghcr.io/surfside-software/sidebar:0.1.0`,
substituting the new version. Verify the top-level index digest before
updating the example. GHCR receives the image before signing. If signing
fails, investigate that digest and keep the tag intact.

## Desktop platforms

The Windows binary has no Authenticode signature. Apple has not notarized
the macOS binaries. Sigstore verifies release origin separately. A downloaded
Windows CLI can trigger [SmartScreen](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation).
Smart App Control and organization policy can also restrict unsigned
executables installed by package managers. macOS Gatekeeper may require a
notarized build. Follow organizational policy when a device blocks a binary.
