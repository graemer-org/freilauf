// Renders the companion page's PNG icons from public/icon.svg (the app's mark) with Playwright's
// Chromium: icon-192.png, icon-512.png (manifest), icon-maskable-512.png (full-bleed, content in
// the 80 % safe zone) and apple-touch-icon.png (180 px, iOS home screen). The PNGs are committed;
// re-run only when the artwork changes:
//
//   node apps/companion/scripts/icons.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const here = import.meta.dirname;
const pub = path.join(here, '..', 'public');
// The `playwright` package (as the web e2e uses it), else apps/desktop's @playwright/test.
const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  ({ chromium } = createRequire(path.join(here, '..', '..', 'desktop', 'package.json'))(
    '@playwright/test',
  ));
}

const svg = await readFile(path.join(pub, 'icon.svg'), 'utf8');
const inner = svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
const maskable = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="#0b5c73"/><g transform="translate(-21.3 -21.3) scale(1.0417)">${inner}</g></svg>`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  const shot = async (markup, size, file, transparent = true) => {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<html><body style="margin:0;background:transparent">${markup.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`,
    );
    const png = await page.screenshot({
      omitBackground: transparent,
      clip: { x: 0, y: 0, width: size, height: size },
    });
    await writeFile(path.join(pub, file), png);
    console.log(`${file}: ${png.length} bytes`);
  };
  const plain = svg.replace(/ width="1024" height="1024"/, '');
  await shot(plain, 192, 'icon-192.png');
  await shot(plain, 512, 'icon-512.png');
  await shot(maskable, 512, 'icon-maskable-512.png', false);
  // iOS draws its own rounded corners and puts transparency on black: full-bleed here too.
  await shot(maskable, 180, 'apple-touch-icon.png', false);
} finally {
  await browser.close();
}
