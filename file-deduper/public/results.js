// Separate results window. It listens to the app window over a BroadcastChannel
// and shows the duplicate groups that the scan finds. It stays open after the scan.
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  // Same theme as the app window (the app saves it under this key).
  try {
    document.documentElement.dataset.theme = localStorage.getItem("dupfinder-theme") === "light" ? "light" : "dark";
  } catch { /* keep the dark theme */ }
  const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("dupfinder-live") : null;

  if (!channel) {
    $("resBody").innerHTML = '<p class="hint" style="margin-top:0">This window needs a newer browser to talk to the app window. Use the Found duplicates button in the app window instead.</p>';
    $("resStop").hidden = true;
    $("resDone").hidden = true;
    return;
  }

  function syncSort(msg) {
    const s = msg.listSort || {};
    const by = $("resSortBy"), dir = $("resSortDir");
    if (!by || !dir) return;
    const key = ["ext", "date", "size"].includes(s.key) ? s.key : "";
    by.value = key;
    dir.disabled = !key;
    dir.textContent = s.dir === 1 ? "\u25B2" : "\u25BC";
    const order = s.dir === 1 ? "Ascending" : "Descending";
    dir.title = key ? `${order}. Click to sort in the other order.` : "Choose a sort first.";
    dir.setAttribute("aria-label", key ? `${order}. Switch the group sort order.` : "Switch the group sort order");
  }

  function setTitle(msg) {
    const title = msg.title || "Duplicate results";
    $("resTitle").textContent = title;
    document.title = title + " - Duplicate File Finder";
    $("resInfo").textContent = msg.info || "";
    $("resClock").textContent = msg.clock || "";
    $("resStop").hidden = !msg.scanning;
    if (msg.listSort) syncSort(msg);
  }

  function applyChecks(ids) {
    const set = new Set(ids || []);
    for (const cb of document.querySelectorAll("[data-live-check]")) {
      cb.checked = set.has(cb.dataset.liveCheck);
    }
  }

  channel.onmessage = (e) => {
    const msg = e.data || {};
    if (msg.type === "meta") {
      setTitle(msg);
    } else if (msg.type === "state") {
      setTitle(msg);
      $("resStop").disabled = false;
      // Keep the scroll position when the list is drawn again, for example after a tick.
      const top = window.scrollY;
      $("resBody").innerHTML = msg.html || "";
      applyChecks(msg.checked);
      window.scrollTo(0, top);
    } else if (msg.type === "checks") {
      applyChecks(msg.checked);
    }
  };

  $("resBody").addEventListener("change", (e) => {
    const cb = e.target.closest("[data-live-check]");
    if (!cb) return;
    channel.postMessage({ type: "tick", id: cb.dataset.liveCheck, checked: cb.checked });
  });

  // Sort the groups by file extension, date modified or size. The app window
  // keeps the choice and draws the list again.
  const resSortBy = $("resSortBy"), resSortDir = $("resSortDir");
  if (resSortBy) resSortBy.addEventListener("change", () => {
    const key = ["ext", "date", "size"].includes(resSortBy.value) ? resSortBy.value : "";
    channel.postMessage({ type: "live-sort", key });
  });
  if (resSortDir) resSortDir.addEventListener("click", () => {
    if (resSortBy && resSortBy.value) channel.postMessage({ type: "live-sort", flip: true });
  });

  // Click a group header to collapse or expand that group. Tell the app window,
  // so the group stays closed or open when the list is drawn again.
  $("resBody").addEventListener("click", (e) => {
    const summary = e.target.closest("summary.live-head");
    const group = summary && summary.closest("details[data-live-group]");
    if (!group) return;
    channel.postMessage({ type: "toggle-group", id: group.dataset.liveGroup, open: !group.open });
  });

  // The column menu lives in the app window. Stop the browser menu here.
  document.addEventListener("contextmenu", (e) => {
    if (e.target.closest("th")) e.preventDefault();
  });

  // Drag the right edge of a column header to change the column width.
  let drag = null;
  function endDrag() {
    if (!drag) return;
    const widths = drag.widths;
    drag = null;
    document.body.classList.remove("col-resizing");
    channel.postMessage({ type: "colwidths", widths });
  }
  document.addEventListener("mousedown", (e) => {
    const handle = e.target.closest(".col-resizer");
    const th = handle && handle.closest("th");
    const table = th && th.closest("table.data");
    if (!table) return;
    e.preventDefault();
    const key = handle.dataset.resizeCol;
    if (!key) return;
    const widths = {};
    const tableKeys = [];
    const ths = [];
    for (const h of table.querySelectorAll("thead th[data-col-key]")) {
      const k = h.dataset.colKey;
      if (!k) continue;
      const rect = h.getBoundingClientRect();
      const w = Math.round(rect && rect.width) || Number(widths[k]) || 140;
      widths[k] = w;
      tableKeys.push(k);
      ths.push(h);
    }
    for (const h of ths) h.style.width = (widths[h.dataset.colKey] || 140) + "px";
    const total = tableKeys.reduce((s, k) => s + (widths[k] || 140), 0);
    table.style.tableLayout = "fixed";
    table.style.width = total + "px";
    drag = { key, table, tableKeys, ths, widths, startX: e.clientX, startW: widths[key] || 140 };
    document.body.classList.add("col-resizing");
  });
  document.addEventListener("mousemove", (e) => {
    if (!drag) return;
    const w = Math.max(44, Math.round(drag.startW + (e.clientX - drag.startX)));
    drag.widths[drag.key] = w;
    for (const h of drag.ths) {
      if (h.dataset.colKey === drag.key) h.style.width = w + "px";
    }
    const total = drag.tableKeys.reduce((s, k) => s + (drag.widths[k] || 140), 0);
    drag.table.style.width = total + "px";
  });
  document.addEventListener("mouseup", endDrag);
  window.addEventListener("blur", endDrag);
  document.addEventListener("dblclick", (e) => {
    const handle = e.target.closest(".col-resizer");
    const th = handle && handle.closest("th");
    if (!th || !th.closest("table.data")) return;
    e.preventDefault();
    channel.postMessage({ type: "widths-reset" });
  });

  $("resStop").addEventListener("click", () => {
    $("resStop").disabled = true;
    $("resInfo").textContent = "Stopping...";
    channel.postMessage({ type: "stop" });
  });

  $("resDone").addEventListener("click", () => {
    channel.postMessage({ type: "done" });
    window.close();
  });

  // Ask the app window for the current result (it may already be scanning).
  channel.postMessage({ type: "ready" });
})();
