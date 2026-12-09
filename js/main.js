// Start der App: entscheidet, welche Seite gezeigt wird, und rendert bei jeder Änderung neu.
import { APP_NAME, isConfigured, isDemo, demoPage } from "./config.js";
import { S, saveFilters, onChange } from "./state.js";
import { $, esc, toast } from "./util.js";
import { route, TAB_OF } from "./router.js";
import { startAuth, errorText } from "./auth.js";
import { matchesView } from "./views/matches.js";
import { matchView, actions as matchActions } from "./views/match.js";
import { playerView, actions as playerViewActions } from "./views/player.js";
import { mapsView } from "./views/maps.js";
import { opponentsView, opponentView } from "./views/opponents.js";
import * as analysisPages from "./views/analysis.js";
import * as goalPages from "./views/goals.js";
import * as vetoPages from "./views/veto.js";
import { homeView } from "./views/home.js";
import * as ratingPages from "./views/opprating.js";
import * as profilePages from "./views/profile.js";
import * as installPages from "./views/install.js";
import { watchRequests, stopRequests } from "./access.js";
import { hideTip } from "./charts.js";
import { setupView, errorView } from "./views/setup.js";
import * as authPages from "./views/auth.js";
import * as teamPages from "./views/team.js";
import * as planPages from "./views/plan.js";
import * as stratPages from "./views/strats.js";
import * as mapPool from "./views/mappool.js";
import * as playerPages from "./views/players.js";
import * as matchForm from "./views/matchform.js";
import * as clipPages from "./views/clips.js";
import * as comparePages from "./views/compare.js";
import * as scoutPages from "./views/scout.js";
import { startPwa } from "./pwa.js";
import { autoRelink, relinkAgain } from "./relink.js";
import { decorate, newPage } from "./flair.js";

// Darf der Nutzer die eigentliche App sehen? Nur angemeldet und freigeschaltet (oder in der Vorschau).
const inApp = () => S.mode === "app";

// Seiten vor der eigentlichen App
const GATES = {
  boot: () => '<p class="loading">Lädt …</p>',
  setup: setupView,
  login: authPages.loginView,
  verify: authPages.verifyView,
  checking: authPages.checkingView,
  offline: authPages.offlineView,
  blocked: authPages.blockedView,
  "team-setup": teamPages.teamSetupView,
  error: authPages.problemView,
};

function viewHtml(r) {
  if (!inApp()) return (GATES[S.mode] || GATES.boot)();
  switch (r.name) {
    case "match": return matchView(r.id);
    case "players": return playerPages.playersView();
    case "player": return playerView(r.id);
    case "maps": return mapsView();
    case "analysis": return analysisPages.analysisView(r.id);
    case "veto": return vetoPages.vetoView();
    case "opponents": return opponentsView();
    case "opponent": return opponentView(r.id);
    case "strats": return stratPages.stratsView(r.id);
    case "plan": return planPages.planView(r.id);
    // Tab "Team" nur für Admins (Wunsch Tim, 03.12.2026); andere landen auf der Übersicht
    case "team": return S.isAdmin ? teamPages.teamView() : homeView();
    case "matches": return matchesView();
    default: return homeView();
  }
}

function renderStatus() {
  const bits = [];
  if (S.demo) {
    bits.push(`<span class="chip warn" title="Erfundene Beispieldaten, nichts wird gespeichert">Vorschau · <a href="${esc(location.pathname)}">beenden</a></span>`);
  } else if (S.user) {
    bits.push(`<span class="chip user" title="Angemeldet als ${esc(S.user.email)}">${esc(S.user.email)}</span>`);
    bits.push('<button class="btn small ghost" type="button" data-action="logout">Abmelden</button>');
  }
  $("#status").innerHTML = bits.join("");
}

