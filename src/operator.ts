import { createHmac, timingSafeEqual } from "node:crypto";
import { Option, Schema } from "effect";
import { Directory, WorkspaceName } from "./directory.ts";
import { Id, Name } from "./inbox.ts";

const uuid = Schema.String.check(Schema.isUUID(4));

const instance = Schema.String.check(
  Schema.makeFilter((value) => {
    const [space, key, ...rest] = value.split(":");

    return (
      Schema.is(WorkspaceName)(space) && (key === undefined || Schema.is(uuid)(key)) && !rest.length
    );
  }),
);

/** The exact workspace instance prevents a stale request from targeting a reused name. */
export const Redaction = Schema.Struct({
  instance,
  thread: Id,
  message: Id,
  action: Schema.Literals(["redact", "restore"]),
  reason: Name,
  timestamp: Schema.Int,
  nonce: uuid,
});

export const parseRedaction = Schema.decodeOption(Schema.fromJsonString(Redaction), {
  onExcessProperty: "error",
});

/** Sign the timestamp and nonce along with the command, separately from other installation tokens. */
export const authorization = (secret: string, body: string) =>
  "Bearer " +
  createHmac("sha256", secret)
    .update("sidebar.operator.redact.v1\n")
    .update(body)
    .digest("base64url");

const windowMs = 5 * 60_000;

/** Only authenticated commands may consume a nonce or select a workspace. */
export async function operator(
  request: Request,
  secret: string,
  identity: D1Database,
  spaces: DurableObjectNamespace,
) {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const token = request.headers.get("Authorization");
  const unauthorized = new Response(null, { status: 401 });

  if (!token || !/^Bearer [\w-]{43}$/.test(token)) return unauthorized;
  const body = await request.text();

  if (!timingSafeEqual(Buffer.from(token), Buffer.from(authorization(secret, body))))
    return unauthorized;
  const input = parseRedaction(body);

  if (Option.isNone(input)) return new Response(null, { status: 400 });
  const { timestamp, nonce, instance } = input.value;

  // A clock five minutes ahead leaves ten minutes before the signature expires.
  if (
    Math.abs(Date.now() - timestamp) >= windowMs ||
    !(await new Directory(identity).allow("operator:redact:" + nonce, 1, 2 * windowMs))
  )
    return unauthorized;

  return spaces.getByName(instance).fetch("https://workspace.invalid/internal/redact", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
}
