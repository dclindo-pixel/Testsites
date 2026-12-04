// Cloudflare Worker: rough antique price estimation.
// The model key lives here as a secret (env.OPENAI_API_KEY); the browser never sees it.
//
// POST /appraise
//   { mode: "text" | "photo", name, note?, category?, period?, place?, image? }
//   image is a data URL (data:image/jpeg;base64,...) when mode is "photo".
// GET  /health   -> whether a key is configured (no secret echoed).

const MAX_NAME = 160;
const MAX_NOTE = 600;
const MAX_IMAGE_CHARS = 2_000_000;

const SYSTEM_RULES = [
  "You are a UK antique dealer estimating what a piece would realistically fetch in a second-hand sale.",
  "You answer with JSON only: no prose, no markdown, no code fences.",
  "Rules:",
  "- Give a range, never a single number. low and high are numbers in the requested currency, no symbols.",
  "- Prices are second-hand retail/private-sale ballparks, not auction records.",
  "- If the description is vague, use a wide range and set confidence to low.",
  "- Never invent a maker, hallmark, date or provenance that the input does not support.",
  "- If the item cannot be priced at all, still return your best guess with confidence low.",
  "Shape:",
  '{"identified":"short name or null","low":0,"high":0,"confidence":"low|medium|high","summary":"one or two sentences","factors":["factor","factor"]}'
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

function allowedOrigins(env) {
  return String(env.ALLOWED_ORIGINS || "https://dclindo-pixel.github.io")
    .split(",")
    .map(function (value) { return value.trim(); })
    .filter(Boolean);
}

function modelFor(env, mode) {
  if (mode === "photo") return env.AI_MODEL_VISION || "qwen3-vl-8b-instruct";
  return env.AI_MODEL_TEXT || "gpt-4o-mini";
}

function baseUrl(env) {
  return String(env.AI_BASE_URL || "https://freebuff.com/api/v1/paid").replace(/\/+$/, "");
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

function cleanText(value, max) {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function buildPrompt(env, input) {
  const currency = env.CURRENCY || "GBP";
  const lines = ["Estimate this piece in " + currency + ".", "Item: " + input.name];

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

  return {
    identified: typeof raw.identified === "string" ? raw.identified.slice(0, 120) : null,
    low: Math.round(low),
    high: Math.round(high),
    currency: currency,
    confidence: confidence,
    summary: typeof raw.summary === "string" ? raw.summary.slice(0, 400) : "",
    factors: Array.isArray(raw.factors)
      ? raw.factors.slice(0, 4).map(function (item) { return String(item).slice(0, 120); })
      : []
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
      return jsonResponse(
        {
          ok: true,
          configured: Boolean(env.OPENAI_API_KEY),
          currency: env.CURRENCY || "GBP",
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

    if (!env.OPENAI_API_KEY) {
      return jsonResponse(
        {
          error: "not_configured",
          message: "The pricing service has no model key set yet. Add OPENAI_API_KEY to this deployment's secrets."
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

    const currency = env.CURRENCY || "GBP";
    const prompt = buildPrompt(env, input);

    const userContent = mode === "photo"
      ? [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: image } }
        ]
      : prompt;

    const upstream = await fetch(baseUrl(env) + "/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + env.OPENAI_API_KEY
      },
      body: JSON.stringify({
        model: modelFor(env, mode),
        temperature: 0.2,
        messages: [
          { role: "system", content: SYSTEM_RULES },
          { role: "user", content: userContent }
        ]
      })
    });

    const raw = await upstream.text();

    if (!upstream.ok) {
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
