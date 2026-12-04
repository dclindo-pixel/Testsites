(function () {
  "use strict";

  var STORAGE_KEY = "antique-finder.list.v1";
  var ai = window.AntiqueAI;

  var form = document.getElementById("addForm");
  var nameInput = document.getElementById("itemName");
  var noteInput = document.getElementById("itemNote");
  var listEl = document.getElementById("mineList");
  var emptyEl = document.getElementById("mineEmpty");
  var countEl = document.getElementById("mineCount");
  var tabCountEl = document.getElementById("tabCountMine");
  var feedbackEl = document.getElementById("addFeedback");
  var clearBtn = document.getElementById("clearMine");

  var storageWorks = true;
  try {
    window.localStorage.setItem("antique-finder.probe", "1");
    window.localStorage.removeItem("antique-finder.probe");
  } catch (error) {
    storageWorks = false;
  }

  var items = load();
  var busyId = null;
  var errors = {};

  function load() {
    if (!storageWorks) return [];
    try {
      var parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "[]");
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(function (entry) {
        return entry && typeof entry.name === "string" && entry.name.trim() !== "";
      });
    } catch (error) {
      return [];
    }
  }

  function persist() {
    if (!storageWorks) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch (error) {
      storageWorks = false;
      setFeedback("Your browser is blocking storage, so this list will clear when you reload.", true);
    }
  }

  function setFeedback(message, warn) {
    feedbackEl.textContent = message;
    feedbackEl.classList.toggle("feedback--warn", Boolean(warn));
  }

  function formatDate(value) {
    var date = new Date(value);
    if (isNaN(date.getTime())) return "";
    return "Added " + date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  }

  function counts() {
    countEl.textContent = String(items.length);
    tabCountEl.textContent = String(items.length);
    emptyEl.hidden = items.length > 0;
    clearBtn.hidden = items.length === 0;
  }

  function findItem(id) {
    return items.filter(function (entry) { return entry.id === id; })[0];
  }

  function render() {
    listEl.textContent = "";

    items.forEach(function (entry) {
      var row = document.createElement("li");
      row.className = "mine-item";

      var body = document.createElement("div");
      body.className = "mine-body";

      var name = document.createElement("p");
      name.className = "mine-name";
      name.textContent = entry.name;
      body.appendChild(name);

      if (entry.note) {
        var note = document.createElement("p");
        note.className = "mine-note";
        note.textContent = entry.note;
        body.appendChild(note);
      }

      var meta = document.createElement("p");
      meta.className = "mine-date";
      meta.textContent = formatDate(entry.added);
      body.appendChild(meta);

      var actions = document.createElement("div");
      actions.className = "mine-actions";

      var estimateBtn = document.createElement("button");
      estimateBtn.type = "button";
      estimateBtn.className = "locate";
      estimateBtn.dataset.action = "estimate";
      estimateBtn.dataset.id = entry.id;
      if (busyId === entry.id) {
        estimateBtn.textContent = "Estimating…";
        estimateBtn.disabled = true;
      } else {
        estimateBtn.textContent = entry.estimate ? "Re-estimate" : "Estimate value";
      }

      var removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "remove";
      removeBtn.dataset.action = "remove";
      removeBtn.dataset.id = entry.id;
      removeBtn.textContent = "Remove";
      removeBtn.setAttribute("aria-label", "Remove " + entry.name + " from the list");

      actions.appendChild(estimateBtn);
      actions.appendChild(removeBtn);
      body.appendChild(actions);

      if (entry.estimate) {
        body.appendChild(ai.estimateCard(entry.estimate, { nameForLinks: entry.name }));
      }

      if (errors[entry.id]) {
        var problem = document.createElement("p");
        problem.className = "estimate-error";
        problem.textContent = errors[entry.id];
        body.appendChild(problem);
      }

      row.appendChild(body);
      listEl.appendChild(row);
    });

    counts();
  }

  function estimate(entry) {
    if (busyId) return;
    if (!ai.ready()) {
      errors[entry.id] = "The pricing service is not connected yet. Set its address in config.js.";
      render();
      return;
    }

    busyId = entry.id;
    delete errors[entry.id];
    render();

    ai.appraise({
      mode: "text",
      name: entry.name,
      note: entry.note || ""
    }).then(function (result) {
      entry.estimate = result;
      busyId = null;
      persist();
      render();
      setFeedback("Estimated “" + entry.name + "”.");
    }).catch(function (error) {
      busyId = null;
      errors[entry.id] = ai.friendly(error);
      render();
    });
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();

    var name = nameInput.value.trim().replace(/\s+/g, " ");
    var note = noteInput.value.trim();

    if (!name) {
      setFeedback("Give the piece a name first.", true);
      nameInput.focus();
      return;
    }

    var duplicate = items.some(function (entry) {
      return entry.name.toLowerCase() === name.toLowerCase();
    });

    if (duplicate) {
      setFeedback("“" + name + "” is already on your list.", true);
      nameInput.select();
      return;
    }

    var entry = {
      id: String(Date.now()) + "-" + Math.random().toString(36).slice(2, 7),
      name: name,
      note: note,
      added: new Date().toISOString()
    };

    items.unshift(entry);
    persist();
    render();

    form.reset();
    nameInput.focus();
    setFeedback("Added “" + name + "” to your list." + (storageWorks ? "" : " It will clear when you reload."), !storageWorks);
  });

  listEl.addEventListener("click", function (event) {
    var button = event.target.closest("[data-action]");
    if (!button) return;

    var id = button.dataset.id;
    var entry = findItem(id);
    if (!entry) return;

    if (button.dataset.action === "estimate") {
      estimate(entry);
      return;
    }

    if (button.dataset.action === "remove") {
      items = items.filter(function (candidate) { return candidate.id !== id; });
      delete errors[id];
      persist();
      render();
      setFeedback("Removed “" + entry.name + "”.");
    }
  });

  clearBtn.addEventListener("click", function () {
    if (!items.length) return;
    var sure = window.confirm("Remove all " + items.length + " pieces from your list? This cannot be undone.");
    if (!sure) return;

    items = [];
    errors = {};
    persist();
    render();
    setFeedback("Your list is empty again.");
  });

  if (!storageWorks) {
    setFeedback("Your browser is blocking local storage, so anything you add will disappear when you reload.", true);
  }

  render();
})();
