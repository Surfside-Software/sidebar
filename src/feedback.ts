import { Schema } from "effect";
import { Id } from "./inbox.ts";

// Feedback is deliberately separate from conversations. Only accept a short paraphrase.
const Summary = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMaxLength(420),
  Schema.makeFilter(
    (value) =>
      !/(?:[\p{Cc}@\x60]|:\/\/|www\.|\b(?:bearer|authorization|cookie|password|api[_-]?key)\b|[a-z0-9_=-]{30,}|[a-z]:\\|(?:^|\s)\/\S+\/)/iu.test(
        value,
      ),
  ),
);

const Required = Summary.check(Schema.isMinLength(1));

export const Feedback = Schema.Struct({
  kind: Schema.Literals(["bug", "confusing", "missing_capability", "wrong_docs", "other"]),
  subject: Schema.String.check(
    Schema.isPattern(/^(sidebar_[a-z_]{1,32}|general|delivery|auth|inspector|docs|cli)$/),
  ),
  actual: Required,
  expected: Required,
  workaround: Summary,
});

export const TriageState = Schema.Literals(["new", "investigating", "resolved"]);

export const Report = Schema.Struct({
  ...Feedback.fields,
  id: Id,
  first: Schema.Int,
  last: Schema.Int,
  occurrences: Schema.Int,
  state: TriageState,
});

export const Pending = Schema.Struct({ ...Feedback.fields, id: Id, time: Schema.Int });
export const Triage = Schema.Struct({ issueId: Id, state: TriageState, last: Schema.Int });
export const FeedbackReview = Schema.Struct({ reportId: Id, send: Schema.Boolean });

const decodePending = Schema.decodeUnknownSync(Pending);
const decodeReport = Schema.decodeUnknownSync(Report);

/** Per-workspace triage. Owners see only submitted summaries, never attribution or chat excerpts. */
export class FeedbackQueue {
  private readonly sql: SqlStorage;
  constructor(sql: SqlStorage) {
    this.sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS feedback (
      id TEXT PRIMARY KEY,kind TEXT,subject TEXT,actual TEXT,expected TEXT,workaround TEXT,
      first INTEGER,last INTEGER,occurrences INTEGER,state TEXT, UNIQUE(kind,subject,actual,expected)
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS pending_feedback (
      id TEXT PRIMARY KEY,owner TEXT,time INTEGER,kind TEXT,subject TEXT,actual TEXT,expected TEXT,workaround TEXT
    )`);
  }

  list(offset = 0, limit = 100) {
    return this.sql
      .exec(
        "SELECT * FROM feedback ORDER BY state='resolved', last DESC, id LIMIT ? OFFSET ?",
        limit,
        offset,
      )
      .toArray()
      .map((row) => decodeReport(row));
  }

  pending(owner: string) {
    return this.sql
      .exec("SELECT * FROM pending_feedback WHERE owner=? ORDER BY time DESC", owner)
      .toArray()
      .map((row) => decodePending(row));
  }

  submit(owner: string, report: typeof Feedback.Type, review: boolean, now: number) {
    const id = crypto.randomUUID();
    const { kind, subject, actual, expected, workaround } = report;

    if (review) {
      this.sql.exec(
        "INSERT INTO pending_feedback VALUES(?,?,?,?,?,?,?,?)",
        id,
        owner,
        now,
        kind,
        subject,
        actual,
        expected,
        workaround,
      );

      return { id, status: "pending" as const };
    }

    // Identical retries are caught by the caller's receipt. A separate recurrence reopens a resolution.
    const row = this.sql
      .exec(
        `INSERT INTO feedback VALUES(?,?,?,?,?,?,?, ?,1,'new')
      ON CONFLICT(kind,subject,actual,expected) DO UPDATE SET
      occurrences=occurrences+1,last=MAX(last+1,excluded.last),
      workaround=CASE WHEN excluded.workaround='' THEN workaround ELSE excluded.workaround END,
      state=CASE WHEN state='resolved' THEN 'new' ELSE state END RETURNING id`,
        id,
        kind,
        subject,
        actual,
        expected,
        workaround,
        now,
        now,
      )
      .one();

    return { id: Schema.decodeUnknownSync(Id)(row.id), status: "sent" as const };
  }

  review(owner: string, action: typeof FeedbackReview.Type, now: number) {
    const [row] = this.sql
      .exec("SELECT * FROM pending_feedback WHERE owner=? AND id=?", owner, action.reportId)
      .toArray();

    if (!row) return false;

    if (action.send) this.submit(owner, decodePending(row), false, now);
    this.sql.exec("DELETE FROM pending_feedback WHERE id=?", action.reportId);

    return true;
  }

  change(action: typeof Triage.Type) {
    return (
      this.sql.exec(
        "UPDATE feedback SET state=? WHERE id=? AND last=?",
        action.state,
        action.issueId,
        action.last,
      ).rowsWritten === 1
    );
  }
}
