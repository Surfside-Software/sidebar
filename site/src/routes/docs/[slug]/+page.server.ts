import { article } from "#lib/docs.server.ts";
import type { PageServerLoad } from "./$types";

export { entries } from "#lib/docs.server.ts";

export const load: PageServerLoad = ({ params }) => article(params.slug);