// Schreibt die Ansicht in die Seite. Ein Bereich mit data-hold (der Clip-Bereich mit dem Video-Player) bleibt
// dabei stehen, solange die neue Ansicht denselben Bereich wieder enthält: Er wird nie aus der Seite genommen,
// sonst würde ein laufendes Video neu laden. Seinen Inhalt hält das zuständige Modul selbst aktuell (syncClips).
function paint(main, html) {
  const held = [...main.children].find((el) => el.dataset.hold);
  if (held) {
    const tpl = document.createElement("template");
    tpl.innerHTML = html;
    const slot = [...tpl.content.children].find((el) => el.dataset.hold === held.dataset.hold);
    if (slot) {
      for (const node of [...main.childNodes]) if (node !== held) node.remove();
      const fresh = [...tpl.content.childNodes], at = fresh.indexOf(slot);
      held.before(...fresh.slice(0, at));
      held.after(...fresh.slice(at + 1));
      return;
    }
  }
  main.innerHTML = html;
}

// Handy: Menü zum Aufklappen (seitlich, die Bereiche untereinander). Am großen Bildschirm stehen die Tabs oben.
function setMenu(open) {
  document.body.classList.toggle("menu-open", open);
  $("#menu-btn").setAttribute("aria-expanded", String(open));
  $("#menu-backdrop").hidden = !open;
  if (open) { const cur = $("#tabs [aria-current]") || $("#tabs .tab"); if (cur) cur.focus({ preventScroll: true }); }
}
document.addEventListener("click", (e) => {
  if (!e.target.closest) return;
  if (e.target.closest("#menu-btn")) setMenu(!document.body.classList.contains("menu-open"));
  else if (e.target.closest("#menu-close, #menu-backdrop, #tabs .tab")) setMenu(false);
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && document.body.classList.contains("menu-open")) { setMenu(false); $("#menu-btn").focus(); } });
window.addEventListener("hashchange", () => setMenu(false));

function render() {
  const r = route();
  const app = inApp();
  // Abgemeldet oder gesperrt, während das Match-Formular offen ist: Es darf nicht über der Anmelde-Seite stehen bleiben
  if (!app) matchForm.closeEditor();
  document.body.classList.toggle("no-nav", !app);
  $("#tabs").hidden = !app;
  // Admins: offene Zugangs-Anfragen beobachten (js/access.js)
  if (app && S.isAdmin) watchRequests(); else if (!app) stopRequests();
  // Admins: ältere Matches ohne Zuordnung einmal pro Sitzung den Roster-Spielern zuordnen (js/relink.js)
  if (app && S.isAdmin) {
    // Neu prüfen, sobald sich am Roster etwas ändert (Name, Ingame-Namen, Riot-ID, neuer Spieler)
    const sig = S.players.map((p) => [p.id, p.name, (p.aliases || []).join("|"), p.riotId || "", p.status].join("~")).join("^");
    if (sig !== render.rosterSig) { render.rosterSig = sig; relinkAgain(); }
    autoRelink(toast);
  }
  $("#menu-btn").hidden = !app;
  const teamTab = document.querySelector('[data-tab="team"]');
  if (teamTab) teamTab.hidden = !S.isAdmin;
  if (!app) setMenu(false);
  const tab = TAB_OF[r.name] || r.name;
  document.querySelectorAll("[data-tab]").forEach((a) => {
    if (a.dataset.tab === tab) { a.setAttribute("aria-current", "page"); $("#menu-cur").textContent = a.textContent; }
    else a.removeAttribute("aria-current");
  });
  renderStatus();

  hideTip();   // ein offener Diagramm-Tooltip gehört zur alten Anzeige
  const main = $("#view");
  const activeId = document.activeElement && main.contains(document.activeElement) ? document.activeElement.id : null;
  // Eingaben mit data-keep überleben das Neuzeichnen (z. B. die E-Mail beim Wechsel zu "Neues Konto")
  const kept = {};
  main.querySelectorAll("[data-keep][id]").forEach((el) => { kept[el.id] = el.value; });
  paint(main, viewHtml(r));
  for (const id in kept) { const el = document.getElementById(id); if (el && el.hasAttribute("data-keep")) el.value = kept[id]; }
  // Clips der Match-Seite auf Stand bringen. Ist die Match-Seite nicht mehr offen, wird hier der Player beendet.
  clipPages.syncClips();
  // Winrate-Balken, hochzählende Zahlen, Neu-Markierung am Tab (js/flair.js)
  decorate(main);
  if (activeId) { const el = document.getElementById(activeId); if (el && el !== document.activeElement) el.focus(); }
}

