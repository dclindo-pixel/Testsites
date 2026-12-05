(function () {
  "use strict";

  var antiques = Array.isArray(window.ANTIQUES) ? window.ANTIQUES : [];
  var escapeHtml = window.AntiqueFinder.escapeHtml;
  var ai = window.AntiqueAI;

  var zone = document.getElementById("dropZone");
  var fileInput = document.getElementById("fileInput");
  var preview = document.getElementById("photoPreview");
  var resultEl = document.getElementById("photoResult");
  var factsEl = document.getElementById("photoFacts");
  var paletteEl = document.getElementById("palette");
  var chipsEl = document.getElementById("photoChips");
  var errorEl = document.getElementById("photoError");
  var queryInput = document.getElementById("photoQuery");
  var matchesEl = document.getElementById("photoMatches");
  var hintEl = document.getElementById("photoHint");

  var estimateBtn = document.getElementById("photoEstimateBtn");
  var estimateStatus = document.getElementById("photoEstimateStatus");
  var estimateOut = document.getElementById("photoEstimateOut");

  var objectUrl = null;
  var currentName = "";

  // ---------- reading the picture ----------

  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  }

  function colourName(rgb) {
    var max = Math.max(rgb.r, rgb.g, rgb.b);
    var min = Math.min(rgb.r, rgb.g, rgb.b);
    var lightness = (max + min) / 2 / 255;
    var spread = max - min;

    if (spread < 26) {
      if (lightness > 0.82) return "white";
      if (lightness < 0.2) return "black";
      return "grey";
    }

    var hue;
    if (max === rgb.r) {
      hue = 60 * (((rgb.g - rgb.b) / spread) % 6);
    } else if (max === rgb.g) {
      hue = 60 * ((rgb.b - rgb.r) / spread + 2);
    } else {
      hue = 60 * ((rgb.r - rgb.g) / spread + 4);
    }
    if (hue < 0) hue += 360;

    if (hue < 15 || hue >= 345) return "red";
    if (hue < 40) return lightness < 0.45 ? "brown" : "orange";
    if (hue < 65) return "yellow";
    if (hue < 150) return "green";
    if (hue < 190) return "teal";
    if (hue < 255) return "blue";
    if (hue < 300) return "violet";
    return "pink";
  }

  function paletteFrom(image) {
    var size = 48;
    var canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;

    var context = canvas.getContext("2d");
    if (!context) return null;

    context.drawImage(image, 0, 0, size, size);
    var data = context.getImageData(0, 0, size, size).data;

    var buckets = {};
    var counted = 0;
    var luminance = 0;

    for (var index = 0; index < data.length; index += 4) {
      var r = data[index];
      var g = data[index + 1];
      var b = data[index + 2];
      var alpha = data[index + 3];
      if (alpha < 32) continue;

      var key = Math.round(r / 32) + "-" + Math.round(g / 32) + "-" + Math.round(b / 32);
      if (!buckets[key]) buckets[key] = { r: 0, g: 0, b: 0, n: 0 };
      buckets[key].r += r;
      buckets[key].g += g;
      buckets[key].b += b;
      buckets[key].n += 1;

      luminance += 0.2126 * r + 0.7152 * g + 0.0722 * b;
      counted += 1;
    }

    if (!counted) return null;

    var colours = Object.keys(buckets).map(function (key) {
      var bucket = buckets[key];
      return {
        r: Math.round(bucket.r / bucket.n),
        g: Math.round(bucket.g / bucket.n),
        b: Math.round(bucket.b / bucket.n),
        share: bucket.n / counted
      };
    }).sort(function (a, b) {
      return b.share - a.share;
    }).slice(0, 5);

    return {
      colours: colours,
      brightness: luminance / counted / 255
    };
  }

  function hexOf(rgb) {
    function part(value) {
      var hex = Math.max(0, Math.min(255, value)).toString(16);
      return hex.length === 1 ? "0" + hex : hex;
    }
    return "#" + part(rgb.r) + part(rgb.g) + part(rgb.b);
  }

  function setError(message) {
    errorEl.textContent = message || "";
  }

  function addFact(label, value) {
    var term = document.createElement("dt");
    term.textContent = label;
    var detail = document.createElement("dd");
    detail.textContent = value;
    factsEl.appendChild(term);
    factsEl.appendChild(detail);
  }

  function renderChips(words) {
    chipsEl.textContent = "";

    words.forEach(function (word) {
      var chip = document.createElement("button");
      chip.type = "button";
      chip.className = "chip";
      chip.textContent = "Search “" + word + "”";
      chip.addEventListener("click", function () {
        queryInput.value = word;
        queryInput.focus();
        runSearch();
      });
      chipsEl.appendChild(chip);
    });
  }

  function analyse(file, image) {
    factsEl.textContent = "";
    paletteEl.textContent = "";

    var width = image.naturalWidth || image.width;
    var height = image.naturalHeight || image.height;

    addFact("Size", width + " × " + height + " px");
    addFact("File", formatBytes(file.size));
    addFact("Type", file.type || "image");

    var palette = paletteFrom(image);

    if (!palette) {
      setError("This browser could not read the pixels of that image, so no colour palette is available.");
      renderChips([]);
      return;
    }

    addFact("Dominant colour", colourName(palette.colours[0]));
    addFact("Brightness", palette.brightness > 0.68 ? "light" : palette.brightness < 0.34 ? "dark" : "mid");

    palette.colours.forEach(function (colour) {
      var swatch = document.createElement("span");
      swatch.className = "swatch";
      swatch.style.backgroundColor = hexOf(colour);
      swatch.title = hexOf(colour) + " — " + Math.round(colour.share * 100) + "% of the picture";
      paletteEl.appendChild(swatch);
    });

    var word = colourName(palette.colours[0]);
    var matchesInCatalogue = antiques.some(function (item) {
      return [item.name, item.blurb, item.category].join(" ").toLowerCase().indexOf(word) !== -1;
    });

    renderChips(matchesInCatalogue ? [word] : []);
    setError(
      matchesInCatalogue
        ? ""
        : "The most common colour is " + word + ", which no catalogue piece mentions — try a material or era instead."
    );
  }

  function handleFile(file) {
    if (!file) return;

    if (file.type.indexOf("image/") !== 0) {
      setError("That file is not an image. Choose a JPG, PNG or WebP.");
      return;
    }

    if (objectUrl) window.URL.revokeObjectURL(objectUrl);
    objectUrl = window.URL.createObjectURL(file);
    currentName = file.name || "";

    setError("");
    resultEl.hidden = false;
    chipsEl.textContent = "";
    factsEl.textContent = "";
    estimateOut.hidden = true;
    estimateOut.textContent = "";
    estimateStatus.textContent = "";
    estimateBtn.disabled = false;
    estimateBtn.textContent = "Identify and price this photo";

    preview.onload = function () {
      analyse(file, preview);
    };
    preview.src = objectUrl;
  }

  // ---------- AI estimate from the photo ----------

  function thumbnail(image, maxEdge) {
    var largest = Math.max(image.naturalWidth || image.width, image.naturalHeight || image.height);
    var scale = Math.min(1, maxEdge / largest);

    var canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round((image.naturalWidth || image.width) * scale));
    canvas.height = Math.max(1, Math.round((image.naturalHeight || image.height) * scale));

    var context = canvas.getContext("2d");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.72);
  }

  function estimateFromPhoto() {
    if (!preview.naturalWidth) return;

    if (!ai.ready()) {
      estimateStatus.textContent = "The pricing service is not connected yet. Set its address in config.js.";
      estimateStatus.classList.add("feedback--warn");
      return;
    }

    estimateStatus.classList.remove("feedback--warn");
    estimateStatus.textContent = "Sending the photo for an estimate…";
    estimateBtn.disabled = true;
    estimateBtn.textContent = "Estimating…";
    estimateOut.hidden = true;

    ai.appraise({
      mode: "photo",
      name: queryInput.value.trim(),
      image: thumbnail(preview, 900)
    }).then(function (result) {
      estimateOut.textContent = "";
      estimateOut.appendChild(ai.estimateCard(result, {
        nameForLinks: result.identified || queryInput.value.trim()
      }));
      estimateOut.hidden = false;
      estimateStatus.textContent = "";

      // Carry the name the model settled on into the catalogue search below,
      // so the photo leads somewhere you can actually look the piece up.
      var guess = (result.identified || "").trim();
      if (guess) {
        queryInput.value = guess;
        runSearch();
      }

      if (result.keywords && result.keywords.length) renderChips(result.keywords);
    }).catch(function (error) {
      estimateStatus.textContent = ai.friendly(error);
      estimateStatus.classList.add("feedback--warn");
    }).then(function () {
      estimateBtn.disabled = false;
      estimateBtn.textContent = "Identify and price this photo";
    });
  }

  // ---------- keyword search over the catalogue ----------

  function runSearch() {
    var term = queryInput.value.trim().toLowerCase();
    matchesEl.textContent = "";

    if (!term) {
      hintEl.hidden = false;
      hintEl.textContent = "Type a word to search the catalogue, or pick a colour from your photo.";
      return;
    }

    var hits = antiques.filter(function (item) {
      return [item.name, item.category, item.period, item.place, item.blurb]
        .join(" ")
        .toLowerCase()
        .indexOf(term) !== -1;
    });

    hintEl.hidden = false;
    hintEl.textContent = hits.length === 1
      ? "1 catalogue piece mentions “" + term + "”."
      : hits.length + " catalogue pieces mention “" + term + "”.";

    hits.forEach(function (item) {
      var row = document.createElement("div");
      row.className = "mini";

      row.innerHTML =
        '<div class="mini-text">' +
          '<p class="mini-name">' + escapeHtml(item.name) + "</p>" +
          '<p class="mini-meta">' + escapeHtml(item.place) + " &middot; " + escapeHtml(item.price) + "</p>" +
        "</div>" +
        '<button class="locate" type="button">Open on map</button>';

      row.querySelector(".locate").addEventListener("click", function () {
        window.AntiqueFinder.focusItem(item.id);
      });

      matchesEl.appendChild(row);
    });
  }

  // ---------- input wiring ----------

  zone.addEventListener("click", function () {
    fileInput.click();
  });

  zone.addEventListener("keydown", function (event) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      fileInput.click();
    }
  });

  fileInput.addEventListener("change", function () {
    handleFile(fileInput.files && fileInput.files[0]);
  });

  ["dragenter", "dragover"].forEach(function (name) {
    zone.addEventListener(name, function (event) {
      event.preventDefault();
      zone.classList.add("is-over");
    });
  });

  ["dragleave", "drop"].forEach(function (name) {
    zone.addEventListener(name, function (event) {
      event.preventDefault();
      zone.classList.remove("is-over");
    });
  });

  zone.addEventListener("drop", function (event) {
    var files = event.dataTransfer && event.dataTransfer.files;
    handleFile(files && files[0]);
  });

  queryInput.addEventListener("input", runSearch);
  estimateBtn.addEventListener("click", estimateFromPhoto);
})();
