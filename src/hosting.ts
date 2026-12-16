/** Non-secret routing shared by the launchers and the deployment stack. */
export const hosted = {
  staging: { domain: "staging.sidebar.run", sender: "mail.staging.sidebar.run" },
  production: { domain: "app.sidebar.run", sender: "mail.sidebar.run" },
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
