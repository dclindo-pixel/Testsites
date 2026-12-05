(function () {
  "use strict";

  var antiques = Array.isArray(window.ANTIQUES) ? window.ANTIQUES : [];

  var searchInput = document.getElementById("search");
  var categorySelect = document.getElementById("category");
  var resultsList = document.getElementById("results");
  var countEl = document.getElementById("count");
  var emptyEl = document.getElementById("empty");
  var mapEl = document.getElementById("map");

  var map = L.map(mapEl, { scrollWheelZoom: true, worldCopyJump: true }).setView([32, 8], 2);

  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(map);

  var pins = new Map();
  var cards = new Map();
  var lastFrame = "";

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, function (character) {
      var replacements = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
      return replacements[character];
    });
  }

  function popupMarkup(item) {
    return '<div class="popup">' +
      '<p class="popup-name">' + escapeHtml(item.name) + "</p>" +
      '<p class="popup-meta">' + escapeHtml(item.period) + " &middot; " + escapeHtml(item.category) + "</p>" +
      '<p class="popup-place">' + escapeHtml(item.place) + "</p>" +
      '<p class="popup-price">' + escapeHtml(item.price) + "</p>" +
      "</div>";
  }

  antiques.forEach(function (item) {
    var pin = L.marker([item.lat, item.lng], { title: item.name, keyboard: true });
    pin.bindPopup(popupMarkup(item), { closeButton: true, autoPanPadding: [28, 28] });
    pin.on("click", function () {
      setActive(item.id, { scrollCard: true });
    });
    pins.set(item.id, pin);
  });

  (function buildCategories() {
    var seen = [];
    antiques.forEach(function (item) {
      if (seen.indexOf(item.category) === -1) seen.push(item.category);
    });
    seen.sort();

    var all = document.createElement("option");
    all.value = "all";
    all.textContent = "All categories";
    categorySelect.appendChild(all);

    seen.forEach(function (name) {
      var option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      categorySelect.appendChild(option);
    });
  })();

  function currentMatches() {
    var term = searchInput.value.trim().toLowerCase();
    var category = categorySelect.value;

    return antiques.filter(function (item) {
      if (category !== "all" && item.category !== category) return false;
      if (!term) return true;

      var haystack = [item.name, item.category, item.period, item.place, item.blurb]
        .join(" ")
        .toLowerCase();

      return haystack.indexOf(term) !== -1;
    });
  }

  function buildCard(item) {
    var card = document.createElement("li");
    card.className = "card";
    card.dataset.id = String(item.id);
    card.innerHTML =
      '<div class="card-top">' +
        '<h3 class="card-name">' + escapeHtml(item.name) + "</h3>" +
        '<p class="card-price">' + escapeHtml(item.price) + "</p>" +
      "</div>" +
      '<p class="card-meta">' + escapeHtml(item.category) + " &middot; " + escapeHtml(item.period) + "</p>" +
      '<p class="card-blurb">' + escapeHtml(item.blurb) + "</p>" +
      '<div class="card-bottom">' +
        '<p class="card-place">' + escapeHtml(item.place) + "</p>" +
        '<button class="locate" type="button">Show on map</button>' +
      "</div>";
    return card;
  }

  function frameMap(items) {
    var signature = items.map(function (item) { return item.id; }).join("-");
    if (signature === lastFrame) return;
    lastFrame = signature;

    if (items.length === 1) {
      map.setView([items[0].lat, items[0].lng], 6);
      return;
    }

    var bounds = L.latLngBounds(items.map(function (item) {
      return [item.lat, item.lng];
    }));
    map.fitBounds(bounds, { padding: [36, 36], maxZoom: 6 });
  }

  function setActive(id, options) {
    var settings = options || {};
    var item = antiques.filter(function (entry) { return entry.id === id; })[0];
    if (!item) return;

    cards.forEach(function (node) { node.classList.remove("is-active"); });

    var card = cards.get(id);
    if (card) {
      card.classList.add("is-active");
      if (settings.scrollCard) card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }

    var pin = pins.get(id);
    if (pin && map.hasLayer(pin)) {
      map.flyTo([item.lat, item.lng], Math.max(map.getZoom(), 11), { duration: 0.8 });
      pin.openPopup();
    }

    if (settings.scrollMap && window.matchMedia("(max-width: 900px)").matches) {
      mapEl.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  function render() {
    var matches = currentMatches();

    resultsList.textContent = "";
    cards.clear();
    matches.forEach(function (item) {
      var card = buildCard(item);
      cards.set(item.id, card);
      resultsList.appendChild(card);
    });

    var wanted = {};
    matches.forEach(function (item) { wanted[item.id] = true; });

    antiques.forEach(function (item) {
      var pin = pins.get(item.id);
      if (!pin) return;
      if (wanted[item.id]) {
        if (!map.hasLayer(pin)) pin.addTo(map);
      } else if (map.hasLayer(pin)) {
        map.removeLayer(pin);
      }
    });

    countEl.textContent = matches.length === 1 ? "1 piece" : matches.length + " pieces";
    emptyEl.hidden = matches.length > 0;

    if (matches.length) {
      frameMap(matches);
    } else {
      lastFrame = "";
      map.setView([32, 8], 2);
    }
  }

  resultsList.addEventListener("click", function (event) {
    var card = event.target.closest(".card");
    if (!card) return;
    setActive(Number(card.dataset.id), { scrollMap: true });
  });

  searchInput.addEventListener("input", render);
  categorySelect.addEventListener("change", render);

  // ---------- price check for anything typed ----------

  var ai = window.AntiqueAI;
  var priceBtn = document.getElementById("priceCheckBtn");
  var priceStatus = document.getElementById("priceCheckStatus");
  var priceOut = document.getElementById("priceCheckOut");

  function priceTerm() {
    var typed = searchInput.value.trim();
    if (typed) return typed;
    if (categorySelect.value !== "all") return categorySelect.value;
    return "";
  }

  function setPriceStatus(message, warn) {
    priceStatus.textContent = message || "";
    priceStatus.classList.toggle("feedback--warn", Boolean(warn));
  }

  function checkPrice() {
    var term = priceTerm();

    if (!term) {
      setPriceStatus("Type what the piece is, then ask for a price.", true);
      searchInput.focus();
      return;
    }

    if (!ai || !ai.ready()) {
      setPriceStatus("The pricing service is not connected yet. Set its address in config.js.", true);
      return;
    }

    priceBtn.disabled = true;
    priceOut.hidden = true;
    setPriceStatus("Looking up “" + term + "”…", false);

    ai.appraise({ mode: "text", name: term }).then(function (estimate) {
      priceOut.textContent = "";
      priceOut.appendChild(ai.estimateCard(estimate, {
        nameForLinks: estimate.identified || term
      }));
      priceOut.hidden = false;
      setPriceStatus("", false);
    }).catch(function (error) {
      setPriceStatus(ai.friendly(error), true);
    }).then(function () {
      priceBtn.disabled = false;
    });
  }

  priceBtn.addEventListener("click", checkPrice);

  searchInput.addEventListener("keydown", function (event) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    checkPrice();
  });

  // ---------- sidebar sections ----------

  var TAB_VIEWS = {
    catalogue: "view-catalogue",
    add: "view-add",
    photo: "view-photo"
  };

  function showTab(name) {
    Object.keys(TAB_VIEWS).forEach(function (key) {
      var active = key === name;
      var view = document.getElementById(TAB_VIEWS[key]);
      var tab = document.getElementById("tab-" + key);

      if (view) view.hidden = !active;

      if (tab) {
        tab.classList.toggle("is-active", active);
        if (active) {
          tab.setAttribute("aria-current", "true");
        } else {
          tab.removeAttribute("aria-current");
        }
      }
    });

    if (name === "catalogue") {
      window.requestAnimationFrame(function () {
        map.invalidateSize();
        lastFrame = "";
        frameMap(currentMatches());
      });
    }
  }

  Object.keys(TAB_VIEWS).forEach(function (key) {
    var tab = document.getElementById("tab-" + key);
    if (tab) tab.addEventListener("click", function () { showTab(key); });
  });

  var catalogueCount = document.getElementById("tabCountCatalogue");
  if (catalogueCount) catalogueCount.textContent = String(antiques.length);

  window.AntiqueFinder = {
    showTab: showTab,
    escapeHtml: escapeHtml,
    focusItem: function (id) {
      showTab("catalogue");
      window.requestAnimationFrame(function () {
        setActive(id, { scrollCard: true });
      });
    }
  };

  render();

  window.addEventListener("load", function () {
    map.invalidateSize();
    lastFrame = "";
    render();
  });
})();
