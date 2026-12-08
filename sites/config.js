// Where the price-estimate service lives: the Cloudflare Worker in api/,
// deployed as the Freebuff Sites project "Antique Finder Pricing API".
// The model key (a free Gemini API key) is a secret on that Worker; the browser never sees it.
// Leave endpoint as "" to run the site with the AI estimate switched off.
window.ANTIQUE_AI = {
  endpoint: "https://antique-finder-pricing-api-af4trw-preview.freebuff.site/appraise",
  currency: "USD"
};
