// Cloudflare Worker: rough antique price estimation.
// Talks to any OpenAI-compatible chat API. The default is Google's Gemini API,
// whose free tier needs no card; the key lives here as a secret (env.AI_API_KEY,
// or env.OPENAI_API_KEY) and the browser never sees it.
//
// Optional variables: AI_BASE_URL, AI_MODEL_TEXT, AI_MODEL_VISION, CURRENCY.
//
// POST /appraise
//   { mode: "text" | "photo", name, note?, category?, period?, place?, image? }
//   image is a data URL (data:image/jpeg;base64,...) when mode is "photo".
// GET  /health   -> whether a key is configured (no secret echoed).

const MAX_NAME = 160;
const MAX_NOTE = 600;
const MAX_IMAGE_CHARS = 2_000_000;

const SYSTEM_RULES = [
  "You are a US antique dealer who both buys and sells, pricing pieces for second-hand trade.",
  "You answer with JSON only: no prose, no markdown, no code fences.",
  "Rules:",
  "- Give ranges, never single numbers. Every number is in the requested currency, no symbols.",
  "- low and high are what a comparable piece typically COSTS TO BUY: dealer retail or a realistic asking price.",
  "- sellLow and sellHigh are what the owner could realistically GET for it: sellLow is a quick cash sale to a dealer, sellHigh is a patient private sale to a collector.",
  "- sellHigh must never be more than high, and sellLow must never be more than sellHigh.",
  "- Prices are second-hand ballparks, not auction records.",
  "- If the description is vague, use a wide range and set confidence to low.",
  "- Never invent a maker, hallmark, date or provenance that the input does not support.",
  "- If the item cannot be priced at all, still return your best guess with confidence low.",
  "- keywords are three to six short words someone would search to find this piece (type, maker, material, era).",
  "Shape:",
  '{"identified":"short name or null","low":0,"high":0,"sellLow":0,"sellHigh":0,"confidence":"low|medium|high","summary":"one or two sentences","factors":["factor","factor"],"keywords":["oak","clock","1880s"]}'
].join("\n");

const requestLog = new Map();

function corsHeaders(origin) {
  if (!origin) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
    vary: "Origin"
  };
}

function jsonResponse(body, status, origin) {
  const headers = Object.assign(
    { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    corsHeaders(origin)
  );
  return new Response(JSON.stringify(body), { status, headers });
}

// Used when the deployment has no ALLOWED_ORIGINS variable: the published site
// (GitHub Pages) plus the usual local development origins.
const DEFAULT_ALLOWED_ORIGINS = [
  "https://dclindo-pixel.github.io",
  "http://localhost:3000",
  "http://127.0.0.1:3000"
].join(",");

function allowedOrigins(env) {
  return String(env.ALLOWED_ORIGINS || DEFAULT_ALLOWED_ORIGINS)
    .split(",")
    .map(function (value) { return value.trim(); })
    .filter(Boolean);
}

// Defaults point at Gemini's OpenAI-compatible endpoint: a free tier with no
// card, and one multimodal model covers both text and photo requests.
// Swap the base URL and models to use any other OpenAI-compatible free tier.
const DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
const DEFAULT_TEXT_MODEL = "gemini-3.8-flash";
const DEFAULT_VISION_MODEL = "gemini-3.8-flash";

function apiKey(env) {
  return String(env.AI_API_KEY || env.OPENAI_API_KEY || "").trim();
}

function modelFor(env, mode) {
  if (mode === "photo") return env.AI_MODEL_VISION || DEFAULT_VISION_MODEL;
  return env.AI_MODEL_TEXT || DEFAULT_TEXT_MODEL;
}

function baseUrl(env) {
  return String(env.AI_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
}

// Best effort only: memory is per isolate and resets on deploy.
function rateLimited(key) {
  const windowMs = 60 * 60 * 1000;
  const limit = 40;
  const now = Date.now();
  const entry = requestLog.get(key);

  if (!entry || now - entry.start > windowMs) {
    if (requestLog.size > 2000) requestLog.clear();
    requestLog.set(key, { start: now, count: 1 });
    return false;
  }

  entry.count += 1;
  return entry.count > limit;
}

// Identical lookups within half an hour come from memory, which matters because
// free tiers cap requests per day. Per isolate and best effort only.
const ESTIMATE_CACHE = new Map();
const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX = 40;

function fingerprint(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) | 0;
  }
  return hash.toString(36);
}

