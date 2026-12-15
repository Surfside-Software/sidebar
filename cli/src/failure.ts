import { Schema } from "effect";
import { CliError } from "effect/cli";

/** Only safe, fixed messages may cross the terminal or JSON error boundary. */
export class ClientFailure extends Schema.TaggedError<
  ClientFailure,
  { readonly brand: unique symbol }
>()("ClientFailure", {
  code: Schema.Literals([
    "InvalidInput",
    "Conflict",
    "NotConnected",
    "Unavailable",
    "Storage",
    "Unsupported",
    "Cancelled",
    "Integrity",
  ]),
  message: Schema.String,
}) {
  override get [CliError.userMessage]() {
    return this.message;
  }
}

export const invalid = (message: string) => new ClientFailure({ code: "InvalidInput", message });
export const unavailable = (message: string) => new ClientFailure({ code: "Unavailable", message });

export const storage = () =>
  new ClientFailure({
    code: "Storage",
    message: "Check your Sidebar data directory and file permissions.",
  });
