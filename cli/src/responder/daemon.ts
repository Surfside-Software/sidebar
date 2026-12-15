import { Effect } from "effect";
import { setTimeout as delay } from "node:timers/promises";
import { WakeAction, WakeResult, type WakeReason } from "../../../src/wake.ts";
import { ClientFailure, unavailable } from "../failure.ts";
import type { Selection } from "../profiles.ts";
import { connection, type Connection } from "./delivery.ts";
import { privateDraft, researchPrompt, Stopped } from "./draft.ts";
import { runHost } from "./engine.ts";
import { receiver } from "./receiver.ts";
import { assertCurrent, locked, readConsent, sources, type Consent } from "./policy.ts";

const action = WakeAction.cases;

type Reservation = Extract<WakeResult, { _tag: "Reserved" }>;

const interrupted = () => new Stopped({ reason: "Interrupted" });

async function evidence(consent: Consent) {
  return sources(consent).catch(() => {
    throw new Stopped({ reason: "Source unavailable" });
  });
}

async function respond(
  profile: Selection,
  consent: Consent,
  remote: Connection,
  reservation: Reservation,
  parent: AbortSignal,
): Promise<WakeReason> {
  const { id, claimId } = reservation;
  const handle = { key: consent.key, id, claimId };
  const stop = new AbortController();
  const deadline = AbortSignal.timeout(consent.policy.limits.seconds * 1000);
  const signal = AbortSignal.any([parent, deadline, stop.signal]);
  let watcher: Promise<void> | undefined;

  const check = async () => {
    await assertCurrent(profile, consent);
    const current = await remote.wake(action.Check.make(handle), signal);

    if (!WakeResult.guards.Live(current)) throw interrupted();
  };

  async function monitor() {
    let next = performance.now() + 1000;

    while (!signal.aborted) {
      await delay(200, undefined, { signal });
      await assertCurrent(profile, consent);

      if (performance.now() >= next) {
        await check();
        next = performance.now() + 1000;
      }
    }
  }

  try {
    await assertCurrent(profile, consent);
    const documents = await evidence(consent);
    const live = await remote.wake(action.Begin.make(handle), signal);

    if (!WakeResult.guards.Live(live)) throw interrupted();

    // Revocation, a lost heartbeat, a local pause or the hard time limit all terminate the isolated peer.
    watcher = monitor().catch(() => stop.abort());
    const prompt = researchPrompt(reservation.body, documents);

    const output = await runHost(consent.policy.host, signal, prompt, async () => {
      await evidence(consent);
      await check();
    });

    const verified = privateDraft(output, await evidence(consent));
    await assertCurrent(profile, consent);
    const result = await remote.wake(action.Finish.make({ ...handle, ...verified }), signal);

    if (!WakeResult.guards.Drafted(result)) throw interrupted();

    return "Draft awaiting review";
  } catch (error) {
    const reason = deadline.aborted
      ? "Timed out"
      : parent.aborted || stop.signal.aborted
        ? "Cancelled"
        : error instanceof Stopped
          ? error.reason
          : "Interrupted";

    stop.abort();
    await remote
      .wake(action.Cancel.make({ ...handle, reason }), AbortSignal.timeout(1800))
      .catch(() => undefined);

    return reason;
  } finally {
    stop.abort();
    await watcher;
  }
}

interface Outcome {
  reason: WakeReason;
  drafts: number;
  next: number;
}

const idle = (reason: WakeReason, next = 10000): Outcome => ({ reason, drafts: 0, next });

/** Drain pages immediately, then ease off idle installations. A signed nudge interrupts the wait. */
export function pollCadence() {
  const interval = [0, 10000, 20000, 30000, 60000];
  let quiet = 0;

  return (hint: number, more: boolean, active: boolean) => {
    quiet = more || active ? 0 : Math.min(quiet + 1, interval.length - 1);

    if (more) return 100;

    return Math.max(interval[quiet] ?? 60000, Math.max(1000, Math.min(300000, hint)));
  };
}

