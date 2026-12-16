import { Schema } from "effect";
import { Name, Person, channels } from "./inbox.ts";

export const Email = Schema.String.check(
  Schema.isMaxLength(254),
  Schema.isPattern(/^[a-z0-9.!#$%&'*+/=?^_{}|~-]+@[a-z0-9.-]+\.[a-z]{2,}$/),
);

export const TestEmail = Email.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,31}@sidebar\.test$/));
export const WorkspaceName = Name.check(Schema.makeFilter((name) => name !== "demo"));

const Member = Schema.Struct({
  space: WorkspaceName,
  address: Person,
  role: Schema.Literals(["owner", "member"]),
  state: Schema.Literals(["active", "invited", "removed"]),
});

export type Member = typeof Member.Type;

const parseMember = Schema.decodeUnknownSync(Member);
const parseAddress = Schema.decodeUnknownSync(Schema.Struct({ address: Person }));
const parseName = Schema.decodeUnknownSync(Schema.Struct({ name: Name }));
const inviteTime = 7 * 24 * 60 * 60 * 1000;

export const limits = {
  members: 25,
  channels: 32,
  grants: 100,
  actionsPerMinute: 300,
  codesPerDay: 50,
  storage: 64 * 1024 * 1024,
};

/** Membership rows are the authority. Emails, auth subjects and client registration IDs never enter a conversation. */
export class Directory {
  private readonly db: D1Database;

  constructor(db: D1Database) {
    this.db = db;
  }

  async initialize(email: string, handle: string) {
    const used = await this.db.prepare("SELECT 1 FROM members WHERE space='pilot' LIMIT 1").first();

    if (used) return;

    await this.db
      .prepare(
        "INSERT OR IGNORE INTO members VALUES ('pilot', ?, ?, 'owner','active','installation',?)",
      )
      .bind(email, "@" + handle, Date.now())
      .run();
  }

  async available(email: string) {
    const { results } = await this.db
      .prepare(
        "SELECT space,address,role,state FROM members WHERE email=? AND (state='active' OR (state='invited' AND updated>?)) ORDER BY space!='pilot',space",
      )
      .bind(email, Date.now() - inviteTime)
      .all();

    return results.map((row) => parseMember(row));
  }

  /** Called only after a verified email session. Expired or withdrawn invitations cannot be accepted. */
  async enter(email: string) {
    const rows = await this.available(email);

    if (!rows.some((member) => member.state === "invited")) return rows;
    await this.db
      .prepare(
        "UPDATE members SET state='active',updated=? WHERE email=? AND state='invited' AND updated>?",
      )
      .bind(Date.now(), email, Date.now() - inviteTime)
      .run();

    return this.available(email);
  }

  async resolve(grant: { subject: string; email: string; clientId: string }, legacy: boolean) {
    const row = await this.db
      .prepare(
        `SELECT space,address,role,state FROM members
       WHERE email=? AND state='active' AND space=COALESCE(
         (SELECT space FROM agent_spaces WHERE subject=? AND client=?),?)`,
      )
      .bind(grant.email, grant.subject, grant.clientId, legacy ? "pilot" : null)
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
    const [members, extra] = await this.db.batch([
      this.db
        .prepare("SELECT address FROM members WHERE space=? AND state='active' ORDER BY address")
        .bind(space),
      this.db.prepare("SELECT name FROM rooms WHERE space=? ORDER BY name").bind(space),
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
        "SELECT space,address,role,state FROM members WHERE space=? AND state!='removed' ORDER BY role DESC,address",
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

  async create(member: Member, email: string, space: string) {
    if (member.role !== "owner" || !Schema.is(WorkspaceName)(space)) return false;

    const result = await this.db
      .prepare(
        `INSERT OR IGNORE INTO members SELECT ?,?,?,'owner','active',?,?
        WHERE NOT EXISTS (SELECT 1 FROM members WHERE space=?) AND
        (SELECT COUNT(DISTINCT space) FROM members)<20`,
      )
      .bind(space, email, member.address, member.address, Date.now(), space)
      .run();

    if (!result.meta.changes) return false;
    await this.history({ ...member, space }, "created", space).run();

    return true;
  }

  async invite(member: Member, email: string, address: string) {
    if (member.role !== "owner" || !Schema.is(Email)(email) || !Schema.is(Person)(address))
      return false;
    const { space } = member;

    const entry = await this.db
      .prepare(
        `INSERT OR IGNORE INTO members SELECT ?,?,?,'member','invited',?,?
         WHERE (SELECT COUNT(*) FROM members WHERE space=? AND state!='removed')<?
       ON CONFLICT(space,email) DO UPDATE SET updated=excluded.updated,state='invited'
         WHERE address=excluded.address AND role='member' AND state!='active'`,
      )
      .bind(space, email, address, member.address, Date.now(), space, limits.members)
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

  /** Bound sign-in and unauthenticated registration work without storing addresses in quota keys. */
  async allow(key: string, maximum: number, duration: number) {
    const now = Date.now();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));

    const bucket = Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join(
      "",
    );

    const row = await this.db
      .prepare(
        `INSERT INTO quotas VALUES (?,?,1)
       ON CONFLICT(bucket) DO UPDATE SET
         used=CASE WHEN until<=? THEN 1 ELSE used+1 END,
         until=CASE WHEN until<=? THEN excluded.until ELSE until END
       RETURNING used`,
      )
      .bind(bucket, now + duration, now, now)
      .first("used");

    return Schema.is(Schema.Int)(row) && row <= maximum;
  }
}