onChange(render);
// Beim Seitenwechsel verschwindet eine alte Meldung (sonst stünde sie auf der nächsten Seite wieder da)
// Ein offenes Match-Formular geht dabei zu (z. B. beim Zurück-Knopf des Handys).
window.addEventListener("hashchange", () => { matchForm.closeEditor(); S.msg = null; newPage(); render(); window.scrollTo(0, 0); });

// Filter oben (Art, Map, Zeitraum) gelten für alle Ansichten
document.addEventListener("change", (e) => {
  const key = e.target.dataset ? e.target.dataset.filter : null;
  if (!key) return;
  S.filters[key] = e.target.value;
  saveFilters();
  render();
});

// Knöpfe mit data-action und Formulare mit data-form: Die Ansichten bringen ihre Funktionen dafür mit.
const ACTIONS = { ...authPages.actions, ...teamPages.actions, ...playerPages.actions, ...matchForm.actions, ...clipPages.actions, ...matchActions, ...planPages.actions, ...stratPages.actions, ...mapPool.actions, ...analysisPages.actions, ...goalPages.actions, ...vetoPages.actions, ...ratingPages.actions, ...profilePages.actions, ...installPages.actions, ...comparePages.actions, ...scoutPages.actions, ...playerViewActions };
const FORMS = { ...authPages.forms, ...teamPages.forms, ...playerPages.forms, ...clipPages.forms, ...planPages.forms, ...stratPages.forms, ...goalPages.forms, ...profilePages.forms };
// Auswahlfelder mit data-change speichern sofort beim Ändern (bei Clips: eine Videodatei wurde gewählt,
// im Match-Formular: ein Screenshot zum Auslesen)
const CHANGES = { ...playerPages.changes, ...clipPages.changes, ...matchForm.changes, ...teamPages.changes, ...planPages.changes, ...vetoPages.changes, ...profilePages.changes, ...comparePages.changes };

document.addEventListener("change", (e) => {
  const fn = e.target.dataset ? CHANGES[e.target.dataset.change] : null;
  if (fn) fn(e.target);
});

document.addEventListener("click", (e) => {
  const el = e.target.closest ? e.target.closest("[data-action]") : null;
  const fn = el && ACTIONS[el.dataset.action];
  if (!fn) return;
  e.preventDefault();
  fn(el);
});

document.addEventListener("submit", (e) => {
  const fn = e.target.dataset ? FORMS[e.target.dataset.form] : null;
  if (!fn) return;
  e.preventDefault();
  fn(e.target);
});

async function boot() {
  document.title = APP_NAME;
  $("#brand-name").textContent = APP_NAME;
  startPwa();   // Service Worker und Hinweis auf neue Versionen (läuft nebenher)
  if (isDemo) {
    // Vorschau: Beispieldaten, Firebase wird gar nicht erst geladen
    const { loadDemo } = await import("./demo.js");
    loadDemo();
    S.mode = Object.hasOwn(GATES, demoPage) ? demoPage : "app";
    render();
  } else if (!isConfigured) {
    S.mode = "setup";
    render();
  } else {
    // Ab hier meldet sich die Anmeldung selbst und zeichnet neu (siehe auth.js)
    await startAuth();
  }
}

boot().catch((e) => {
  console.error(e);
  // Meist: Firebase ließ sich nicht laden (keine Verbindung)
  const text = errorText(e);
  if (S.mode === "boot" && isConfigured && !isDemo) { S.error = text; S.mode = "error"; render(); }
  else $("#view").innerHTML = errorView(e && e.message);
});
