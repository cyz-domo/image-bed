import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "dist-cf");

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const files = [
  "index.html",
  "app.js",
  "styles.css",
  "favicon.ico",
  "favicon.svg",
  "logo.jpg",
  "version.json",
  "_headers",
];

for (const f of files) {
  const src = path.join(root, f);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(outDir, f));
  }
}

const fontsSrc = path.join(root, "fonts");
if (fs.existsSync(fontsSrc)) {
  fs.cpSync(fontsSrc, path.join(outDir, "fonts"), { recursive: true });
}

console.log("Prepared Cloudflare Workers static assets in dist-cf/");
