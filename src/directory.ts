import { DateTime, Schema } from "effect";
import { Name, Person, channels } from "./inbox.ts";
import { recipientKey } from "./mail-preferences.ts";

export const Email = Schema.String.check(
  Schema.isMaxLength(254),
  Schema.isPattern(/^[a-z0-9.!#$%&'*+/=?^_{}|~-]+@[a-z0-9.-]+\.[a-z]{2,}$/),
);

export const TestEmail = Email.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,31}@sidebar\.test$/));
export const WorkspaceName = Name.check(Schema.makeFilter((name) => name !== "demo"));

const NewAddress = Person.check(
  Schema.makeFilter((address) => !/^@deleted-[a-f0-9]{16}$/.test(address)),
);

const Member = Schema.Struct({
  space: WorkspaceName,
  instance: Schema.String,
  address: Person,
  role: Schema.Literals(["owner", "member"]),
  state: Schema.Literals(["active", "invited", "removed"]),
});

export type Member = typeof Member.Type;

export const DeletionPlan = Schema.TaggedUnion({
  SoleOwner: { space: WorkspaceName },
  Ready: { empty: Schema.Array(Member), retained: Schema.Array(Member) },
});

// A reused name must never route to an earlier object, even during concurrent requests.
// Existing installations keep their original object names until the first deletion.
const instance = `COALESCE((SELECT space || ':' || target FROM membership_history h
  WHERE h.space=members.space AND event='workspace deleted' ORDER BY rowid DESC LIMIT 1), space)`;

const fields = `space,address,role,state,${instance} AS instance`;

const Invitation = Schema.Struct({
  space: WorkspaceName,
  address: Person,
  state: Schema.Literal("invited"),
  invitedBy: Person,
  updated: Schema.Int,
});

export type Invitation = typeof Invitation.Type;

const parseEntry = Schema.decodeUnknownSync(
  Schema.Union([Invitation, Schema.Struct({ ...Member.fields, state: Schema.Literal("active") })]),
);

const parseMember = Schema.decodeUnknownSync(Member);

const parseOwnership = Schema.decodeUnknownSync(
  Schema.Struct({
    ...Member.fields,
    coowner: Schema.Literals([0, 1]),
    shared: Schema.Literals([0, 1]),
  }),
);

const otherMembers = `SELECT 1 FROM members other WHERE other.space=members.space
  AND other.email!=members.email AND other.state='active'`;

const parseAddress = Schema.decodeUnknownSync(Schema.Struct({ address: Person }));
const parseName = Schema.decodeUnknownSync(Schema.Struct({ name: Name }));
const memberCodesPerDay = 500;
const signupCodesPerDay = 300;
const inviteTime = 7 * 24 * 60 * 60 * 1000;

/** Directory and workspace audit rows expire after one calendar year in UTC. */
export const auditCutoff = (now: number) =>
  DateTime.toEpochMillis(DateTime.subtract(DateTime.makeUnsafe(now), { years: 1 }));

export const limits = {
  ownedWorkspaces: 3,
  workspacesPerDay: 200,
  members: 25,
  channels: 32,
  grants: 100,
  actionsPerMinute: 300,
  codesPerAddressPerHour: 5,
  codesPerIpPerHour: 10,
  memberCodesPerDay,
  signupCodesPerDay,
  codesPerDay: memberCodesPerDay + signupCodesPerDay,
  invitationsPerDay: 20,
  storage: 64 * 1024 * 1024,
};

/** Recheck the installation-wide block on each sign-in, session and webhook delivery. */
export async function accountBlocked(db: D1Database, secret: string, email: string) {
  return !!(await db
    .prepare("SELECT 1 FROM blocked_accounts WHERE recipient=?")
    .bind(recipientKey(secret, email))
    .first());
}

/** Membership rows are the authority. Emails, auth subjects and client registration IDs never enter a conversation. */
export class Directory {
  private readonly db: D1Database;

