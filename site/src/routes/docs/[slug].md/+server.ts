import { markdown } from "#lib/docs.server.ts";
import type { RequestHandler } from "./$types";

export { entries } from "#lib/docs.server.ts";

export const prerender = true;

export const GET: RequestHandler = ({ params }) =>
  new Response(markdown(params.slug), {
    headers: { "content-type": "text/markdown; charset=utf-8" },
  });
