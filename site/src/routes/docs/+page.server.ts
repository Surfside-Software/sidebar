import { docs } from "#lib/docs.server.ts";

export const load = () => ({
  sections: Object.groupBy(
    docs.map(({ group, title, href, description }) => ({ group, title, href, description })),
    (guide) => guide.group,
  ),
});
