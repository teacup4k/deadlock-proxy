// The paper with "Fairfax" on it, at the top of every page: site/masthead.svg (type, torn edges, grain, ink, shadow, snow) is
// heavy to draw, so the site shows a picture of it. After changing the drawing: node tools/masthead.mjs
// Needs playwright and Chrome on this computer (PLAYWRIGHT=/path/to/playwright/index.js CHROME=/path/to/chrome).
// One picture for every sharpness a screen can ask for, each drawn at its own size and already leaning (-2 degrees), so that dot
// falls on dot: the small print stays readable, and the ink and the grain are as fine as the screen itself.
import fs from "node:fs"; import path from "node:path"; import sharp from "sharp";
const { default: pw } = await import(process.env.PLAYWRIGHT || "playwright"), SITE = path.resolve(import.meta.dirname, "../site"), svg = fs.readFileSync(`${SITE}/masthead.svg`, "utf8");
const face = (n, f) => `@font-face{font-family:"${n}";src:url(data:font/woff2;base64,${fs.readFileSync(`${SITE}/fonts/${f}.woff2`).toString("base64")})}`;
const SIZES = [[403, 178], [552, 244], [806, 356], [828, 366], [1209, 534]], b = await pw.chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] });
// in winter the ink is as cold as everything else (the same colours winterize() in tools/build.mjs gives the styles)
for (const [name, art] of [["masthead-winter", svg.replaceAll("#15120E", "#141C22").replaceAll("#2A251E", "#232E37")], ["masthead", svg.replace(/<!--snow-->[\s\S]*?<!--\/snow-->/, "")]]) for (const [w, h] of SIZES) {
  const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 }), leaning = art.replace(/viewBox="[^"]*"/, 'viewBox="-24 -32.450 568 250.900" preserveAspectRatio="none"').replace("</defs>", '</defs><g transform="rotate(-2 260 93)">').replace(/<\/svg>\s*$/, "</g></svg>");
  await p.setContent(`<style>${face("Limelight", "limelight")}${face("Old Standard TT", "old-standard-tt-400")}body{margin:0;background:none}svg{display:block;width:${w}px;height:${h}px}</style>${leaning}`);
  await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(300);
  const f = `${SITE}/masthead/${name}-${w}.webp`; fs.mkdirSync(path.dirname(f), { recursive: true });
  await sharp(await p.screenshot({ omitBackground: true })).webp({ quality: 94, alphaQuality: 95, effort: 6 }).toFile(f); console.log(name, w, fs.statSync(f).size); await p.close();
}
await b.close();
