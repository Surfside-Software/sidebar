/** Non-secret routing shared by the launchers and the deployment stack. */
export const delivery = {
  staging: "staging.sidebar.run",
  sender: "mail.staging.sidebar.run",
};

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
