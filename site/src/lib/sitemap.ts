import { docs } from "#lib/docs.server.ts";
import { origin } from "#lib/site.ts";

/** Only list canonical HTML pages. */
export function sitemapXml() {
  const paths = ["/", "/docs", ...docs.map((doc) => doc.href)];

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...paths.map((path) => `  <url><loc>${origin}${path}</loc></url>`),
    "</urlset>",
    "",
  ].join("\n");
}