/** The event page is a hint. Reconcile against the durable inbox even if an occurrence is missed. */
function consumer(profile: Selection, consent: Consent, once: boolean) {
  const remote = connection(profile, consent);
  const interval = pollCadence();

  const callback =
    !once && consent.policy.webhook
      ? receiver(profile, consent.policy.webhook, consent.fingerprint, remote)
      : undefined;

  let negotiated = false;
  let reconcile = 0;

  const receive = async (signal: AbortSignal): Promise<Outcome> => {
    const { key } = consent;
    const state = await remote.wake(action.Status.make({ key }), signal);

    if (!WakeResult.guards.State(state) || !state.status) return idle("Access revoked");

    if (state.status.state !== "on") {
      await callback?.stop();

      return idle(state.status.reason, interval(10000, false, false));
    }

    if (!negotiated) {
      await remote.negotiate(signal);
      negotiated = true;
    }

    const cursor = await remote.cursor();
    await callback?.ensure(cursor, signal);
    const page = await remote.poll(cursor, signal);
    const catchUp = !cursor || page.truncated || performance.now() >= reconcile;

    if (!catchUp && !page.events.length)
      return idle("No new direct questions", interval(page.nextPollMs, page.hasMore, false));
    const jobs: Promise<WakeReason>[] = [];
    let reason: WakeReason = "No new direct questions";

    try {
      for (let slot = 0; slot < consent.policy.limits.concurrency; slot++) {
        await assertCurrent(profile, consent);
        const reservation = await remote.wake(action.Reserve.make({ key }), signal);

        if (WakeResult.guards.Idle(reservation)) {
          reason = reservation.reason;
          break;
        }

        if (!WakeResult.guards.Reserved(reservation)) throw interrupted();
        jobs.push(respond(profile, consent, remote, reservation, signal));
      }
    } catch (error) {
      await Promise.all(jobs);
      throw error;
    }

    const decisions = await Promise.all(jobs);
    const drafts = decisions.filter((decision) => decision === "Draft awaiting review").length;
    const next = interval(page.nextPollMs, page.hasMore, jobs.length > 0 || page.events.length > 0);
    const full = jobs.length === consent.policy.limits.concurrency;
    reconcile = full ? 0 : performance.now() + 60000;

    if (cursor !== page.cursor) await remote.checkpoint(page.cursor);

    return { drafts, reason: decisions.at(-1) ?? reason, next };
  };

  return { key: consent.key, receive, callback };
}

async function listen(profile: Selection, once: boolean, signal: AbortSignal) {
  let active: ReturnType<typeof consumer> | undefined;
  let failures = 0;

  try {
    while (!signal.aborted) {
      let outcome: Outcome;

      try {
        const consent = await readConsent(profile);

        if (!consent || consent.paused || active?.key !== consent.key) {
          await active?.callback?.stop();
          active = undefined;
        }

        if (!consent || consent.paused) {
          outcome = idle(consent ? "Paused" : "Disabled", 5000);
        } else {
          active ??= consumer(profile, consent, once);
          outcome = await active.receive(signal);
        }

        failures = 0;
      } catch (error) {
        if (once) throw error;
        await active?.callback?.stop();
        active = undefined;
        failures = Math.min(failures + 1, 6);
        outcome = idle(
          "Interrupted",
          Math.min(120000, 2000 * 2 ** failures) + Math.random() * 1000,
        );
      }

      if (once) return { drafts: outcome.drafts, reason: outcome.reason };
      const callback = active?.callback;

      if (!callback) await delay(outcome.next, undefined, { signal });
      else {
        const until = performance.now() + outcome.next;
        const wait = AbortSignal.any([signal, callback.signal]);

        while (!wait.aborted && performance.now() < until) {
          await delay(Math.min(1000, until - performance.now()), undefined, { signal: wait }).catch(
            () => undefined,
          );
          const local = await readConsent(profile).catch(() => undefined);

          if (!local || local.paused || local.key !== active?.key) break;
        }
      }
    }

    return { drafts: 0, reason: "Cancelled" };
  } finally {
    await active?.callback?.stop();
  }
}

export const daemon = (profile: Selection, once: boolean) =>
  Effect.tryPromise({
    try: (signal) => locked(profile, "daemon", () => listen(profile, once, signal)),
    catch: (error) =>
      error instanceof ClientFailure
        ? error
        : unavailable("Companion unavailable. Check the profile, connection and approved policy."),
  });
