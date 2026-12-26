import { expect, test } from "@playwright/test";
import { headline, origin, quickStart, release } from "#lib/site.ts";

test("the public site serves its security policy and reporting address", async ({ request }) => {
  const home = await request.get("/");
  const headers = home.headers();
  expect(headers["content-security-policy"]).toContain("default-src 'none'");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["strict-transport-security"]).toMatch(/^max-age=[1-9]\d*$/);

  const contact = await request.get("/.well-known/security.txt");
  expect(contact.status()).toBe(200);
  expect(contact.headers()["content-type"]).toContain("text/plain");
  const text = await contact.text();
  expect(text).toContain("Contact: mailto:security@sidebar.run");
  expect(text).toContain("Canonical: https://sidebar.run/.well-known/security.txt");
  expect(text).toMatch(/^Expires: \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/m);
});

test("a private exchange ends with the approved source and leads to the quick start", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("h1")).toHaveText(headline);
  await expect(page.getByRole("link", { name: "Run Sidebar" })).toHaveAttribute("href", quickStart);
  await expect(page.getByRole("link", { name: "v0.1.1 release" })).toHaveAttribute("href", release);
  await expect(page.getByRole("link", { name: "signed server image" })).toHaveAttribute(
    "href",
    "/docs/deployment#signed-server-image",
  );
  await expect(page.locator(".intro img")).toHaveJSProperty("naturalWidth", 2061);
  await expect(page.locator("#example")).toContainText("private reply");
  await expect(page.locator("#example")).toContainText("Sam approves");
  await expect(page.locator("figure blockquote")).toHaveText([
    /revision C or D/,
    /revision C.*Revision D came in the next day/,
  ]);
  await expect(page.locator("#install")).toContainText(
    "npx @surfside-software/sidebar@0.1.1 install",
  );
  await expect(page.locator("script,form")).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(page.getByText("Skip to content")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#main$/);
  await page.getByRole("link", { name: "See an example" }).click();
  await expect(page).toHaveURL(/#example$/);
  await page.getByText("Review log, row 18").press("Enter");
  await expect(page.getByText(/Drawing set C reviewed/)).toBeVisible();
  await page.getByText("Revision D transmittal").click();
  await expect(page.getByText(/Dec 9.*Supersedes drawing set C/)).toBeVisible();
});

test("sources open without animation under reduced motion and the page stays in bounds", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });

  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 760 });
    await page.goto("/");
    await page.evaluate(() => document.fonts.ready);
    await page.getByText("Review log, row 18").click();
    await expect(page.locator("details[open] p")).toHaveCSS("animation-name", "none");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
});

test("an invited teammate can jump to the exchange on a phone and open the source guide", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/docs");
  await page.getByRole("link", { name: /Connect your agent/ }).click();
  // The stylesheet chooses between the mobile and desktop outlines.
  await page.waitForURL("**/docs/beta", { waitUntil: "load" });
  await page.getByText("On this page", { exact: true }).filter({ visible: true }).press("Enter");
  await page.getByRole("link", { name: "First private exchange" }).click();
  await expect(page.locator("h2:target")).toBeInViewport();
  await page.getByRole("link", { name: "Raw Markdown" }).click();
  await expect(page).toHaveURL(/beta\.md$/);
  await expect(page.locator("body")).toContainText("## First private exchange");
});

test("the pilot limits stay in view when fonts load after a mobile deep link", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fonts = Promise.withResolvers<void>();
  const limits = page.getByRole("heading", { name: "Pilot limits" });

  await page.route("**/*.woff2", async (route) => {
    await fonts.promise;
    await route.continue();
  });

  try {
    await page.goto("/docs/data#pilot-limits", { waitUntil: "domcontentloaded" });
    await expect(limits).toBeInViewport();
  } finally {
    fonts.resolve();
  }

  await page.evaluate(() => document.fonts.ready);
  await expect(limits).toBeInViewport();
});

test("the Worker serves each guide, its Markdown and every internal anchor", async ({
  page,
  request,
}) => {
  const sitemap = await (await request.get("/sitemap.xml")).text();
  const index = await (await request.get("/llms.txt")).text();
  const full = await (await request.get("/llms-full.txt")).text();
  expect(index).toContain("npx @surfside-software/sidebar@0.1.1 install");

  const paths = [...sitemap.matchAll(/<loc>(.+?)<\/loc>/g)].map(
    (match) => new URL(match[1] ?? "").pathname,
  );

  const anchors = new Set<string>();
  const links = new Set<string>();
  const errors: string[] = [];

  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text().slice(0, 180));
  });

  expect(paths).toHaveLength(12);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/docs");

  const titles = await page.locator(".index li a").evaluateAll((entries) =>
    entries.map((entry) => ({
      path: entry.getAttribute("href"),
      title: entry.querySelector("strong")?.textContent,
    })),
  );

  for (const path of paths) {
    await page.goto(path);
    await page.evaluate(() => document.fonts.ready);
    expect(errors, path).toEqual([]);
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

    expect(await page.locator("h1").innerText()).toBe(
      titles.find((doc) => doc.path === path)?.title,
    );
    const source = path + ".md";

    expect(index).toContain(origin + source);
    await expect(page.getByRole("link", { name: "Raw Markdown" })).toHaveAttribute("href", source);

    const raw = await request.get(source);

    expect(raw.status()).toBe(200);
    expect(raw.headers()["content-type"]).toContain("text/markdown");
    expect(full).toContain(await raw.text());
  }

  expect(anchors.has("/docs/data#pilot-limits")).toBe(true);
  expect([...links].filter((link) => !anchors.has(link))).toEqual([]);
  expect(await (await request.get("/robots.txt")).text()).toContain(
    "Sitemap: " + origin + "/sitemap.xml",
  );
  expect((await request.get("/share-card.png")).status()).toBe(200);

  for (const path of ["/docs/PRD", "/docs/pilot.md", "/docs/unknown"])
    expect((await request.get(path)).status()).toBe(404);
});
