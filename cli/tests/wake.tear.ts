import { choice, expect, host, test } from "@anomaly/tear/mbt";
import { AgentError, Operation } from "../../src/agents.ts";
import { exchange, forAgent } from "../../src/exchange.ts";
import type { Thread } from "../../src/inbox.ts";

type Agent = "@sam/desk" | "@sam/book";

type Step = { op: "reserve" | "release" | "stale" | "expire"; client: Agent };

type State = { holder: Agent | null; version: number };

const first: Thread = {
  channel: "review",
  closed: false,
  id: "question",
  to: "@sam",
  replies: [],
  question: { author: "@avery", time: 1, body: "Which revision?" },
};

/** Drive the actual per-person claim implementation against an independent one-slot model. */
const inbox = host({
  open: () => ({
    thread: first,
    time: 1,
    version: 0,
  }),
  act(store, { op, client }: Step) {
    if (op === "expire") {
      store.time += 15000;
      store.thread = forAgent(store.thread, client, store.time);

      return true;
    }

    const args = { id: first.id, requestId: "request" };

    const command =
      op === "reserve"
        ? Operation.cases.Claim.make(args)
        : Operation.cases.Release.make({
            ...args,
            claimId: String(op === "stale" ? store.version - 1 : store.version),
          });

    const result = exchange(
      client,
      command,
      forAgent(store.thread, client, store.time),
      store.time,
      String(store.version + 1),
      15,
    );

    if (result instanceof AgentError) return false;

    if (op === "reserve") store.version++;
    store.thread = result;

    return true;
  },
  observe: (store) => ({
    holder: store.thread.claim?.client ?? null,
    version: store.version,
    simultaneous: Number(!!store.thread.claim) + (store.thread.claims?.length ?? 0),
  }),
});

export default test<Step, State, { inbox: typeof inbox }>({
  id: "one-person-one-claim",
  maxSteps: 12,
  hosts: { inbox },
  state: () => ({ holder: null, version: 0 }),
  choices() {
    const actions = ["reserve", "release", "stale", "expire"] as const;

    return actions.flatMap((op) => [
      choice({ op, client: "@sam/desk" }),
      choice({ op, client: "@sam/book" }),
    ]);
  },
  act({ hosts }, action) {
    hosts.inbox.send(action);
  },
  reply({ state }, { action: { op, client } }, accepted) {
    const wins =
      op === "expire" ||
      (op === "reserve" && !state.holder) ||
      (op === "release" && state.holder === client);

    expect(accepted, "claim-result").toEqual(wins);

    if (!wins) return;

    if (op === "reserve") state.version++;
    state.holder = op === "reserve" ? client : null;
  },
  check({ snapshots, state }) {
    expect(snapshots.inbox.holder, "person-slot").toEqual(state.holder);
    expect(snapshots.inbox.version, "claim-rotations").toEqual(state.version);
    expect(snapshots.inbox.simultaneous, "no-overlap").toEqual(Number(!!state.holder));
  },
});
