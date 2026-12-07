// Generates PWA icons from the brand colours using the system Chrome (no image libraries needed).
//   node scripts/gen-icons.mjs            (uses NEXT_PUBLIC_BRAND_PRIMARY / NEXT_PUBLIC_BRAND_LOGO or the defaults)
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";

const primary = process.env.NEXT_PUBLIC_BRAND_PRIMARY ?? "#E11D48";
const letter = (process.env.NEXT_PUBLIC_BRAND_LOGO ?? "SMASH").trim().charAt(0).toUpperCase() || "S";
const svg = (size, maskable) => {
  const r = maskable ? 0 : size * 0.22;
  const fs = size * (maskable ? 0.46 : 0.6);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" rx="${r}" fill="${primary}"/><text x="50%" y="50%" dy=".35em" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="${fs}" fill="#fff">${letter}</text></svg>`;
};
mkdirSync("public/icons", { recursive: true });
writeFileSync("public/icons/icon.svg", svg(512, false));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const page = await browser.newPage();
for (const [name, size, maskable] of [["icon-192.png", 192, false], ["icon-512.png", 512, false], ["icon-maskable-512.png", 512, true], ["apple-touch-icon.png", 180, true]]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<body style="margin:0">${svg(size, maskable)}</body>`);
  await page.screenshot({ path: `public/icons/${name}`, clip: { x: 0, y: 0, width: size, height: size }, omitBackground: true });
}
await browser.close();
console.log("icons written to public/icons");
