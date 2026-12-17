# Sidebar

Read docs/PRD.md for the original pilot scope. Keep the synthetic mailbox
and demo endpoints on loopback. Staging is the maintainer's private,
invite-only installation. Deploying there requires explicit authorization
and passing auth tests. Surfside does not operate a production installation.

Use pnpm and Vite+. Run `mise install` and use `mise exec --` when the shell's
Node differs from .node-version. Run `pnpm effect:setup` after a fresh install
and `pnpm verify` before handing back implementation changes.

## Effect

Read repos/effect/LLMS.md and the relevant guides under
repos/effect/ai-docs/src/90_ui before editing Effect code. The squashed
subtree is a read-only reference. Import from installed packages. Use
effect/ui, effect/ui/html and effect/ui/kit. Keep external input behind
Effect Schema, failures typed, and side effects outside view and update.

The UI APIs are experimental even in patch releases. Keep exact pins and
upgrade Effect, the matching source subtree and Alchemy together. See
docs/development.md for the project-kit differences and provenance checks.

Use the coding-standards skill. Preserve both vendored anti-slop plugins and
their license, tests and local customizations in tools/oxlint/anti-slop.
When updating, review the enabled rules in tools/lint.ts.

## Runtime

Alchemy owns Worker bindings. Read docs/data.md before changing persistence
and docs/deployment.md before changing deployment. Keep messages, prompts,
private links and credentials out of diagnostics. Never deploy as a side
effect of scaffolding or verification.