  constructor(db: D1Database) {
    this.db = db;
  }

  async initialize(email: string, handle: string) {
    if (!Schema.is(NewAddress)("@" + handle)) return;

    // Bootstrap once. Signing in after deletion must not silently restore the pilot.
    await this.db
      .prepare(
        `INSERT OR IGNORE INTO members SELECT 'pilot', ?, ?, 'owner','active','installation',?
         WHERE NOT EXISTS (SELECT 1 FROM members WHERE space='pilot')
           AND NOT EXISTS (SELECT 1 FROM membership_history WHERE space='pilot' AND event='workspace deleted')`,
      )
      .bind(email, "@" + handle, Date.now())
      .run();
  }

  async available(email: string) {
    const { results } = await this.db
      .prepare(
        `SELECT ${fields},invitedBy,updated FROM members WHERE email=? AND (state='active' OR (state='invited' AND updated>?)) ORDER BY space!='pilot',space`,
      )
      .bind(email, Date.now() - inviteTime)
      .all();

    return results.map((row) => parseEntry(row));
  }

  async unsubscribe(recipient: string) {
    await this.db.prepare("INSERT OR IGNORE INTO never_email VALUES (?)").bind(recipient).run();
  }

  async unsubscribed(recipient: string) {
    return !!(await this.db
      .prepare("SELECT 1 FROM never_email WHERE recipient=?")
      .bind(recipient)
      .first());
  }

  /** Match the exact offer the verified recipient saw, including its issue time. */
  async respond(
    email: string,
    invitation: Invitation,
    decision: "accept" | "decline",
    recipient: string,
  ) {
    const { space, address, updated } = invitation;
    const now = Date.now();
    const accept = decision === "accept";

    const [change] = await this.db.batch([
      this.db
        .prepare(
          `UPDATE members SET state=?,updated=?
         WHERE space=? AND email=? AND address=? AND state='invited' AND updated=? AND updated>?`,
        )
        .bind(accept ? "active" : "removed", now, space, email, address, updated, now - inviteTime),
      this.db
        .prepare("INSERT INTO membership_history SELECT ?,?,?,?,? WHERE changes()=1")
        .bind(space, address, accept ? "accepted" : "declined", address, now),
      this.db
        .prepare("DELETE FROM never_email WHERE changes()=1 AND recipient=? AND ?='accept'")
        .bind(recipient, decision),
    ]);

    return change?.meta.changes === 1;
  }

  async resolve(
    grant: { subject: string; email: string; clientId: string },
    legacy: boolean,
    secret: string,
  ) {
    const row = await this.db
      .prepare(
        `SELECT ${fields} FROM members
       WHERE email=? AND state='active' AND space=COALESCE(
         (SELECT space FROM agent_spaces WHERE subject=? AND client=?),?)
       AND NOT EXISTS (SELECT 1 FROM blocked_accounts WHERE recipient=?)`,
      )
      .bind(
        grant.email,
        grant.subject,
        grant.clientId,
        legacy ? "pilot" : null,
        recipientKey(secret, grant.email),
      )
      .first();

    return row ? parseMember(row) : undefined;
  }

  /** Better Auth records consent before issuing the first authorization code. */
  async expireRegistrations() {
    await this.db
      .prepare(
        `DELETE FROM oauthClient
       WHERE (CASE WHEN typeof(createdAt)='text' THEN unixepoch(createdAt)*1000 ELSE createdAt END) <= ?
       AND NOT EXISTS (SELECT 1 FROM oauthConsent WHERE clientId=oauthClient.clientId)`,
      )
      .bind(Date.now() - 24 * 3600_000)
      .run();
  }

  async clientName(clientId: string) {
    const name = await this.db
      .prepare("SELECT name FROM oauthClient WHERE clientId=?")
      .bind(clientId)
      .first("name");

    return Schema.is(Schema.String)(name) ? name : "Unnamed client";
  }

