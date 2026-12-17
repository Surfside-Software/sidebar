# Release Sidebar

Downloaded a binary? [Verify it](#verify-a-download) before you run it, and
check the [desktop platform notes](#desktop-platforms) if your system
blocks it. The v0.1.0 binaries and signed checksums are available on GitHub.
The rest of this page is for maintainers who build and publish releases.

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

## Release artifacts

The [v0.1.0 GitHub release](https://github.com/Surfside-Software/sidebar/releases/tag/v0.1.0)
has binaries for five platforms with a signed checksum manifest. The npm packages and the GHCR
server image are not published yet. Once published, the npm launcher
`@surfside-software/sidebar` will select one of five optional packages.

| GitHub binary           | Planned npm package                       |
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

The release’s `packages.sha256` lists the npm tarballs from the same build.
The packages are not on npm yet. To check the tarballs, verify
`packages.sha256` with `packages.sha256.sigstore.json` and the same client
identity, then run `sha256sum --check packages.sha256` in the folder with
all six tarballs. Confirm the expected release version before installing.
Once published, the npm launcher will check the platform binary against
the digest in its own manifest.
The standalone updater expects a trusted SHA-256 supplied by the operator.

## Verify the server image

The GHCR image is not published yet. Until it is, build the image from
source as the [deployment guide](deployment.md#docker-compose) describes.
These steps apply once the image is available.

Find the multi-platform digest for `ghcr.io/surfside-software/sidebar:0.1.0`
with `docker buildx imagetools inspect ghcr.io/surfside-software/sidebar:0.1.0`.
Use the top-level `Digest` value, including `sha256:`. Verify it with Cosign 3
before using the image in [Compose or `sidebar serve`](deployment.md).

```sh
DIGEST=sha256:replace-with-the-index-digest
workflow=https://github.com/Surfside-Software/sidebar/.github/workflows
cosign verify --certificate-identity "$workflow/image.yml@refs/heads/main" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  "ghcr.io/surfside-software/sidebar@$DIGEST" &&
  export SIDEBAR_IMAGE="ghcr.io/surfside-software/sidebar@$DIGEST"
```

GHCR receives the image before signing. If verification fails, stop
distribution and investigate that digest. Do not overwrite the tag.

## Desktop platforms

The Windows binary has no Authenticode signature. Apple has not notarized
the macOS binaries. Sigstore verifies release origin separately. A downloaded
Windows CLI can trigger [SmartScreen](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation).
Smart App Control and organization policy can also restrict unsigned
executables installed by package managers. macOS Gatekeeper may require a
notarized build. Follow organizational policy when a device blocks a binary.
