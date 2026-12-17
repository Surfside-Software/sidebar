// Render the site's type, mark and illustration for GitHub and link previews.
import { chromium } from "@playwright/test";
import { pathToFileURL } from "node:url";

const browser = await chromium.launch();

try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 630 },
    reducedMotion: "reduce",
  });

  await page.goto(pathToFileURL(".svelte-kit/cloudflare/index.html").href);
  await page.evaluate(async () => {
    await Promise.all(
      Array.from(document.images, (image) => {
        image.src = "." + image.getAttribute("src");

        return image.decode();
      }),
    );
  });
  await page.addStyleTag({
    content: `
    header { padding: 40px 0 0; justify-content: center }
    .brand { font-size: 34px }
    .brand img { width: 46px; height: 46px }
    header nav, #main .actions, #main p, #main section, footer { display:none }
    #main .intro { padding: 32px 0 0 }
    #main h1 { font-size: 68px }
    #main .intro img { width: 1000px; margin-top: 32px }
  `,
  });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: "static/share-card.png" });
} finally {
  await browser.close();
}