  async bind(subject: string, client: string, space: string) {
    await this.db
      .prepare("INSERT OR IGNORE INTO agent_spaces VALUES(?,?,?)")
      .bind(subject, client, space)
      .run();

    const result = await this.db
      .prepare("SELECT space FROM agent_spaces WHERE subject=? AND client=?")
      .bind(subject, client)
      .first("space");

    return space === result;
  }

  async roster(space: string) {
    const now = Date.now();

    const [members, extra, cleanup] = await this.db.batch([
      this.db
        .prepare("SELECT address FROM members WHERE space=? AND state='active' ORDER BY address")
        .bind(space),
      this.db.prepare("SELECT name FROM rooms WHERE space=? ORDER BY name").bind(space),
      this.db
        .prepare("SELECT 1 FROM quotas WHERE bucket='membership-history' AND until>?")
        .bind(now),
    ]);

    // The first roster request in 24 hours renews the marker before expired counters are purged.
    if (!cleanup?.results.length)
      await this.db.batch([
        this.db
          .prepare(`INSERT INTO quotas VALUES ('membership-history',?,1)
            ON CONFLICT(bucket) DO UPDATE SET until=excluded.until WHERE until<=?`)
          .bind(now + 86_400_000, now),
        this.db
          .prepare(`DELETE FROM membership_history WHERE changes()=1 AND at<?
            AND event NOT IN ('workspace deleted','handle retired')`)
          .bind(auditCutoff(now)),
        this.db.prepare("DELETE FROM quotas WHERE until<=?").bind(now),
      ]);

    return {
      people: (members?.results ?? []).map((row) => parseAddress(row).address),
      channels: [...channels, ...(extra?.results ?? []).map((row) => parseName(row).name)],
    };
  }

  async members(member: Member) {
    if (member.role !== "owner") return [];

    const { results } = await this.db
      .prepare(
        `SELECT ${fields} FROM members WHERE space=? AND state!='removed' ORDER BY role DESC,address`,
      )
      .bind(member.space)
      .all();

    return results.map((row) => parseMember(row));
  }

  private history(member: Member, event: string, target: string) {
    return this.db
      .prepare("INSERT INTO membership_history VALUES (?,?,?,?,?)")
      .bind(member.space, member.address, event, target, Date.now());
  }

  /** Both self-service and existing owners share one atomic creation budget. */
  async create(email: string, space: string, address: string) {
    if (space === "pilot" || !Schema.is(WorkspaceName)(space) || !Schema.is(NewAddress)(address))
      return "unavailable";

    const now = Date.now();
    const owned = "SELECT COUNT(*) FROM members WHERE email=? AND role='owner' AND state='active'";

    const created = await this.allow("workspaces", limits.workspacesPerDay, 86_400_000, {
      condition: `NOT EXISTS (SELECT 1 FROM members WHERE space=?) AND (${owned})<?`,
      values: [space, email, limits.ownedWorkspaces],
      statements: [
        this.db
          .prepare("INSERT INTO members SELECT ?,?,?,'owner','active',?,? WHERE changes()=1")
          .bind(space, email, address, address, now),
        this.db
          .prepare("INSERT INTO membership_history SELECT ?,?,'created',?,? WHERE changes()=1")
          .bind(space, address, space, now),
      ],
    });

    if (created) return "created";

    const count = await this.db.prepare(owned).bind(email).first<number>("COUNT(*)");

    if (count !== null && count >= limits.ownedWorkspaces) return "owner-limit";

    if (await this.db.prepare("SELECT 1 FROM members WHERE space=? LIMIT 1").bind(space).first())
      return "unavailable";

    return "daily-limit";
  }

