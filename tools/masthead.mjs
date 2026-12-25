// The paper with "Fairfax" on it, at the top of every page: site/masthead.svg (type, torn edges, grain, ink, shadow, snow) is
// heavy to draw, so the site shows a picture of it. After changing the drawing: node tools/masthead.mjs
// Needs playwright and Chrome on this computer (PLAYWRIGHT=/path/to/playwright/index.js CHROME=/path/to/chrome).
import fs from "node:fs"; import path from "node:path"; import sharp from "sharp";
const { default: pw } = await import(process.env.PLAYWRIGHT || "playwright"), SITE = path.resolve(import.meta.dirname, "../site"), svg = fs.readFileSync(`${SITE}/masthead.svg`, "utf8");
const face = (n, f) => `@font-face{font-family:"${n}";src:url(data:font/woff2;base64,${fs.readFileSync(`${SITE}/fonts/${f}.woff2`).toString("base64")})}`;
const b = await pw.chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] }), p = await b.newPage({ viewport: { width: 568, height: 226 }, deviceScaleFactor: 1.6 });
for (const [name, art] of [["masthead-winter", svg], ["masthead", svg.replace(/<!--snow-->[\s\S]*?<!--\/snow-->/, "")]]) {
  await p.setContent(`<style>${face("Limelight", "limelight")}${face("Old Standard TT", "old-standard-tt-400")}body{margin:0;background:none}svg{display:block;width:568px;height:226px}</style>${art}`);
  await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(300);
  await sharp(await p.screenshot({ omitBackground: true })).webp({ quality: 84, alphaQuality: 90, effort: 6 }).toFile(`${SITE}/${name}.webp`); console.log(name, fs.statSync(`${SITE}/${name}.webp`).size);
}
await b.close();
