# Rebuilding and relinking native Sidebar binaries

Sidebar's own source code is licensed under the MIT license (see `LICENSE`).
The compiled `sidebar` executable statically links third-party components that
are governed by their own licenses, including LGPL-licensed libraries inside the
pinned Bun runtime and the pinned OpenTUI native library.

This document records the pinned upstream revisions, archive digests and build
inputs needed to rebuild Sidebar from source and relink it against modified
versions of those LGPL libraries. It is technical build guidance, not legal
advice or legal clearance.

## Pinned inputs for Sidebar 0.1.0

| Component                                            | Version / revision                                                                                                      | License                                        | Upstream source                                                                                                                                |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Sidebar                                              | `0.1.0` (exact release commit + `pnpm-lock.yaml`)                                                                       | MIT                                            | `https://github.com/Surfside-Software/sidebar`                                                                                                 |
| Bun                                                  | `1.4.4` (`bun-v1.4.4`)                                                                                                  | MIT (links LGPL libs below)                    | `https://github.com/oven-sh/bun/tree/bun-v1.4.4`                                                                                               |
| WebKit / JavaScriptCore (in Bun)                     | `d6375c72affe0f70222cdcb45012b10f0bf3a9d5` (`WEBKIT_VERSION` in `scripts/build/deps/webkit.ts`)                         | LGPL-2.0                                       | `https://github.com/oven-sh/WebKit`                                                                                                            |
| TinyCC (in Bun)                                      | `05f0fafaa3be31e31d7b4b5c17dc60f62c991171` (`TINYCC_COMMIT` + `patches/tinycc/tcc.h.patch` in `oven-sh/bun@bun-v1.4.4`) | LGPL-2.1                                       | `https://github.com/oven-sh/tinycc`                                                                                                            |
| OpenTUI                                              | `0.8.4` (`v0.8.4`)                                                                                                      | MIT (core) / LGPL-2.1-or-later (linked FFmpeg) | `https://github.com/anomalyco/opentui/tree/v0.8.4`                                                                                             |
| FFmpeg (in OpenTUI)                                  | `9.0.2` (unmodified, decode-only, GPL/nonfree disabled; build revision `6-zig-0.17.0`)                                  | LGPL-2.1-or-later                              | `https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz` (`sha256:8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e`)                  |
| zlib (linked with FFmpeg)                            | `1.3.2`                                                                                                                 | zlib                                           | `https://zlib.net/fossils/zlib-1.3.2.tar.gz` (`sha256:bb329a0a2cd0274d05519d61c667c062e06990d72e125ee2dfa8de64f0119d16`)                       |
| NASM (build tool for x86_64 FFmpeg SIMD, not linked) | `3.02`                                                                                                                  | BSD-2-Clause                                   | `https://www.nasm.us/pub/nasm/releasebuilds/3.02/nasm-3.02.tar.xz` (`sha256:87336eba53b4acfe917424ab5d500d2b0054d9f5148d35c2273ccf2cfb712f0d`) |

The full text of LGPL-2.0, LGPL-2.1 (`LICENSE-FFMPEG`), the Bun notice, and all
bundled production dependency licenses are shipped in `THIRD-PARTY-NOTICES.txt`.

## 1. Rebuild Sidebar from the exact release commit

Prerequisites: Node `26.14.0` (`.node-version`), pnpm `12.29.0`, and Bun `1.4.4`.

```sh
git clone https://github.com/Surfside-Software/sidebar.git
cd sidebar
git checkout <release-commit-sha>
pnpm install --frozen-lockfile
pnpm effect:setup
pnpm build:client
```

This produces `cli/dist/sidebar` (or `cli/dist/sidebar.exe` on Windows). To
package the native binary with notices and checksums, run `pnpm package:client`.

## 2. Relink Bun with modified JavaScriptCore / WebKit or TinyCC

Bun 1.4.4 statically links `oven-sh/WebKit` (JavaScriptCore, LGPL-2.0) and
`oven-sh/tinycc` (LGPL-2.1).

1. Clone `https://github.com/oven-sh/bun` and check out tag `bun-v1.4.4`.
2. For JavaScriptCore / WebKit changes:
   - Clone `https://github.com/oven-sh/WebKit` into `vendor/WebKit` (or point
     `BUN_WEBKIT_PATH` at an existing clone).
   - Run `bun sync-webkit-source` to check out commit
     `d6375c72affe0f70222cdcb45012b10f0bf3a9d5`.
   - Apply your modifications under `vendor/WebKit`.
3. For TinyCC changes:
   - Fetch `https://github.com/oven-sh/tinycc` at commit
     `05f0fafaa3be31e31d7b4b5c17dc60f62c991171` with Bun's
     `patches/tinycc/tcc.h.patch`, apply your modifications and point Bun's
     `scripts/build/deps/tinycc.ts` at your modified source.
4. Build a local `bun` executable with `bun run build:local` (per Bun's
   `LICENSE.md` and build docs).
5. In the Sidebar checkout at the exact release commit, compile the standalone
   CLI using your custom `bun` binary:

```sh
cd cli
/absolute/path/to/custom/bun scripts/build.ts
```

## 3. Relink OpenTUI with a modified FFmpeg

OpenTUI `0.8.4` statically links an unmodified decode-only FFmpeg `9.0.2` build
(MOV/MP4 demuxer, H.264/AAC decoders, file protocol, `libswscale`,
`libswresample`; GPL and nonfree disabled) integrated via `src/video-shim.c`.

1. Clone `https://github.com/anomalyco/opentui` and check out tag `v0.8.4`.
2. Prepare the FFmpeg source and verify its SHA-256 (`8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e`),
   or let `packages/native/scripts/build-ffmpeg.ts` download and verify it under
   `packages/native/.cache/ffmpeg/sources/ffmpeg-9.0.2`.
3. Apply your modifications to the FFmpeg source and rebuild the static FFmpeg
   objects with Zig `0.17.0` using `packages/native/scripts/build-ffmpeg.ts`:
   - On Linux or macOS, run `bun scripts/build-ffmpeg.ts` inside `packages/native`.
   - For Windows (`x86_64-windows`), cross-build the prefix on a POSIX host with
     `bun scripts/build-ffmpeg.ts --target=x86_64-windows` and copy
     `.cache/ffmpeg/prefix/x86_64-windows` to the Windows build tree.
4. Rebuild the OpenTUI native library (`libopentui.so`, `libopentui.dylib`, or
   `opentui.dll`) in `packages/native`.
5. Replace the native library in `@opentui/core-<platform>` inside the Sidebar
   checkout (or override the dependency with your rebuilt package) and rebuild
   Sidebar with `pnpm build:client`.

## Operator reminders before public distribution

- Confirm the release tag and commit are publicly accessible (or provide an
  equivalent corresponding-source archive/offer) before distributing binaries.
- Archive copies of the exact upstream source tarballs/commits above if
  long-term upstream hosting cannot be guaranteed for the required period.
- Re-audit `THIRD-PARTY-NOTICES.txt` and this guide whenever updating Bun,
  OpenTUI, or any bundled dependency.
