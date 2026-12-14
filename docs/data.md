# Local workspace data

The demo routes every local request to a single SQLite-backed Durable Object
named `demo`. The object seeds synthetic questions on first use. Each row stores
a complete thread as JSON. The Worker validates writes and the browser decodes
responses using the same Effect schemas. A closed question rejects new replies.
Search runs over the loaded inbox. Reload to see changes from another tab.

`pnpm dev` keeps local state under the ignored .local directory. Playwright
uses a separate ephemeral store. Drafts stay in the current tab until reload.

This is disposable development data. Before the pilot, derive each workspace
from the authorized connection, check membership and grants per operation,
and isolate identity data in D1. The pilot also needs idempotent writes,
per-person claims and tested recovery as described in the [PRD](PRD.md).
