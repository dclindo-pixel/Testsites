// Windows notification when a scheduled scan runs with no app window open.
// No dependencies: it uses the Windows PowerShell and the Windows toast API.
// Any error is ignored so a notification can never stop a scheduled scan.

import { spawn } from "node:child_process";

function fmtBytesShort(n) {
  n = Math.abs(Number(n) || 0);
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / Math.pow(1024, i);
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(v >= 10 ? 1 : 2)} ${u[i]}`;
}

function cleanText(v, max) {
  return String(v === undefined || v === null ? "" : v)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, max);
}

function xmlEsc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));
}

/** Title and text of the notification for one finished scheduled scan. */
export function scheduledToastText(entry) {
  const e = entry && typeof entry === "object" ? entry : {};
  const name = cleanText(e.scheduleName || "Scheduled scan", 80);
  const title = cleanText(`Scheduled scan: ${name}`, 100);
  if (e.ok === false) {
    return { title, text: cleanText(`Failed: ${e.error || "Unknown error"}`, 200) };
  }
  const groups = Math.max(0, Math.round(Number(e.groups) || 0));
  const extras = Math.max(0, Math.round(Number(e.extraCopies) || 0));
  const corrupt = Array.isArray(e.corruptFiles) ? e.corruptFiles.length : 0;
  let text = `${groups} duplicate group${groups === 1 ? "" : "s"}, ${extras} extra cop${extras === 1 ? "y" : "ies"} (${fmtBytesShort(e.wastedBytes)})`;
  if (corrupt) text += `, ${corrupt} corrupted file${corrupt === 1 ? "" : "s"}`;
  return { title, text: cleanText(text, 200) };
}

// Show a Windows toast through PowerShell. Returns false on other systems.
export function notifyScheduledRun(entry, platform = process.platform) {
  if (platform !== "win32") return false;
  try {
    const { title, text } = scheduledToastText(entry);
    const xml = `<toast><visual><binding template="ToastGeneric"><text>${xmlEsc(title)}</text><text>${xmlEsc(text)}</text></binding></visual></toast>`;
    const script = [
      "$ErrorActionPreference='Stop'",
      "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
      "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null",
      "$xml = New-Object Windows.Data.Xml.Dom.XmlDocument",
      "$xml.LoadXml('" + xml.replace(/'/g, "''") + "')",
      "$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)",
      "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Duplicate File Finder').Show($toast)",
    ].join("\n");
    const enc = Buffer.from(script, "utf16le").toString("base64");
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", enc], {
      detached: true, stdio: "ignore", windowsHide: true,
    });
    child.on("error", () => {});
    child.unref();
    const timer = setTimeout(() => { try { child.kill(); } catch { /* already gone */ } }, 8000);
    if (timer.unref) timer.unref();
    return true;
  } catch {
    return false;
  }
}
