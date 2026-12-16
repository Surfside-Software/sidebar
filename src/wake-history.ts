import { Option, Schema } from "effect";
import { Address, Id, type Thread } from "./inbox.ts";
import type { ThreadStore } from "./thread-store.ts";
import { WakeActivityView, WakeRunView } from "./view.ts";

const decodeRecentRun = Schema.decodeUnknownSync(
  Schema.Struct({
    id: Id,
    client: Address,
    state: WakeRunView.fields.state,
    started: Schema.NullOr(Schema.Int),
    until: Schema.Int,
    cents: Schema.Int,
  }),
);

const parseActivity = Schema.decodeUnknownOption(WakeActivityView);

export function liveClients(sql: SqlStorage, owner: string, now: number) {
  const active = new Set<string>();

  for (const row of sql
    .exec("SELECT client FROM live_sessions WHERE owner=? AND until>?", owner, now)
    .toArray()) {
    if (Schema.is(Address)(row.client)) active.add(row.client);
  }

  return active;
}

function recentRuns(sql: SqlStorage, owner: string, limit = 20): ReadonlyArray<WakeRunView> {
  const runs: WakeRunView[] = [];

  for (const row of sql
    .exec(
      "SELECT id,client,state,started,until,cents FROM wake_runs WHERE owner=? ORDER BY COALESCE(started,until) DESC LIMIT ?",
      owner,
      limit,
    )
    .toArray()) {
    const parsed = decodeRecentRun(row);

    runs.push(
      WakeRunView.make({
        threadId: parsed.id,
        client: parsed.client,
        state: parsed.state,
        started: parsed.started,
        until: parsed.until,
        cents: parsed.cents,
      }),
    );
  }

  return runs;
}

function recentActivity(sql: SqlStorage, owner: string): ReadonlyArray<WakeActivityView> {
  const entries: WakeActivityView[] = [];

  for (const row of sql
    .exec(
      "SELECT actor,action,target,time FROM audit WHERE actor LIKE ? ORDER BY time DESC, rowid DESC LIMIT 60",
      owner + "/%",
    )
    .toArray()) {
    const parsed = parseActivity(row);

    if (Option.isSome(parsed)) entries.push(parsed.value);
  }

  return entries;
}

/** Public history for the read-only viewer, including visible off-page threads. */
export function wakeHistory(
  sql: SqlStorage,
  store: ThreadStore,
  owner: string,
  client: string,
  threads: readonly Thread[],
) {
  // Wake history can reference older conversations. Authorize just those IDs
  // against current threads, keeping the original limits before/after filtering.
  const runs = recentRuns(sql, owner);
  const activity = recentActivity(sql, owner);
  const visibleIds = new Set(threads.map((thread) => thread.id));
  const targets = new Set(runs.map((run) => run.threadId));

  for (const entry of activity) {
    if (!entry.target.startsWith(owner + "/")) targets.add(entry.target);
  }

  for (const id of visibleIds) targets.delete(id);

  for (const id of store.visibleIds(client, targets)) visibleIds.add(id);

  return {
    wakeRuns: runs.filter((run) => visibleIds.has(run.threadId)),
    wakeActivity: activity
      .filter((entry) => entry.target.startsWith(owner + "/") || visibleIds.has(entry.target))
      .slice(0, 25),
  };
}
