// Run after pnpm build. Use the same mark, fonts, headline and exchange as the Worker.
import { chromium } from "@playwright/test";
import { pathToFileURL } from "node:url";

const browser = await chromium.launch();

try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 630 },
    reducedMotion: "reduce",
  });

  await page.goto(pathToFileURL(".svelte-kit/cloudflare/index.html").href);
  await page.locator(".brand img").evaluate((image) => image.setAttribute("src", "./mark.svg"));
  await page.addStyleTag({
    content: `
    body { width: 1100px }
    header { padding: 0; height: 84px; border: 0; position:absolute; top:35px }
    nav, #main .actions, section, footer { display:none }
    #main .hero { height:630px; padding:0; gap:60px }
    #main .hero > div { padding-top:84px }
    #main .hero p { margin-bottom:0 }
    #main h1 { font-size: 66px }
    #main figure { font-size:16px }
  `,
  });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await document.querySelector("img")?.decode();
  });
  await page.screenshot({ path: "static/share-card.png" });
} finally {
  await browser.close();
}
