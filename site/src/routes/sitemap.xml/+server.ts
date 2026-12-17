import { sitemapXml } from "#lib/sitemap.ts";

export const prerender = true;

export const GET = () =>
  new Response(sitemapXml(), {
    headers: { "content-type": "application/xml; charset=utf-8" },
  });
