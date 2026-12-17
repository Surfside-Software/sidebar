import { Schema } from "effect";
import { Email } from "../src/directory.ts";
import { Name } from "../src/inbox.ts";
import { recipientKey } from "../src/mail-preferences.ts";

const secret = process.env.SIDEBAR_SECRET;
const args = process.argv.slice(2);

const Command = Schema.Union([
  Schema.Tuple([Schema.Literal("block"), Email, Name]),
  Schema.Tuple([Schema.Literal("unblock"), Email]),
]);

if (args[1]) args[1] = args[1].trim().toLowerCase();

if (!Schema.is(Schema.String.check(Schema.isMinLength(32)))(secret)) {
  console.error("Set SIDEBAR_SECRET to the installation signing secret.");
  process.exitCode = 1;
} else if (!Schema.is(Command)(args)) {
  console.error("Usage: node scripts/block-account.ts block EMAIL REASON | unblock EMAIL");
  process.exitCode = 1;
} else {
  const [action, email, reason] = args;
  const key = recipientKey(secret, email);

  // Only the base64url digest and a restricted reason code enter the SQL.
  console.log(
    action === "block"
      ? `INSERT OR REPLACE INTO blocked_accounts (recipient, reason, at) VALUES ('${key}', '${reason}', unixepoch()*1000);`
      : `DELETE FROM blocked_accounts WHERE recipient='${key}';`,
  );
}
