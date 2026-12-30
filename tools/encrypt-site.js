#!/usr/bin/env node
// Bundles sites/ into one self-contained HTML file and encrypts that file with
// pagecrypt (https://github.com/Greenheart/pagecrypt), which derives a key from
// the password with PBKDF2 and seals the page with AES-256-GCM.
//
// pagecrypt only encrypts a single HTML file, so CSS and JS are inlined first.
//
// Usage: SITE_PASSWORD=... node tools/encrypt-site.js [outDir]

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encryptHTML } from "pagecrypt";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const siteDir = path.join(root, "sites");
const outDir = path.resolve(root, process.argv[2] || "dist");
// Normalise the secret so its capitalisation or stray whitespace cannot change
// the key: the page always unlocks with the lowercase password.
const password = (process.env.SITE_PASSWORD || "").trim().toLowerCase();

// pagecrypt recommends at least 2,000,000 iterations for a static page.
const ITERATIONS = 3000000;

if (password.length < 6) {
  console.error("SITE_PASSWORD is missing or shorter than 6 characters. Refusing to build.");
  process.exit(1);
}

function readSiteFile(name) {
  return fs.readFileSync(path.join(siteDir, name), "utf8");
}

function bundleSite() {
  let html = readSiteFile("index.html");

  html = html.replace(
    /<link rel="stylesheet" href="styles\.css">/,
    () => "<style>\n" + readSiteFile("styles.css") + "\n</style>"
  );

  html = html.replace(/<script src="([a-z-]+\.js)"><\/script>/g, function (match, file) {
    const code = readSiteFile(file).replace(/<\/script/gi, "<\\/script");
    return "<script>\n" + code + "\n</script>";
  });

  return html;
}

const plain = bundleSite();
const encrypted = await encryptHTML(plain, password, ITERATIONS);

fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, "index.html");
fs.writeFileSync(outFile, encrypted, "utf8");

console.log("pagecrypt: encrypted " + plain.length + " chars of bundled HTML");
console.log("iterations: " + ITERATIONS);
console.log("wrote " + path.relative(root, outFile) + " (" + encrypted.length + " chars)");
