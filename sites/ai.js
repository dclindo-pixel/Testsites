(function () {
  "use strict";

  var config = window.ANTIQUE_AI || {};
  var currency = config.currency || "GBP";

  function endpoint() {
    return typeof config.endpoint === "string" ? config.endpoint.trim() : "";
  }

  function ready() {
    return endpoint() !== "";
  }

  function money(value) {
    if (typeof value !== "number" || !isFinite(value)) return "—";
    try {
      return new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: currency,
        maximumFractionDigits: 0
      }).format(value);
    } catch (error) {
      return value.toFixed(0);
    }
  }

  function friendly(error) {
    var code = error && error.code;
    if (code === "not_configured") {
      // The worker says exactly which setting is missing; show that rather than
      // a generic line, so a missing key is obvious from the page itself.
      return (error && error.message) ||
        "Pricing is not switched on yet — the service needs its free model key.";
    }
    if (code === "model_busy") {
      return "The free model is busy right now. Try again in a moment.";
    }
    if (code === "rate_limited") {
      return "The free model allowance is used up for the moment. Wait a minute and try again.";
    }
    if (code === "image_too_large") {
      return "That photo is too big to send. Try one under about 1.5 MB.";
    }
    if (code === "missing_item") {
      return "Add a name or a photo first.";
    }
    if (code === "origin_not_allowed") {
      return "This page is not allowed to use the pricing service.";
    }
    return (error && error.message) || "The estimate could not be fetched.";
  }

  function appraise(payload) {
    if (!ready()) {
      var missing = new Error("The pricing service is not connected.");
      missing.code = "not_configured";
      return Promise.reject(missing);
    }

    return fetch(endpoint(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (!response.ok || !data || !data.estimate) {
          var failure = new Error(
            (data && (data.message || data.error)) || "Request failed (" + response.status + ")"
          );
          failure.code = (data && data.error) || String(response.status);
          throw failure;
        }
        return data.estimate;
      });
    });
  }

  function soldPricesUrl(name) {
    return "https://www.ebay.co.uk/sch/i.html?_nkw=" +
      encodeURIComponent(name || "antique") +
      "&LH_Sold=1&LH_Complete=1";
  }

  function sellValues(estimate) {
    return {
      low: typeof estimate.sellLow === "number" ? estimate.sellLow : estimate.low,
      high: typeof estimate.sellHigh === "number" ? estimate.sellHigh : estimate.high
    };
  }

  function estimateCard(estimate, options) {
    var settings = options || {};
    var card = document.createElement("div");
    card.className = "estimate-card";

    var buyLabel = document.createElement("p");
    buyLabel.className = "estimate-label";
    buyLabel.textContent = "Costs about";
    card.appendChild(buyLabel);

    var range = document.createElement("p");
    range.className = "estimate-range";
    range.textContent = money(estimate.low) + " – " + money(estimate.high);
    card.appendChild(range);

    var sell = sellValues(estimate);
    if (typeof sell.low === "number" && typeof sell.high === "number") {
      var sellLine = document.createElement("p");
      sellLine.className = "estimate-sell";

      var sellLead = document.createElement("span");
      sellLead.textContent = "You could sell it for ";
      sellLine.appendChild(sellLead);

      var sellAmount = document.createElement("strong");
      sellAmount.textContent = money(sell.low) + " – " + money(sell.high);
      sellLine.appendChild(sellAmount);

      var sellNote = document.createElement("span");
      sellNote.className = "estimate-sell-note";
      sellNote.textContent = "low end: quick sale to a dealer · high end: patient sale to a collector";
      sellLine.appendChild(sellNote);

      card.appendChild(sellLine);
    }

    var meta = document.createElement("p");
    meta.className = "estimate-meta";
    meta.textContent = "AI guess · " + estimate.confidence + " confidence" +
      (estimate.identified ? " · seen as: " + estimate.identified : "");
    card.appendChild(meta);

    if (estimate.summary) {
      var summary = document.createElement("p");
      summary.className = "estimate-summary";
      summary.textContent = estimate.summary;
      card.appendChild(summary);
    }

    if (estimate.factors && estimate.factors.length) {
      var list = document.createElement("ul");
      list.className = "estimate-factors";
      estimate.factors.forEach(function (factor) {
        var item = document.createElement("li");
        item.textContent = factor;
        list.appendChild(item);
      });
      card.appendChild(list);
    }

    if (settings.nameForLinks) {
      var links = document.createElement("p");
      links.className = "estimate-links";
      var anchor = document.createElement("a");
      anchor.href = soldPricesUrl(settings.nameForLinks);
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      anchor.textContent = "Check real sold prices on eBay →";
      links.appendChild(anchor);
      card.appendChild(links);
    }

    return card;
  }

  window.AntiqueAI = {
    appraise: appraise,
    ready: ready,
    money: money,
    friendly: friendly,
    estimateCard: estimateCard
  };
})();