  async invite(member: Member, email: string, address: string) {
    if (member.role !== "owner" || !Schema.is(Email)(email) || !Schema.is(NewAddress)(address))
      return false;
    const { space } = member;

    const entry = await this.db
      .prepare(
        `INSERT OR IGNORE INTO members SELECT ?,?,?,'member','invited',?,?
         WHERE (SELECT COUNT(*) FROM members WHERE space=?1 AND state!='removed')<?6
         AND EXISTS (SELECT 1 FROM members WHERE space=?1 AND address=?4 AND state='active'
           AND role='owner' AND ${instance}=?7)
         AND NOT EXISTS (SELECT 1 FROM membership_history WHERE space=?1 AND event='handle retired'
           AND actor=?3 AND target=?7)
       ON CONFLICT(space,email) DO UPDATE SET updated=excluded.updated,state='invited'
         WHERE address=excluded.address AND role='member' AND state!='active'`,
      )
      .bind(space, email, address, member.address, Date.now(), limits.members, member.instance)
      .run();

    if (!entry.meta.changes) return false;
    await this.history(member, "invited", address).run();

    return true;
  }

  async remove(member: Member, address: string) {
    if (member.role !== "owner" || !Schema.is(Person)(address) || address === member.address)
      return false;

    const result = await this.db
      .prepare(
        "UPDATE members SET state='removed',updated=? WHERE space=? AND address=? AND role='member'",
      )
      .bind(Date.now(), member.space, address)
      .run();

    if (!result.meta.changes) return false;
    await this.history(member, "removed", address).run();

    return true;
  }

  async channel(member: Member, name: string) {
    if (member.role !== "owner" || !Schema.is(Name)(name) || channels.some((item) => item === name))
      return false;

    const result = await this.db
      .prepare(`INSERT OR IGNORE INTO rooms SELECT ?,?,?,?
      WHERE (SELECT COUNT(*) FROM rooms WHERE space=?)<?`)
      .bind(
        member.space,
        name,
        member.address,
        Date.now(),
        member.space,
        limits.channels - channels.length,
      )
      .run();

    return result.meta.changes === 1;
  }

  /** Include withdrawn memberships so a former member's earlier posts are also anonymized. */
  async deletionPlan(email: string) {
    const { results } = await this.db
      .prepare(
        `SELECT ${fields},
       EXISTS(${otherMembers} AND other.role='owner') AS coowner,
       EXISTS(${otherMembers}) AS shared
       FROM members WHERE email=?`,
      )
      .bind(email)
      .all();

    const empty: Member[] = [];
    const retained: Member[] = [];

    for (const row of results) {
      const { coowner, shared, ...member } = parseOwnership(row);

      if (member.role === "owner" && member.state === "active" && coowner === 0) {
        if (shared === 1) return DeletionPlan.cases.SoleOwner.make({ space: member.space });
        empty.push(member);
      } else retained.push(member);
    }

    return DeletionPlan.cases.Ready.make({ empty, retained });
  }

  /** Withdraw pending invitations before wiping an empty workspace. If someone has
   * already joined since the account check, preserve the workspace instead. */
  async confirmEmpty(member: Member, email: string) {
    const empty = `SELECT space FROM members WHERE space=? AND email=? AND role='owner'
      AND state='active' AND ${instance}=? AND NOT EXISTS (${otherMembers})`;

    const [, owner] = await this.db.batch([
      this.db
        .prepare(`DELETE FROM members WHERE state='invited' AND space IN (${empty})`)
        .bind(member.space, email, member.instance),
      this.db.prepare(empty).bind(member.space, email, member.instance),
    ]);

    return owner?.results.length === 1;
  }