function cacheKey(mode, name, note, image) {
  return mode + "|" + name + "|" + note + "|" + (image ? fingerprint(image) : "-");
}

function cacheGet(key) {
  const hit = ESTIMATE_CACHE.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    ESTIMATE_CACHE.delete(key);
    return null;
  }
  return hit.estimate;
}

function cacheSet(key, estimate) {
  if (ESTIMATE_CACHE.size >= CACHE_MAX) {
    const oldest = ESTIMATE_CACHE.keys().next().value;
    if (oldest !== undefined) ESTIMATE_CACHE.delete(oldest);
  }
  ESTIMATE_CACHE.set(key, { at: Date.now(), estimate: estimate });
}

function cleanText(value, max) {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function buildPrompt(env, input) {
  const currency = env.CURRENCY || "USD";
  const lines = [
    "Identify this piece and price it in " + currency + ".",
    "Give both what it costs to buy and what its owner could sell it for.",
    "Item: " + input.name
  ];

  if (input.category) lines.push("Category: " + input.category);
  if (input.period) lines.push("Period as described: " + input.period);
  if (input.place) lines.push("Where it was seen: " + input.place);
  if (input.note) lines.push("Owner notes: " + input.note);

  if (input.mode === "photo") {
    lines.push("A photo is attached. Identify it only as far as the photo actually supports.");
  } else {
    lines.push("No photo: judge from the description alone and say so if that is thin.");
  }

  return lines.join("\n");
}

function modelRequest(env, mode, userContent) {
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + apiKey(env)
    },
    body: JSON.stringify({
      model: modelFor(env, mode),
      temperature: 0.2,
      messages: [
        { role: "system", content: SYSTEM_RULES },
        { role: "user", content: userContent }
      ]
    })
  };
}

async function callModel(env, mode, userContent) {
  const url = baseUrl(env) + "/chat/completions";
  let response = await fetch(url, modelRequest(env, mode, userContent));

  // Free tiers answer 5xx under load ("high demand"); one quiet retry usually clears it.
  if (response.status >= 500) {
    await new Promise(function (resolve) { setTimeout(resolve, 600); });
    response = await fetch(url, modelRequest(env, mode, userContent));
  }

  return { response: response, raw: await response.text() };
}

function extractJson(text) {
  if (!text) return null;
  const cleaned = String(text).trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch (error) {
    return null;
  }
}

function normalise(raw, currency) {
  if (!raw) return null;

  let low = Number(raw.low);
  let high = Number(raw.high);
  if (!isFinite(low) || !isFinite(high) || low < 0 || high < 0) return null;
  if (high < low) {
    const swap = low;
    low = high;
    high = swap;
  }

  const confidence = ["low", "medium", "high"].indexOf(raw.confidence) === -1 ? "low" : raw.confidence;

  // Older prompts (and a model that ignores the shape) may only give the buy
  // range; fall back to it so the sell line still shows something truthful.
  let sellLow = Number(raw.sellLow);
  let sellHigh = Number(raw.sellHigh);

  if (!isFinite(sellLow) || !isFinite(sellHigh) || sellLow < 0 || sellHigh < 0) {
    sellLow = low;
    sellHigh = high;
  }
  if (sellHigh < sellLow) {
    const swap = sellLow;
    sellLow = sellHigh;
    sellHigh = swap;
  }

  sellHigh = Math.min(sellHigh, high);
  sellLow = Math.min(sellLow, sellHigh);

  const keywords = Array.isArray(raw.keywords)
    ? raw.keywords
        .map(function (item) { return String(item).trim().slice(0, 40); })
        .filter(function (item) { return item !== ""; })
        .slice(0, 6)
    : [];

  return {
    identified: typeof raw.identified === "string" ? raw.identified.slice(0, 120) : null,
    low: Math.round(low),
    high: Math.round(high),
    sellLow: Math.round(sellLow),
    sellHigh: Math.round(sellHigh),
    currency: currency,
    confidence: confidence,
    summary: typeof raw.summary === "string" ? raw.summary.slice(0, 400) : "",
    factors: Array.isArray(raw.factors)
      ? raw.factors.slice(0, 4).map(function (item) { return String(item).slice(0, 120); })
      : [],
    keywords: keywords
  };
}

