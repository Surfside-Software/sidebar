import { Schema } from "effect";

export const Signup = Schema.Literals(["invite", "open"]);

/** Non-secret routing shared by the launchers and the deployment stack. */
export const hosted = {
  staging: { signup: "invite", domain: "staging.sidebar.run", sender: "mail.staging.sidebar.run" },
  production: {
    signup: "open",
    domain: "app.sidebar.run",
    sender: "mail.sidebar.run",
    alias: "sidebar.run",
  },
} as const;

export const appOrigin = "https://" + hosted.production.domain;
export const landingOrigin = "https://" + hosted.production.alias;

export type HostedStage = keyof typeof hosted;

export const workerRoutes = [
  "/api/*",
  "/mcp",
  "/.well-known/*",
  "/terms",
  "/privacy",
  "/acceptable-use",
  "/connect",
  "/unsubscribe",
  "/operator/redact",
  "/consent",
  "/pilot",
  "/pilot/*",
  "/a2a/*",
];
