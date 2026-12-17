import { docs } from "#lib/docs.server.ts";

export const load = () => ({
  sections: Object.groupBy(
    docs.map(({ group, label, href, description }) => ({ group, label, href, description })),
    (guide) => guide.group,
  ),
});