function contentOf(payload) {
  const message = payload && payload.choices && payload.choices[0] && payload.choices[0].message;
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  if (Array.isArray(message.content)) {
    return message.content.map(function (part) { return part && part.text ? part.text : ""; }).join("");
  }
  return "";
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allow = allowedOrigins(env).indexOf(origin) !== -1 ? origin : "";
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(allow) });
    }

    if (url.pathname === "/health") {
      let provider = baseUrl(env);
      try {
        provider = new URL(provider).host;
      } catch (error) {
        provider = baseUrl(env);
      }

      return jsonResponse(
        {
          ok: true,
          configured: Boolean(apiKey(env)),
          provider: provider,
          currency: env.CURRENCY || "USD",
          textModel: modelFor(env, "text"),
          photoModel: modelFor(env, "photo")
        },
        200,
        allow
      );
    }

    if (url.pathname !== "/appraise") {
      return jsonResponse({ error: "not_found" }, 404, allow);
    }

    if (request.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed" }, 405, allow);
    }

    if (origin && !allow) {
      return jsonResponse({ error: "origin_not_allowed" }, 403, "");
    }

    if (!apiKey(env)) {
      return jsonResponse(
        {
          error: "not_configured",
          message: "The pricing service has no model key yet. Add a free key as AI_API_KEY in this deployment's secrets."
        },
        503,
        allow
      );
    }

    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    if (rateLimited(ip)) {
      return jsonResponse({ error: "rate_limited", message: "Too many estimates from this connection. Try again later." }, 429, allow);
    }

    let body;
    try {
      body = await request.json();
    } catch (error) {
      return jsonResponse({ error: "bad_json" }, 400, allow);
    }

    const mode = body && body.mode === "photo" ? "photo" : "text";
    const name = cleanText(body && body.name, MAX_NAME);
    const note = cleanText(body && body.note, MAX_NOTE);
    const image = typeof (body && body.image) === "string" ? body.image : "";

    if (!name && !image) {
      return jsonResponse({ error: "missing_item", message: "Give the piece a name or attach a photo." }, 400, allow);
    }

    if (mode === "photo" && !/^data:image\/(png|jpe?g|webp);base64,/i.test(image)) {
      return jsonResponse({ error: "bad_image", message: "The photo must be a PNG, JPEG or WebP data URL." }, 400, allow);
    }

    if (image.length > MAX_IMAGE_CHARS) {
      return jsonResponse({ error: "image_too_large", message: "That photo is too large to send. Try a smaller one." }, 413, allow);
    }

    const input = {
      mode: mode,
      name: name || "Unnamed antique",
      note: note,
      category: cleanText(body.category, 60),
      period: cleanText(body.period, 60),
      place: cleanText(body.place, 80)
    };

    const currency = env.CURRENCY || "USD";
    const prompt = buildPrompt(env, input);

    const key = cacheKey(mode, input.name, note, image);
    const cached = cacheGet(key);

    if (cached) {
      return jsonResponse(
        { ok: true, estimate: cached, model: modelFor(env, mode), mode: mode, cached: true },
        200,
        allow
      );
    }

    const userContent = mode === "photo"
      ? [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: image } }
        ]
      : prompt;

    const result = await callModel(env, mode, userContent);
    const upstream = result.response;
    const raw = result.raw;

    if (!upstream.ok) {
      // Free tiers answer 429 when their daily or per-minute quota runs out, so
      // say that plainly instead of leaking a provider error body.
      if (upstream.status === 429) {
        return jsonResponse(
          {
            error: "rate_limited",
            status: 429,
            message: "The free model quota is used up for now. Wait a minute and try again."
          },
          429,
          allow
        );
      }

      if (upstream.status >= 500) {
        return jsonResponse(
          {
            error: "model_busy",
            status: upstream.status,
            message: "The free model is busy right now. Try again in a moment."
          },
          502,
          allow
        );
      }

      return jsonResponse(
        {
          error: "upstream_error",
          status: upstream.status,
          message: "The model service refused the request. " + raw.slice(0, 240)
        },
        502,
        allow
      );
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      return jsonResponse({ error: "upstream_not_json", message: raw.slice(0, 240) }, 502, allow);
    }

    const estimate = normalise(extractJson(contentOf(parsed)), currency);

    if (!estimate) {
      return jsonResponse(
        {
          error: "unreadable_answer",
          message: "The model did not return a usable price range.",
          raw: contentOf(parsed).slice(0, 240)
        },
        502,
        allow
      );
    }

    cacheSet(key, estimate);

    return jsonResponse(
      {
        ok: true,
        estimate: estimate,
        model: modelFor(env, mode),
        mode: mode
      },
      200,
      allow
    );
  }
};
