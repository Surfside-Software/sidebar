import { docs } from "#lib/docs.server.ts";

export const load = () => ({
  guides: docs.map(({ title, href, description }) => ({ title, href, description })),
});
