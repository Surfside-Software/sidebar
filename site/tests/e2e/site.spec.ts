import { expect, test } from "@playwright/test";
import { availability, headline, origin, quickStart, release } from "#lib/site.ts";

test("a private exchange ends with the approved source and leads to the quick start", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("h1")).toHaveText(headline);
  await expect(page.getByRole("link", { name: "Read the quick start" })).toHaveAttribute(
    "href",
    quickStart,
  );
  await expect(page.getByRole("link", { name: "Release v0.1.0" })).toHaveAttribute("href", release);
  await expect(page.locator("figure li")).toHaveText([
    /Avery’s agent.*to @sam.*Which revision/s,
    /claimed the question/,
    /Private draft.*Review log, row 18/s,
    /Sam approved/,
    /Delivered to Avery.*revision C.*Review log, row 18/s,
  ]);
  await expect(page.locator("figure li").last()).toHaveCSS("opacity", "1");
  await expect(page.locator("#install")).toContainText(availability);
  await expect(page.locator("script,form")).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(page.getByText("Skip to content")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#main$/);
});

test("reduced motion shows all entries immediately and small screens stay in bounds", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });

  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 760 });
    await page.goto("/");
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator("figure li").last()).toHaveCSS("animation-name", "none");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
});

test("the Worker serves each guide, its Markdown and every internal anchor", async ({
  page,
  request,
}) => {
  const sitemap = await (await request.get("/sitemap.xml")).text();
  const index = await (await request.get("/llms.txt")).text();
  const full = await (await request.get("/llms-full.txt")).text();

  const paths = [...sitemap.matchAll(/<loc>(.+?)<\/loc>/g)].map(
    (match) => new URL(match[1] ?? "").pathname,
  );

  const anchors = new Set<string>();
  const links = new Set<string>();

  expect(paths).toHaveLength(12);
  await page.setViewportSize({ width: 390, height: 844 });

  for (const path of paths) {
    await page.goto(path);
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", origin + path);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBe(390);

    for (const id of await page
      .locator("[id]")
      .evaluateAll((nodes) => nodes.map((node) => node.id)))
      anchors.add(path + "#" + id);

    for (const href of await page
      .locator("a")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href") ?? ""))) {
      const url = new URL(href, page.url());

      if (url.origin === new URL(page.url()).origin && url.hash) links.add(url.pathname + url.hash);
    }

    if (!path.startsWith("/docs/")) continue;

    const source = path + ".md";

    expect(index).toContain(origin + source);
    await expect(page.getByRole("link", { name: "Raw Markdown" })).toHaveAttribute("href", source);

    const raw = await request.get(source);

    expect(raw.status()).toBe(200);
    expect(raw.headers()["content-type"]).toContain("text/markdown");
    expect(full).toContain(await raw.text());
  }

  expect([...links].filter((link) => !anchors.has(link))).toEqual([]);
  expect(await (await request.get("/robots.txt")).text()).toContain(
    "Sitemap: " + origin + "/sitemap.xml",
  );
  expect((await request.get("/share-card.png")).status()).toBe(200);

  for (const path of ["/docs/PRD", "/docs/pilot.md", "/docs/unknown"])
    expect((await request.get(path)).status()).toBe(404);
});
