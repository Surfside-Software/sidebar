import { Schema } from "effect";

export const Signup = Schema.Literals(["invite", "open"]);

/** Non-secret routing shared by the launchers and the deployment stack. */
export const hosted = {
  staging: { signup: "invite", domain: "staging.sidebar.run", sender: "mail.staging.sidebar.run" },
  production: { signup: "open", domain: "app.sidebar.run", sender: "mail.sidebar.run" },
} as const;

export type HostedStage = keyof typeof hosted;

export const workerRoutes = [
  "/api/*",
  "/mcp",
  "/.well-known/*",
  "/connect",
  "/consent",
  "/pilot",
  "/pilot/*",
  "/a2a/*",
];
