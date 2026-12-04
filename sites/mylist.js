(function () {
  "use strict";

  var STORAGE_KEY = "antique-finder.list.v1";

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

  function paginateLabel() {
    var count = items.length;
    countEl.textContent = String(count);
    tabCountEl.textContent = String(count);
    emptyEl.hidden = count > 0;
    clearBtn.hidden = count === 0;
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

      var remove = document.createElement("button");
      remove.type = "button";
      remove.className = "remove";
      remove.dataset.id = entry.id;
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", "Remove " + entry.name + " from the list");

      row.appendChild(body);
      row.appendChild(remove);
      listEl.appendChild(row);
    });

    paginateLabel();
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

    items.unshift({
      id: String(Date.now()) + "-" + Math.random().toString(36).slice(2, 7),
      name: name,
      note: note,
      added: new Date().toISOString()
    });

    persist();
    render();

    form.reset();
    nameInput.focus();
    setFeedback("Added “" + name + "” to your list." + (storageWorks ? "" : " It will clear when you reload."), !storageWorks);
  });

  listEl.addEventListener("click", function (event) {
    var button = event.target.closest(".remove");
    if (!button) return;

    var id = button.dataset.id;
    var entry = items.filter(function (candidate) { return candidate.id === id; })[0];

    items = items.filter(function (candidate) { return candidate.id !== id; });
    persist();
    render();

    setFeedback(entry ? "Removed “" + entry.name + "”." : "Removed.", false);
  });

  clearBtn.addEventListener("click", function () {
    if (!items.length) return;
    var sure = window.confirm("Remove all " + items.length + " pieces from your list? This cannot be undone.");
    if (!sure) return;

    items = [];
    persist();
    render();
    setFeedback("Your list is empty again.", false);
  });

  if (!storageWorks) {
    setFeedback("Your browser is blocking local storage, so anything you add will disappear when you reload.", true);
  }

  render();
})();
