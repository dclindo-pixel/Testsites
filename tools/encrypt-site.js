#!/usr/bin/env node
// Bundles sites/ into one self-contained HTML file, encrypts it with AES-256-GCM
// and writes a password screen that decrypts it in the browser.
//
// Usage: SITE_PASSWORD=... node tools/encrypt-site.js [outDir]
//
// The key is derived from the password with PBKDF2-SHA256. The salt, IV and
// ciphertext are public; without the password the content cannot be read.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const root = path.resolve(__dirname, "..");
const siteDir = path.join(root, "sites");
const outDir = path.resolve(root, process.argv[2] || "dist");
const password = process.env.SITE_PASSWORD || "";

const ITERATIONS = 250000;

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

function encrypt(plain) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(password, salt, ITERATIONS, 32, "sha256");

  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const sealed = Buffer.concat([body, cipher.getAuthTag()]);

  return {
    v: 1,
    kdf: "PBKDF2-SHA256",
    cipher: "AES-256-GCM",
    iterations: ITERATIONS,
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    data: sealed.toString("base64")
  };
}

const LOCK_PAGE = function (bundleJson) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Locked</title>
<meta name="robots" content="noindex">
<style>
  :root {
    --paper: #f7f1e7;
    --panel: #fffdf8;
    --ink: #2b2320;
    --ink-soft: #5f544c;
    --muted: #857a70;
    --rule: #e2d7c6;
    --accent: #7c3a2d;
    --accent-ink: #fffaf4;
    --danger: #9b2c2c;
  }
  *, *::before, *::after { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 1.5rem;
    background: radial-gradient(120% 140% at 0% 0%, #fdf8ee 0%, var(--paper) 62%);
    color: var(--ink);
    font-family: "Segoe UI", system-ui, -apple-system, Helvetica, Arial, sans-serif;
    line-height: 1.55;
  }
  .lock {
    width: min(24rem, 100%);
    padding: 1.75rem 1.6rem;
    background: var(--panel);
    border: 1px solid var(--rule);
    border-radius: 14px;
    box-shadow: 0 1px 2px rgba(43, 35, 32, .06), 0 12px 30px -16px rgba(43, 35, 32, .4);
  }
  .eyebrow {
    margin: 0 0 .5rem;
    font-size: .7rem;
    letter-spacing: .18em;
    text-transform: uppercase;
    color: var(--accent);
  }
  h1 {
    margin: 0 0 .4rem;
    font-family: Georgia, "Iowan Old Style", "Times New Roman", serif;
    font-size: 1.6rem;
    line-height: 1.15;
  }
  p.lede { margin: 0 0 1.2rem; font-size: .9rem; color: var(--ink-soft); }
  label { display: block; font-size: .72rem; font-weight: 700; letter-spacing: .1em; text-transform: uppercase; color: var(--muted); margin-bottom: .35rem; }
  input {
    width: 100%;
    padding: .65rem .8rem;
    font: inherit;
    font-size: .95rem;
    color: var(--ink);
    background: #fff;
    border: 1px solid var(--rule);
    border-radius: 10px;
  }
  input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  button {
    width: 100%;
    margin-top: .8rem;
    padding: .62rem 1rem;
    font: inherit;
    font-size: .82rem;
    font-weight: 700;
    letter-spacing: .06em;
    text-transform: uppercase;
    color: var(--accent-ink);
    background: var(--accent);
    border: 1px solid var(--accent);
    border-radius: 10px;
    cursor: pointer;
  }
  button[disabled] { opacity: .6; cursor: default; }
  .error { min-height: 1.2rem; margin: .8rem 0 0; font-size: .85rem; color: var(--danger); }
  .fine { margin: .9rem 0 0; font-size: .76rem; color: var(--muted); }
</style>
</head>
<body>
  <form class="lock" id="lockForm" autocomplete="off">
    <p class="eyebrow">Private</p>
    <h1>This page is locked</h1>
    <p class="lede">Enter the password to decrypt it in your browser.</p>
    <label for="passphrase">Password</label>
    <input id="passphrase" name="passphrase" type="password" autocomplete="current-password" required autofocus>
    <button id="unlockBtn" type="submit">Unlock</button>
    <p class="error" id="lockError" role="status" aria-live="polite"></p>
    <p class="fine">Nothing is sent anywhere. The page is encrypted with AES-256 and only your password can open it.</p>
  </form>

  <script id="payload" type="application/json">${bundleJson}</script>
  <script>
  (function () {
    "use strict";

    var form = document.getElementById("lockForm");
    var field = document.getElementById("passphrase");
    var button = document.getElementById("unlockBtn");
    var errorEl = document.getElementById("lockError");

    function decodeBase64(value) {
      var binary = atob(value);
      var bytes = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return bytes;
    }

    function fail(message) {
      errorEl.textContent = message;
      button.disabled = false;
      button.textContent = "Unlock";
      field.select();
    }

    async function unlock(password, bundle) {
      var encoder = new TextEncoder();
      var material = await crypto.subtle.importKey(
        "raw", encoder.encode(password), "PBKDF2", false, ["deriveKey"]
      );
      var key = await crypto.subtle.deriveKey(
        { name: "PBKDF2", salt: decodeBase64(bundle.salt), iterations: bundle.iterations, hash: "SHA-256" },
        material,
        { name: "AES-GCM", length: 256 },
        false,
        ["decrypt"]
      );
      var plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: decodeBase64(bundle.iv) },
        key,
        decodeBase64(bundle.data)
      );
      return new TextDecoder().decode(plain);
    }

    form.addEventListener("submit", function (event) {
      event.preventDefault();

      if (!window.crypto || !window.crypto.subtle) {
        fail("This browser cannot decrypt on an insecure page. Open the site over https.");
        return;
      }

      var password = field.value;
      if (!password) {
        fail("Type the password.");
        return;
      }

      var bundle;
      try {
        bundle = JSON.parse(document.getElementById("payload").textContent);
      } catch (error) {
        fail("The encrypted payload is damaged.");
        return;
      }

      button.disabled = true;
      button.textContent = "Decrypting…";
      errorEl.textContent = "";

      unlock(password, bundle).then(function (html) {
        document.open();
        document.write(html);
        document.close();
      }).catch(function () {
        fail("That password does not open this page.");
      });
    });
  })();
  </script>
</body>
</html>`;
};

const plain = bundleSite();
const bundle = encrypt(plain);

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "index.html"), LOCK_PAGE(JSON.stringify(bundle)), "utf8");

const encryptedBytes = Buffer.from(bundle.data, "base64").length;
console.log("bundled plaintext: " + plain.length + " chars");
console.log("encrypted payload: " + encryptedBytes + " bytes");
console.log("iterations: " + ITERATIONS);
console.log("wrote " + path.relative(root, path.join(outDir, "index.html")));
