// Kleine Extras zum Look (Wunsch Tim, 09.12.2026):
// - Große Zahlen der Kacheln zählen beim ersten Anzeigen einer Seite kurz von 0 hoch
// - Unter der Winrate ein dünner Balken
// - In der Planung nach links/rechts wischen = nächste/vorige Woche
// - Matches, die seit dem letzten Besuch jemand anderes eingetragen hat, sind mit "Neu" markiert
import { S } from "./state.js";

const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// ---------- Neu seit dem letzten Besuch ----------
// Der Zeitpunkt des letzten Besuchs steht pro Konto im Browser. Er wird beim Verlassen der App gespeichert,
// gilt aber erst beim nächsten Start: So bleiben die Markierungen während des Besuchs stehen.
let since;   // undefined = noch nicht gelesen, 0 = erster Besuch (nichts markieren)
const seenKey = () => `valo-seen-${S.user ? S.user.uid : "x"}`;
function lastVisit() {
  if (since === undefined && S.user) {
    try { const v = Number(localStorage.getItem(seenKey())); since = v > 0 ? v : 0; } catch { since = 0; }
  }
  return since || 0;
}
function saveVisit() {
  if (!S.user || S.demo) return;
  try { localStorage.setItem(seenKey(), String(Date.now())); } catch { /* privater Modus: ohne Markierung */ }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") saveVisit(); });
window.addEventListener("pagehide", saveVisit);

export function isNew(m) {
  const t = lastVisit();
  return !!t && !m.deleted && (m.createdAt || 0) > t && m.createdBy !== (S.user && S.user.uid);
}
// In der Vorschau: alles nach dem Stichtag gilt als neu (zum Ausprobieren, siehe js/demo.js)
export function demoSince(t) { since = t; }

// Zahl am Tab "Matches"
function markTab() {
  const tab = document.querySelector('.tab[data-tab="matches"]');
  if (!tab) return;
  const n = S.matches.filter(isNew).length;
  let dot = tab.querySelector(".tab-new");
  if (!n) { if (dot) dot.remove(); return; }
  if (!dot) { dot = document.createElement("span"); dot.className = "tab-new"; tab.append(dot); }
  dot.textContent = String(n);
  dot.title = `${n} neu seit deinem letzten Besuch`;
}

// ---------- Winrate-Balken ----------
function winrateBars(root) {
  root.querySelectorAll(".stat").forEach((el) => {
    const label = el.querySelector("span");
    if (!label || label.textContent.trim() !== "Winrate" || el.querySelector(".wr-bar")) return;
    const m = /(\d+)\s*%/.exec((el.querySelector("b") || {}).textContent || "");
    if (!m) return;
    const bar = document.createElement("i");
    bar.className = "wr-bar";
    bar.setAttribute("aria-hidden", "true");
    bar.innerHTML = `<i style="width:${Math.min(100, Number(m[1]))}%"></i>`;
    el.querySelector("b").after(bar);
  });
}

// ---------- Zahlen zählen hoch ----------
// Nur beim ersten Anzeigen einer Seite (nicht bei jedem Neuzeichnen, z. B. nach einer Abstimmung oder einem Filter)
let counted = new Set();
export function newPage() { counted = new Set(); }

const NUM = /\d+(?:,\d+)?/g;
function countUp(root) {
  if (calm()) return;
  const page = location.hash || "#home";
  root.querySelectorAll(".summary .stat b").forEach((el, i) => {
    const key = `${page}|${i}`;
    const text = el.textContent;
    if (counted.has(key) || !/\d/.test(text)) return;
    counted.add(key);
    const parts = [];
    text.replace(NUM, (n) => { parts.push({ n: Number(n.replace(",", ".")), dec: (n.split(",")[1] || "").length }); return n; });
    // Platz halten: Der Endwert steht unsichtbar darin und bestimmt die Größe, die laufende Zahl liegt darüber.
    // So verschiebt sich nichts, auch wenn die Zahl beim Hochzählen schmaler ist als am Ende.
    el.textContent = "";
    const ghost = document.createElement("i"), live = document.createElement("i");
    ghost.className = "cu-ghost"; ghost.textContent = text;
    live.className = "cu-live"; live.setAttribute("aria-hidden", "true");
    el.append(ghost, live);
    el.classList.add("cu");
    const t0 = performance.now(), dur = 700;
    const step = (now) => {
      if (!el.isConnected) return;
      const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      if (k >= 1) { el.classList.remove("cu"); el.textContent = text; return; }
      let j = 0;
      live.textContent = text.replace(NUM, () => {
        const p = parts[j++];
        return (p.n * e).toFixed(p.dec).replace(".", ",");
      });
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

// ---------- Wischen in der Planung ----------
let touch = null;
document.addEventListener("touchstart", (e) => {
  touch = null;
  if (e.touches.length !== 1 || !document.querySelector("#view .wk-nav")) return;
  if (document.body.classList.contains("menu-open") || !document.getElementById("editor").hidden) return;
  // Nicht in Eingabefeldern und nicht in Bereichen, die selbst seitlich scrollen (Tabellen)
  if (e.target.closest("input, select, textarea, .table-wrap, .lb")) return;
  const t = e.touches[0];
  touch = { x: t.clientX, y: t.clientY, at: Date.now() };
}, { passive: true });
document.addEventListener("touchend", (e) => {
  if (!touch) return;
  const t = e.changedTouches[0], dx = t.clientX - touch.x, dy = t.clientY - touch.y;
  const quick = Date.now() - touch.at < 700;
  touch = null;
  if (!quick || Math.abs(dx) < 70 || Math.abs(dy) > Math.abs(dx) * 0.6) return;
  const link = document.querySelector(`#view .wk-nav a[aria-label="${dx > 0 ? "Vorherige Woche" : "Nächste Woche"}"]`);
  if (!link) return;
  document.body.dataset.swipe = dx > 0 ? "prev" : "next";
  location.hash = link.getAttribute("href");
}, { passive: true });

// ---------- Große Zahlen in einer Zeile ----------
// Lange Werte wie "24–17–2" würden am Strich umbrechen. Stattdessen bleibt alles in einer Zeile
// und die Schrift wird so weit kleiner, bis es in die Kachel passt.
function fitStats(root) {
  root.querySelectorAll(".summary .stat b").forEach((el) => {
    el.style.fontSize = "";
    let size = parseFloat(getComputedStyle(el).fontSize);
    while (el.scrollWidth > el.clientWidth + 1 && size > 26) {
      size -= 2;
      el.style.fontSize = size + "px";
    }
  });
}

// Nach jedem Zeichnen der Ansicht aufrufen (main.js)
export function decorate(root) {
  fitStats(root);
  winrateBars(root);
  countUp(root);
  markTab();
  // Kurze Einblendung nach dem Wischen, damit man sieht, dass die Woche gewechselt hat
  const dir = document.body.dataset.swipe;
  if (dir) {
    delete document.body.dataset.swipe;
    if (!calm()) root.querySelectorAll(".wk-title, .wk-nav ~ *").forEach((el) => {
      el.animate([{ opacity: 0, transform: `translateX(${dir === "next" ? 24 : -24}px)` }, { opacity: 1, transform: "none" }], { duration: 180, easing: "ease-out" });
    });
  }
}
