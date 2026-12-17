import { llmsTxt } from "#lib/llms.ts";

export const prerender = true;

export const GET = () =>
  new Response(llmsTxt(), {
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
