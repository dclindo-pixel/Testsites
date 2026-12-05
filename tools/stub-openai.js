// Local stand-in for the model API, so the worker's parsing and error handling
// can be exercised without a real key. Not part of the deployed site.
import http from "node:http";

let seen = 0;

const server = http.createServer(function (req, res) {
  seen += 1;
  console.log("stub request " + req.method + " " + req.url);

  // STUB_503_FIRST=1 fails the first call the way a loaded free tier does.
  if (process.env.STUB_503_FIRST && seen === 1) {
    res.writeHead(503, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "This model is currently experiencing high demand." } }));
    return;
  }

  // STUB_429=1 mimics a free tier that has run out of quota.
  if (process.env.STUB_429) {
    res.writeHead(429, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "quota exceeded" } }));
    return;
  }

  if (req.method !== "POST") {
    res.writeHead(405, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "method_not_allowed" }));
    return;
  }

  let body = "";
  req.on("data", function (chunk) { body += chunk; });
  req.on("end", function () {
    let payload = {};
    try {
      payload = JSON.parse(body);
    } catch (error) {
      payload = {};
    }

    const userMessage = payload.messages && payload.messages[1];
    const content = userMessage && userMessage.content;
    const hasImage = Array.isArray(content) && content.some(function (part) {
      return part && part.type === "image_url";
    });

    const answer = {
      identified: hasImage ? "Victorian writing slope" : "Described piece",
      low: 140,
      high: 380,
      sellLow: 90,
      sellHigh: 240,
      confidence: "medium",
      summary: "Stub reply. image=" + String(hasImage) + " model=" + String(payload.model || "none"),
      factors: ["stub factor one", "stub factor two"],
      keywords: ["writing slope", "walnut", "victorian"]
    };

    // STUB_NO_SELL=1 exercises the worker's fallback for a model that only
    // answers with the buy range.
    if (process.env.STUB_NO_SELL) {
      delete answer.sellLow;
      delete answer.sellHigh;
      delete answer.keywords;
    }

    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      choices: [{ message: { role: "assistant", content: "```json\n" + JSON.stringify(answer) + "\n```" } }]
    }));
  });
});

const port = Number(process.env.STUB_PORT || 8790);

server.listen(port, "127.0.0.1", function () {
  console.log("stub model API on http://127.0.0.1:" + port);
});