  /** The audit survives deleteAll and gives the next workspace a fresh object key. */
  async deleteWorkspace(member: Member, subject: string) {
    const key = crypto.randomUUID();
    const { space, address } = member;

    // All deletes depend on this batch winning the owner and instance check.
    const audit = this.db
      .prepare(
        `INSERT INTO membership_history SELECT space,address,'workspace deleted',?,?
       FROM members WHERE space=? AND address=? AND role='owner' AND state='active'
       AND email=(SELECT email FROM user WHERE id=?) AND ${instance}=?`,
      )
      .bind(key, Date.now(), space, address, subject, member.instance);

    const scoped = (sql: string) =>
      this.db
        .prepare(
          `${sql} AND EXISTS (SELECT 1 FROM membership_history WHERE space=?1 AND event='workspace deleted' AND target=?2)`,
        )
        .bind(space, key);

    const grants = "SELECT subject,client FROM agent_spaces WHERE space=?1";

    const [result] = await this.db.batch([
      audit,
      scoped(`DELETE FROM oauthAccessToken WHERE (userId,clientId) IN (${grants})`),
      scoped(`DELETE FROM oauthRefreshToken WHERE (userId,clientId) IN (${grants})`),
      scoped(`DELETE FROM oauthConsent WHERE (userId,clientId) IN (${grants})`),
      scoped(`DELETE FROM verification WHERE CASE WHEN json_valid(value) THEN
        (json_extract(value,'$.userId'),json_extract(value,'$.query.client_id')) IN (${grants}) END`),
      scoped("DELETE FROM agent_spaces WHERE space=?1"),
      scoped("DELETE FROM rooms WHERE space=?1"),
      scoped("DELETE FROM members WHERE space=?1"),
    ]);

    return result?.meta.changes === 1;
  }

  /** User foreign keys cascade to sessions, linked accounts, OAuth tokens and consent. */
  async deleteAccount(subject: string, email: string) {
    // Recheck ownership in the same transaction in case two co-owners leave together.
    const allowed = `EXISTS (SELECT 1 FROM user WHERE id=?1 AND email=?2)
      AND NOT EXISTS (SELECT 1 FROM members WHERE email=?2 AND role='owner' AND state='active'
        AND NOT EXISTS (${otherMembers} AND other.role='owner'))`;

    const [audit] = await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO membership_history SELECT '',?1,'account deleted','',?3 WHERE ${allowed}`,
        )
        .bind(subject, email, Date.now()),
      // Other people's wake policies may still trust this handle. Never give it to a new account.
      this.db
        .prepare(`INSERT INTO membership_history SELECT space,address,'handle retired',${instance},?3
        FROM members WHERE email=?2 AND ${allowed}`)
        .bind(subject, email, Date.now()),
      this.db
        .prepare(`DELETE FROM agent_spaces WHERE subject=?1 AND ${allowed}`)
        .bind(subject, email),
      this.db
        .prepare(`DELETE FROM verification WHERE (identifier='sign-in-otp-' || ?2 OR
        CASE WHEN json_valid(value) THEN json_extract(value,'$.userId')=?1 END) AND ${allowed}`)
        .bind(subject, email),
      this.db.prepare(`DELETE FROM members WHERE email=?2 AND ${allowed}`).bind(subject, email),
      this.db.prepare(`DELETE FROM user WHERE id=?1 AND ${allowed}`).bind(subject, email),
    ]);

    return audit?.meta.changes === 1;
  }

  /** Guarded writes run in the same D1 transaction and use changes() to follow the charge. */
  async allow(
    key: string,
    maximum: number,
    duration: number,
    write?: {
      condition: string;
      values: readonly (string | number)[];
      statements: readonly D1PreparedStatement[];
    },
  ) {
    const now = Date.now();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));

    const bucket = Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join(
      "",
    );

    const charge = this.db
      .prepare(
        `INSERT INTO quotas SELECT ?,?,1 WHERE ${write?.condition ?? "1"}
       ON CONFLICT(bucket) DO UPDATE SET
         used=CASE WHEN until<=? THEN 1 ELSE used+1 END,
         until=CASE WHEN until<=? THEN excluded.until ELSE until END
       WHERE until<=? OR used<?`,
      )
      .bind(bucket, now + duration, ...(write?.values ?? []), now, now, now, maximum);

    if (!write) return (await charge.run()).meta.changes === 1;
    const [result] = await this.db.batch([charge, ...write.statements]);

    return result?.meta.changes === 1;
  }
}
