// Tab "Planung" (Wunsch Tim, 19.11.2026): Umfrage pro Woche ("ab wann könnt ihr?"), Übersicht der Stimmen und
// Wochenplan. Bisher lief das als Umfragen in Discord. Abgestimmt wird jetzt hier (Discord kann Antworten nicht an
// die App zurückgeben); Discord bekommt die Umfrage und den fertigen Plan als Nachricht (js/discord.js).
//
// Ein Dokument pro Woche in der Sammlung "weeks":
//   { start: "JJJJ-MM-TT" (Montag), days: [{ date, kind: "scrim" | "premier" }],
//     votes: { <uid>: { email, playerId | null, name, picks: { <date>: ["18", "19"] | ["no"] }, at } },
//     (Für wen eine Stimme zählt: feste Zuordnung des Kontos aus config/team.links, sonst playerId aus "Ich bin")
//     plan: [{ id, date, time: "19:00", type, opponent, note, status: "planned" | "cancelled", match: null | "none" | <matchId> }],
//     (Ruhetag: type "Ruhetag", time "", opponent "", match "none")
//     pollPostedAt, planPostedAt }
// Abstimmen dürfen alle, Umfrage und Plan anlegen und ändern nur Admins (die Managerin ist Admin).
// Jede Stimme wird als eigenes Feld votes.<uid> geschrieben (setPath): Gleichzeitiges Abstimmen überschreibt nichts.
import { S, changed } from "../state.js";
import { TYPES, RES_LABEL } from "../constants.js";
import { $, esc, norm, toast, isoDate, fmtDate, pct, signed1, fmt2 } from "../util.js";
import { weekRecap } from "../recap.js";
import { create, change, remove, setPath, upsertPath } from "../data.js";
import { result, oppKey } from "../stats.js";
import { postPoll, postPlan, postRecap, postRemind, postAbsence, refreshPlanPost, planHookOn, scheduleHookOn } from "../discord.js";
import { errorText } from "../auth.js";
import { isStaff, staffLabel } from "../team.js";
import { goalsPanel } from "./goals.js";

// Uhrzeiten, die zur Wahl stehen: Scrim-Tage "ab 18/19/20 Uhr", Premier-Samstag Treffen 18:00 oder 18:30
// 18 bis 22 Uhr seit 22.11.2026 (Wunsch Tim). Jede Uhrzeit hat eigene Stimmen, die Aufstellung eines Termins nimmt genau seine.
export const SLOTS = { scrim: ["18", "19", "20", "21", "22"], premier: ["18:00", "18:30"], vod: ["18", "19", "20", "21", "22"] };
export const slotLabel = (s) => (s.includes(":") ? s : s + " Uhr");
export const KIND_LABEL = { scrim: "Scrim", premier: "Premier", vod: "VOD-Review" };
// Art eines Umfrage-Tags: alte Umfragen speichern scrim/premier/vod, neue (seit 03.12.2026) den Text selbst ("Taktik", eigenes)
export const kindLabel = (k) => KIND_LABEL[k] || String(k || "").trim() || "Scrim";
// Vorschläge für die Art (Umfrage und Wochenplan); eigener Text geht immer
export const KIND_SUGGEST = ["Scrim", "Premier", "VOD-Review", "Taktik", "Training", "Turnier"];

// ---------- Umfrage mit Zeitraum (seit 03.12.2026, Wunsch Tim) ----------
// Statt Uhrzeiten anzutippen gibt jeder pro Tag an, von wann bis wann er kann (w.mode = "range"). Gespeichert als
// picks[datum] = ["18:00-21:00"] (oder ["no"]). Wer einen Termin um T spielen kann: Zeitraum beginnt spätestens um T und
// reicht mindestens bis T + 1 Stunde (Dauer eines Scrims).
export const isRangeWeek = (w) => Boolean(w && w.mode === "range");
const halfHours = (from, to) => { const out = []; for (let m = from * 60; m <= to * 60; m += 30) out.push(`${String(Math.floor(m / 60)).padStart(2, "0")}:${m % 60 ? "30" : "00"}`); return out; };
export const RANGE_FROM = halfHours(12, 21);   // ab 12:00 … 21:00
export const RANGE_TO = halfHours(13, 24);     // bis 13:00 … 24:00
const SESSION_MIN = 60;
const toMin = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || "")); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const rangeOf = (pick) => { const m = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(String(pick || "")); return m ? { from: m[1], to: m[2] } : null; };
// Deckt einer der Zeiträume die Uhrzeit (plus Dauer) ab?
const covers = (picks, time) => {
  const t = toMin(time);
  if (t === null) return false;
  return (picks || []).some((p) => { const r = rangeOf(p); return r && toMin(r.from) <= t && toMin(r.to) >= Math.min(t + SESSION_MIN, 24 * 60); });
};
const rangeText = (picks) => (picks || []).map(rangeOf).filter(Boolean).map((r) => `${r.from.replace(":00", "")}–${r.to.replace(":00", "")}`).join(", ");
// VOD-Review (Wunsch Tim, 22.11.2026): Termin ohne Match, wie Training
export const VOD = "VOD-Review";
const PLAN_TYPES = [...TYPES, "Training", VOD];
// Termine ohne Match: alles außer Scrim, Premier und Turnier (also VOD-Review, Training, Taktik, eigene Arten)
export const noMatchType = (type) => !TYPES.some((t) => norm(t) === norm(type));
// Ruhetag (Wunsch Tim, 22.11.2026): eigener Eintrag im Wochenplan ohne Uhrzeit, Gegner und Match
export const REST = "Ruhetag";
const isRest = (e) => e && e.type === REST;
const FULL = 5;   // so viele braucht ein Team: ab da ist ein Zeitfenster grün

// ---------- Datum ----------
const parse = (iso) => { const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d); };
export const addDays = (iso, n) => { const d = parse(iso); d.setDate(d.getDate() + n); return isoDate(d); };
export const mondayOf = (iso) => { const d = parse(iso); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return isoDate(d); };
const compact = (iso) => iso.replace(/-/g, "");
const fromCompact = (s) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
export function weekNo(iso) {
  const d = parse(iso);
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const jan4 = new Date(d.getFullYear(), 0, 4);
  return 1 + Math.round(((d - jan4) / 86400000 - 3 + ((jan4.getDay() + 6) % 7)) / 7);
}
export const weekLabel = (start) => `KW ${weekNo(start)} · ${fmtDate(start).day}–${fmtDate(addDays(start, 6)).day}`;
export const dayLabel = (iso) => { const f = fmtDate(iso); return `${f.wd.slice(0, 2)} ${f.day}`; };
export const planLink = (start) => "#plan-" + compact(start);

// ---------- Zustand der Ansicht ----------
let creating = false;   // Formular "Umfrage erstellen" offen
let editId = null;      // Plan-Eintrag, der gerade bearbeitet wird ("new" = neuer)
let busy = false;
let openDay = null;     // Tag, der in der Zeitraum-Umfrage gerade offen ist
let oppId = null;
let lineupId = null;    // Plan-Eintrag, bei dem gerade die Aufstellung gewählt wird       // Plan-Eintrag, bei dem gerade "+ Gegner" offen ist (Gegner erst am Spieltag bekannt)
window.addEventListener("hashchange", () => { creating = false; editId = null; openDay = null; });

// Wann wurde der Rückblick einer Woche gepostet? Steht am Wochenplan (recapPostedAt) und, seit 22.11.2026, auch in
// weeks/recaps (posted.w<JJJJMMTT>): Wochen ohne Plan in der App haben kein eigenes Dokument (Hinweis auf der Startseite).
const RECAPS_ID = "recaps";
const recapKey = (start) => "w" + start.replace(/-/g, "");
export function recapPostedAt(start) {
  const w = weekOf(start), doc = S.weeks.find((x) => x.id === RECAPS_ID && !x.deleted);
  return Math.max((w && w.recapPostedAt) || 0, (doc && doc.posted && doc.posted[recapKey(start)]) || 0) || null;
}

export const weekOf = (start) => S.weeks.filter((w) => w.start === start).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0] || null;
const uid = () => (S.user ? S.user.uid : "");
const byTime = (a, b) => String(a.date).localeCompare(String(b.date)) || String(a.time || "").localeCompare(String(b.time || ""));

// Wer bin ich im Roster? Aus der eigenen Stimme dieser Woche, sonst aus einer früheren Woche, sonst aus diesem Gerät.
// "none" = spielt nicht mit (z. B. die Managerin).
function myPlayer(w) {
  const l = myLink();
  if (l) return staff(l) ? "none" : l;
  const mine = w && w.votes && w.votes[uid()];
  if (mine && "playerId" in mine) return mine.playerId || "none";
  for (const x of S.weeks) { const v = x.votes && x.votes[uid()]; if (v && "playerId" in v) return v.playerId || "none"; }
  try { return localStorage.getItem("valo-plan-me") || ""; } catch (e) { return ""; }
}
const byName = (a, b) => String(a.name).localeCompare(String(b.name), "de");
const playerName = (id) => { const p = S.players.find((x) => x.id === id); return p ? p.name : ""; };
// Feste Zuordnung Konto -> Spieler aus dem Tab "Team" (config/team.links): Spieler-ID, "manager" oder "coach"
const links = () => (S.team && S.team.links) || {};
const myLink = () => (S.user ? links()[S.user.email] || "" : "");
// Managerin, Coach oder Staff-Eintrag im Roster: spielt nicht mit (js/team.js)
const staff = isStaff;
// Für wen zählt eine Stimme? Ist das Konto fest zugeordnet, gilt das (auch rückwirkend für alte Stimmen),
// sonst das, was bei "Ich bin" gewählt war. null = zählt nicht (Managerin, "spiele nicht mit").
const votePid = (v) => {
  const l = v && v.email ? links()[v.email] : "";
  if (l) return staff(l) ? null : l;
  return (v && v.playerId) || null;
};
const voteName = (v) => (votePid(v) && playerName(votePid(v))) || v.name || "?";

// ---------- Auswertung ----------
// Wer kann an einem Tag zu welcher Zeit? Liefert { slots: { <slot>: [Namen] }, no: [Namen], open: [Namen] }
function dayStats(w, day) {
  const range = isRangeWeek(w);
  // Zeitraum-Umfrage: volle Stunden von 12 bis 23 Uhr als Spalten (leere fallen in der Übersicht weg)
  const slots = Object.fromEntries((range ? halfHours(12, 23).filter((x) => x.endsWith(":00")) : SLOTS[day.kind] || SLOTS.scrim).map((s) => [s, []]));
  const no = [], answered = new Set(), ranges = [];
  // Stimmen von fest zugeordneten Konten zuerst: Ist ein Spieler doppelt da (alter Verklicker bei "Ich bin"),
  // zählt seine eigene Stimme
  const fixed = (v) => (v && v.email && links()[v.email] ? 1 : 0);
  for (const v of Object.values(w.votes || {}).sort((a, b) => fixed(b) - fixed(a))) {
    const pid = votePid(v);
    if (!pid) continue;   // nur Stimmen von Spielern zählen (Managerin, "spiele nicht mit" zählen nicht)
    const picks = (v.picks || {})[day.date];
    if (!picks || !picks.length) continue;
    if (answered.has(pid)) continue;   // derselbe Spieler doppelt (früher verklickt): nur einmal zählen
    answered.add(pid);
    if (picks.includes("no")) { no.push(voteName(v)); continue; }
    if (range) {
      ranges.push({ name: voteName(v), text: rangeText(picks) });
      for (const s of Object.keys(slots)) if (covers(picks, s)) slots[s].push(voteName(v));
    } else for (const s of picks) if (slots[s]) slots[s].push(voteName(v));
  }
  // Noch offen: Spieler im Roster (Stamm und Subs), die für diesen Tag nichts angegeben haben
  const open = S.players.filter((p) => p.status !== "staff" && !answered.has(p.id)).map((p) => p.name);
  return { slots, no, open, ranges };
}
// ---------- Aufstellung pro Termin (Wunsch Tim, 22.11.2026) ----------
// Wer spielt? Von Hand gewählt (entry.lineup = [playerId, …]), sonst aus der Umfrage: alle, die genau zur Uhrzeit des
// Termins können. Jeder Termin zählt für sich (20 Uhr und 21 Uhr am selben Tag können verschieden sein). Steht die Uhrzeit
// nicht in der Umfrage (z. B. 20:30), wählt ein Admin von Hand. Mehr als 5 verfügbar: ebenfalls von Hand.
export const TEAM_SIZE = 5;
const hasLineup = (e) => !isRest(e) && !noMatchType(e.type) && e.status !== "cancelled";
function slotFor(day, time) {
  const slots = SLOTS[day.kind] || SLOTS.scrim;
  const t = (x) => (x.includes(":") ? x : x + ":00").padStart(5, "0");
  return slots.find((x) => t(x) === String(time || "")) || null;   // nur ein genauer Treffer zählt
}
// Spieler-IDs, die laut Umfrage zum Termin können (in Reihenfolge des Rosters: Stamm vor Subs)
export function availableFor(w, e) {
  const day = (w.days || []).find((d) => d.date === e.date);
  if (!day) return [];
  const range = isRangeWeek(w);
  const slot = range ? e.time : slotFor(day, e.time), ids = new Set();
  if (!slot || (range && toMin(e.time) === null)) return [];
  // Wie in der Übersicht: pro Spieler zählt nur eine Stimme (die des fest zugeordneten Kontos zuerst, nur mit Angabe
  // für diesen Tag). Sonst würde eine alte, verklickte Stimme den Spieler zusätzlich zu einer anderen Uhrzeit eintragen.
  const fixed = (v) => (v && v.email && links()[v.email] ? 1 : 0), seen = new Set();
  for (const v of Object.values(w.votes || {}).sort((a, b) => fixed(b) - fixed(a))) {
    const pid = votePid(v), picks = (v.picks || {})[e.date] || [];
    if (!pid || !picks.length || seen.has(pid)) continue;
    seen.add(pid);
    if ((range ? covers(picks, e.time) : picks.includes(slot)) && S.players.some((p) => p.id === pid && p.status !== "staff")) ids.add(pid);
  }
  const rank = (id) => ({ sub: 1, trial: 2 }[(S.players.find((p) => p.id === id) || {}).status] || 0);   // Stamm, dann Subs, dann Trials
  return [...ids].sort((a, b) => rank(a) - rank(b) || playerName(a).localeCompare(playerName(b), "de"));
}
// { ids, manual, need, avail, noSlot }: need = true, wenn mehr als 5 können und noch keiner gewählt hat;
// noSlot = die Uhrzeit steht nicht in der Umfrage (dann gibt es keine Aufstellung aus der Umfrage)
// Absagen (e.out = [playerId, …], "Ich kann doch nicht", seit 22.11.2026): Wer abgesagt hat, zählt nicht mehr als verfügbar.
// Fällt jemand aus einer von Hand gewählten Aufstellung, rückt der Nächste nach, der laut Umfrage auch kann (subs).
export function lineupOf(w, e) {
  const out = new Set(Array.isArray(e.out) ? e.out : []);
  if (!hasLineup(e)) return { ids: [], manual: false, need: false, avail: [], noSlot: false, out: [...out], subs: [] };
  const day = (w.days || []).find((d) => d.date === e.date);
  const noSlot = Boolean(day) && !isRangeWeek(w) && !slotFor(day, e.time);
  const avail = availableFor(w, e).filter((id) => !out.has(id));
  const base = { avail, noSlot, out: [...out].filter((id) => S.players.some((p) => p.id === id)), subs: [] };
  const raw = Array.isArray(e.lineup) && e.lineup.length ? e.lineup.filter((id) => S.players.some((p) => p.id === id)) : null;
  if (raw) {
    const ids = raw.filter((id) => !out.has(id)), subs = [];
    for (const id of avail) {
      if (ids.length >= raw.length) break;
      if (!ids.includes(id)) { ids.push(id); subs.push(id); }
    }
    return { ...base, ids, manual: true, need: false, subs };
  }
  if (avail.length > TEAM_SIZE) return { ...base, ids: [], manual: false, need: true };
  return { ...base, ids: avail, manual: false, need: false };
}
export const lineupNames = (ids) => ids.map(playerName).filter(Boolean).sort((a, b) => a.localeCompare(b, "de"));
// Für das Match-Formular: geplante Aufstellung eines Tages (erster Termin mit Spielern)
export function plannedLineup(date) {
  const w = weekOf(mondayOf(date));
  if (!w) return [];
  for (const e of (w.plan || []).filter((x) => x.date === date).sort(byTime)) {
    const l = lineupOf(w, e);
    if (l.ids.length) return l.ids;
  }
  return [];
}

// Wer hat noch nicht (ganz) abgestimmt? [{ name, open: Tage ohne Angabe, all: gar nichts angegeben }] (für die Erinnerung)
export function missingVoters(w) {
  const days = (w.days || []).map((d) => d.date);
  if (!days.length) return [];
  const fixed = (v) => (v && v.email && links()[v.email] ? 1 : 0), byPid = new Map();
  for (const v of Object.values(w.votes || {}).sort((a, b) => fixed(b) - fixed(a))) {
    const pid = votePid(v);
    if (!pid) continue;
    const got = byPid.get(pid) || new Set();
    for (const d of days) if (((v.picks || {})[d] || []).length) got.add(d);
    byPid.set(pid, got);
  }
  return S.players.filter((p) => p.status !== "staff").map((p) => {
    const n = days.length - ((byPid.get(p.id) || new Set()).size);
    return { name: p.name, open: n, all: n === days.length, sub: p.status === "sub", discordId: /^\d{17,20}$/.test(p.discordId || "") ? p.discordId : "" };
  }).filter((x) => x.open > 0).sort((a, b) => b.open - a.open || a.name.localeCompare(b.name, "de"));
}

// Bester Zeitpunkt eines Tages (für den Vorschlag beim Planen)
function bestSlot(w, day) {
  const st = dayStats(w, day);
  let best = null;
  for (const [s, names] of Object.entries(st.slots)) if (!best || names.length > best.n) best = { slot: s, n: names.length };
  return best && best.n ? best : null;
}

// Welches Match gehört zu einem Plan-Eintrag? Von Hand gewählt (match = ID), keins (match = "none"), sonst automatisch:
// Match am selben Tag mit derselben Art; gleicher Gegner zuerst; bei mehreren Terminen derselben Art der Reihe nach.
export function linkedMatch(entry, w) {
  if (entry.status === "cancelled" || entry.match === "none" || noMatchType(entry.type) || isRest(entry)) return null;
  if (entry.match) return S.matches.find((m) => m.id === entry.match) || null;
  const plan = (w.plan || []).filter((e) => e.status !== "cancelled");
  // Matches, die schon von Hand einem Termin zugeordnet sind, fallen weg
  const taken = new Set(plan.filter((e) => e.match && e.match !== "none").map((e) => e.match));
  // planNone: beim Eintragen "nicht mit dem Plan verknüpfen" gewählt (seit 22.11.2026)
  const pool = S.matches.filter((m) => m.date === entry.date && norm(m.type) === norm(entry.type) && !taken.has(m.id) && !m.planNone)
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  // Alle automatischen Termine dieses Tages und dieser Art: erst die mit passendem Gegner, dann der Reihe nach
  const autos = plan.filter((e) => !e.match && e.date === entry.date && e.type === entry.type).sort(byTime);
  const got = new Map();
  for (const e of autos) {
    if (!e.opponent) continue;
    const i = pool.findIndex((m) => norm(m.opponent) === norm(e.opponent));
    if (i >= 0) got.set(e, pool.splice(i, 1)[0]);
  }
  for (const e of autos) if (!got.has(e) && pool.length) got.set(e, pool.shift());
  return got.get(entry) || null;
}

// ---------- Match-Formular: zu welchem Termin gehört ein Match? (Wunsch Tim, 22.11.2026) ----------
const entryLabel = (e) => `${dayLabel(e.date)}${e.time ? " " + e.time : ""} · ${e.type}${e.opponent ? " vs " + e.opponent : ""}`;
// Die Woche (Plan) zu einem Datum und ihre Termine an diesem Tag, an denen ein Match hängen kann
export function planFor(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return null;
  const w = weekOf(mondayOf(date));
  if (!w) return null;
  const entries = (w.plan || []).filter((e) => e.date === date && !isRest(e) && !noMatchType(e.type) && e.status !== "cancelled").sort(byTime);
  return { w, entries: entries.map((e) => ({ id: e.id, label: entryLabel(e), taken: (() => { const m = linkedMatch(e, w); return m ? m.id : null; })(), manual: Boolean(e.match && e.match !== "none") })) };
}
// Wo landet ein Match automatisch? match = { id, date, type, opponent, createdAt }. Rechnet mit dem Match, als wäre es gespeichert.
export function autoEntryFor(match) {
  const p = planFor(match.date);
  if (!p) return null;
  const keep = S.matches;
  try {
    S.matches = [...keep.filter((m) => m.id !== match.id), { ...match, planNone: false }];
    const e = (p.w.plan || []).find((x) => { const m = linkedMatch(x, p.w); return m && m.id === match.id; });
    return e ? { id: e.id, label: entryLabel(e), manual: Boolean(e.match && e.match !== "none") } : null;
  } finally { S.matches = keep; }
}
// Nach dem Speichern: Wahl aus dem Formular in den Plan schreiben.
// choice: "" = automatisch, "none" = nicht verknüpfen, "extra" = als neuen Termin anlegen, sonst die ID eines Termins
export async function linkMatchToPlan({ id, date, oldDate, choice, type, opponent, time }) {
  for (const d of [...new Set([oldDate, date].filter(Boolean))]) {
    const p = planFor(d);
    if (!p) continue;
    const w = p.w;
    let plan = (w.plan || []).map((e) => (e.match === id && e.id !== choice ? { ...e, match: null } : e));   // alte Zuordnung lösen
    if (d === date) {
      if (choice === "extra") {
        plan.push({ id: "e" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), date, time: time || "", type: type || "Scrim",
          opponent: opponent || "", note: "Extra-Scrim", status: "planned", match: id, extra: true });
      } else if (choice && choice !== "none") {
        plan = plan.map((e) => (e.id === choice ? { ...e, match: id } : e));
      }
    }
    if (JSON.stringify(plan) !== JSON.stringify(w.plan || [])) { await change("weeks", w.id, { plan }); refreshSoon(w.id); }
  }
}

// ---------- Ansicht ----------
export function planView(id) {
  const thisWeek = mondayOf(isoDate(new Date()));
  let start = id ? fromCompact(id) : thisWeek;
  if (!id && !weekOf(thisWeek) && weekOf(addDays(thisWeek, 7))) start = addDays(thisWeek, 7);   // nächste Woche hat schon eine Umfrage
  start = mondayOf(start);
  const w = weekOf(start);
  const nav = `<div class="wk-nav">
      <a class="btn small" href="${planLink(addDays(start, -7))}" aria-label="Vorherige Woche"><i class="goback" aria-hidden="true"></i></a>
      <div class="wk-title"><b>${esc(weekLabel(start))}</b>${start === thisWeek ? '<span class="tag">diese Woche</span>' : start === addDays(thisWeek, 7) ? '<span class="tag">nächste Woche</span>' : ""}</div>
      <a class="btn small" href="${planLink(addDays(start, 7))}" aria-label="Nächste Woche"><i class="go" aria-hidden="true"></i></a>
    </div>`;
  const head = `<div class="view-head"><div><div class="eyebrow">Team</div><h1>Planung</h1>
    <p>Umfrage „Wann könnt ihr?“ für die Woche, darunter der Wochenplan und die Wochenziele. Abstimmen und Ziele anlegen können alle, Umfrage und Plan erstellt ein Admin.</p></div></div>`;
  if (!S.loaded.weeks) return head + nav + '<p class="loading">Lade Planung …</p>';
  // Wochenrückblick: bei vergangenen Wochen ganz oben, sonst unter dem Plan (nur wenn es Matches in der Woche gibt)
  const recap = S.loaded.matches ? recapPanel(start, w) : "";
  const over = addDays(start, 6) < isoDate(new Date());
  // Wochenziele (js/views/goals.js): gibt es für jede Woche, auch ohne Umfrage
  const goals = goalsPanel(start);
  if (!w) return head + nav + (over ? recap + goals : "") + (S.isAdmin ? createPanel(start) : '<div class="empty"><h2>Noch keine Umfrage</h2><p>Für diese Woche hat noch niemand eine Umfrage erstellt.</p></div>') + (over ? "" : goals + recap);
  if (over) return head + nav + recap + goals + planPanel(w) + (isRangeWeek(w) ? boardPanel(w) : overviewPanel(w) + votePanel(w)) + (S.isAdmin ? adminPanel(w) : "");
  return head + nav + (isRangeWeek(w) ? boardPanel(w) : votePanel(w) + overviewPanel(w)) + planPanel(w) + goals + recap + (S.isAdmin ? adminPanel(w) : "");
}

// ---------- Wochenrückblick (js/recap.js) ----------
const rec = (t) => `${t.w}–${t.l}${t.d ? "–" + t.d : ""}`;
function recapPanel(start, w) {
  const r = weekRecap(start, w);
  if (!r) return "";
  const s = r.sum;
  const res = r.results.map(({ m, r: x }) => `<a class="rc-row" href="#match-${esc(m.id)}">
      <span class="res-dot ${x}" aria-hidden="true"></span><b>${esc(dayLabel(m.date))}</b>
      <span class="rc-what"><span class="tag">${esc(m.type || "Match")}</span> ${esc(m.map || "Map?")} <span class="muted">vs ${esc(m.opponent || "?")}</span></span>
      <span class="rc-score ${x}">${x === "Q" ? "offen" : `${esc(m.scoreUs)}:${esc(m.scoreThem)}`}</span></a>`).join("");
  const kv = (label, value) => `<div class="rc-kv"><span>${label}</span><b>${value}</b></div>`;
  const facts = [
    kv("Bilanz", `${rec(s)}${s.wr === null ? "" : ` <small class="muted">${pct(s.wr)}</small>`}`),
    s.diff !== null ? kv("Ø Rundendiff.", signed1(s.diff)) : "",
    s.pistolN ? kv("Pistols", `${s.pistolW}/${s.pistolN}`) : "",
    r.prev ? kv("Vorwoche", rec(r.prev)) : "",
  ].join("");
  const types = r.byType.length > 1 ? `<p class="hint">${r.byType.map((t) => `${esc(t.type)} ${rec(t)}`).join(" · ")}</p>` : "";
  const people = [
    r.mvp ? `<p class="rc-mvp">🏆 <b>Spieler der Woche: ${esc(r.mvp.name)}</b> · K/D ${fmt2(r.mvp.kd)} · ${r.mvp.kills} Kills in ${r.mvp.n} ${r.mvp.n === 1 ? "Match" : "Matches"}</p>` : "",
    [r.topKills ? `Meiste Kills: <b>${esc(r.topKills.name)}</b> (${r.topKills.kills})` : "", r.topFb ? `Meiste First Bloods: <b>${esc(r.topFb.name)}</b> (${r.topFb.fb})` : ""].filter(Boolean).join(" · "),
  ].filter(Boolean).map((x) => (x.startsWith("<p") ? x : `<p class="hint">${x}</p>`)).join("");
  const mapBits = [r.most ? `meistgespielt <b>${esc(r.most.name)}</b> (${r.most.n}×, ${rec(r.most)})` : "", r.best && (!r.most || r.best.key !== r.most.key) ? `beste <b>${esc(r.best.name)}</b> (${rec(r.best)})` : ""].filter(Boolean).join(" · ");
  const pc = (d) => `${d > 0 ? "+" : "−"}${Math.abs(Math.round(d * 100))} %`;
  const formLine = r.form.length ? `Form (KPR letzte 5 Matches): ${r.form.map((x) => `<span class="form ${x.dir}">${x.dir === "up" ? "↑" : "↓"} ${esc(x.name)} ${pc(x.delta)}</span>`).join(" · ")}` : "";
  const planLine = r.plan ? `Plan: ${r.plan.played} von ${r.plan.total} ${r.plan.total === 1 ? "Termin" : "Terminen"} gespielt${r.plan.cancelled ? ` · ${r.plan.cancelled} abgesagt` : ""}${r.plan.rest ? ` · ${r.plan.rest} ${r.plan.rest === 1 ? "Ruhetag" : "Ruhetage"}` : ""}` : "";
  const when = (t) => (t ? fmtDate(isoDate(new Date(t))).full : "");
  const btn = S.isAdmin && planHookOn()
    ? `<div class="actions"><button class="btn" type="button" data-action="plan-post-recap" data-start="${start}"${busy ? " disabled" : ""}>Rückblick in Discord posten</button></div>
      ${recapPostedAt(start) ? `<p class="hint">Zuletzt gepostet am ${esc(when(recapPostedAt(start)))}.</p>` : ""}` : "";
  return `<section class="panel rc"><div class="panel-head"><h2>Wochenrückblick</h2><span class="hint">${r.list.length} ${r.list.length === 1 ? "Match" : "Matches"}</span></div>
    <div class="panel-body">
      <div class="rc-facts">${facts}</div>${types}
      <div class="rc-list">${res}</div>
      ${people}
      ${mapBits ? `<p class="hint">Maps: ${mapBits}</p>` : ""}
      ${formLine ? `<p class="hint">${formLine}</p>` : ""}
      ${planLine ? `<p class="hint">${planLine}</p>` : ""}
      ${btn}
    </div></section>`;
}

function createPanel(start) {
  if (!creating) {
    return `<div class="empty"><h2>Noch keine Umfrage</h2><p>Erstelle die Umfrage für diese Woche. Danach stimmen alle ab, und du planst anhand der Antworten.</p>
      <button class="btn primary" type="button" data-action="plan-create-open">Umfrage erstellen</button></div>`;
  }
  const rows = [0, 1, 2, 3, 4, 5, 6].map((i) => {
    const date = addDays(start, i), sat = i === 5;
    return `<div class="pc-day"><label class="check"><input type="checkbox" name="day" value="${date}" checked> <b>${esc(dayLabel(date))}</b></label>
      <input type="text" name="kind-${date}" list="dl-kinds" maxlength="30" value="${sat ? "Premier" : "Scrim"}" aria-label="Art am ${esc(dayLabel(date))}" autocomplete="off"></div>`;
  }).join("");
  return `<section class="panel"><div class="panel-head"><h2>Umfrage erstellen</h2><span class="hint">${esc(weekLabel(start))}</span></div>
    <div class="panel-body">
      <form class="pc-form" data-form="plan-create" data-start="${start}" novalidate>
        <p class="hint">Welche Tage sollen in die Umfrage, und was macht ihr da? Vorschläge: Scrim, Premier, VOD-Review, Taktik … oder einfach selbst etwas eintippen. Jeder gibt dann pro Tag an, von wann bis wann er kann (12 bis 24 Uhr).</p>
        ${rows}
        <datalist id="dl-kinds">${KIND_SUGGEST.map((k) => `<option value="${esc(k)}"></option>`).join("")}</datalist>
        <div class="actions"><button class="btn primary" type="submit"${busy ? " disabled" : ""}>Umfrage starten</button>
          <button class="btn" type="button" data-action="plan-create-cancel">Abbrechen</button></div>
        <p class="hint">${scheduleHookOn() ? "Die Umfrage wird danach automatisch in Discord angekündigt." : "Tipp: Im Tab „Team“ unter „Discord“ lässt sich ein Planungs-Kanal eintragen. Dann kündigt die App die Umfrage dort an."}</p>
      </form>
    </div></section>`;
}

// Umfrage mit Zeitraum (Look seit 20.12.2026, Wunsch Tim): eine Zeile pro Tag von 12 bis 24 Uhr. Die Zahl zeigt, wie viele
// ab dieser Stunde mindestens eine Stunde können (grün = mindestens FULL), der Strich darunter ist der eigene Zeitraum.
// Ein Tipp auf einen Tag öffnet ihn unter den Zeilen: dort steht die eigene Eingabe und wer wann kann.
const HOURS = halfHours(12, 23).filter((x) => x.endsWith(":00"));
const hourEnd = (t) => String(Number(t.slice(0, 2)) + 1);
// Aufeinanderfolgende Stunden zusammenfassen: ["19:00", "20:00", "22:00"] -> "19–21 Uhr und 22–23 Uhr"
function spans(hours) {
  const out = [];
  for (const h of hours) {
    const last = out[out.length - 1];
    if (last && last[1] === String(Number(h.slice(0, 2)))) last[1] = hourEnd(h);
    else out.push([String(Number(h.slice(0, 2))), hourEnd(h)]);
  }
  return out.map(([a, b]) => `${a}–${b} Uhr`).join(" und ");
}
function bestText(st) {
  const ok = HOURS.filter((h) => st.slots[h].length >= FULL);
  if (ok.length) return { ok: true, text: `Mindestens ${FULL} können: ${spans(ok)}` };
  const max = Math.max(...HOURS.map((h) => st.slots[h].length));
  if (!max) return { ok: false, text: "Noch keine Zeiträume" };
  return { ok: false, text: `Noch keine ${FULL}. Am meisten (${max}): ${spans(HOURS.filter((h) => st.slots[h].length === max))}` };
}

function boardPanel(w) {
  const days = w.days || [];
  const me = myPlayer(w), linked = myLink(), votes = Boolean(me && me !== "none");
  const picks = votes ? ((w.votes || {})[uid()] || {}).picks || {} : {};
  const today = isoDate(new Date());
  const todo = (d) => votes && d.date >= today && !(picks[d.date] || []).length;   // kommender Tag, noch nichts angegeben
  if (!days.length) return '<section class="panel"><div class="panel-head"><h2>Wann könnt ihr?</h2></div><div class="panel-body"><p class="hint">Keine Tage in dieser Umfrage.</p></div></section>';
  // Offener Tag: der angetippte, sonst der erste, der noch fehlt, sonst heute bzw. der nächste
  if (!days.some((d) => d.date === openDay)) openDay = (days.find(todo) || days.find((d) => d.date >= today) || days[0]).date;

  const stats = new Map(days.map((d) => [d.date, dayStats(w, d)]));
  const restOn = (date) => (w.plan || []).some((e) => isRest(e) && e.date === date);
  const full = days.filter((d) => HOURS.some((h) => stats.get(d.date).slots[h].length >= FULL)).length;
  const pos = (t) => (toMin(t) - 12 * 60) / (12 * 60) * 100;

  const rows = days.map((day) => {
    const st = stats.get(day.date), mine = picks[day.date] || [], r = rangeOf(mine.find((x) => rangeOf(x))), no = mine.includes("no");
    const f = fmtDate(day.date), open = day.date === openDay;
    const own = !votes ? "" : no ? "du kannst nicht" : r ? `du kannst ${r.from} bis ${r.to}` : "du hast noch nichts angegeben";
    const line = !votes ? "" : r ? `<i style="left:${pos(r.from)}%;width:${pos(r.to) - pos(r.from)}%"></i>` : no ? '<i class="no"></i>' : todo(day) ? '<i class="todo"></i>' : "";
    return `<button class="vb-row" type="button" id="vb-${day.date}" data-action="plan-day" data-date="${day.date}" aria-pressed="${open}" aria-label="${esc([dayLabel(day.date), kindLabel(day.kind), own, bestText(st).text].filter(Boolean).join(", "))}">
      <span class="vb-day"><b>${esc(f.wd.slice(0, 2))}</b><small>${esc(f.day)}</small></span>
      <span class="vb-strip"><span class="vb-cells">${HOURS.map((h) => { const n = st.slots[h].length; return `<span class="${n >= FULL ? "ok" : "n" + n}">${n || ""}</span>`; }).join("")}</span><span class="vb-line">${line}</span></span></button>`;
  }).join("");

  const day = days.find((d) => d.date === openDay), st = stats.get(day.date), best = bestText(st);
  const mine = picks[day.date] || [], no = mine.includes("no"), r = rangeOf(mine.find((x) => rangeOf(x)));
  const sel = (part, list, cur) => `<select id="pr-${part}-${day.date}" data-change="plan-range" data-week="${esc(w.id)}" data-date="${day.date}" aria-label="${part === "from" ? "ab" : "bis"} am ${esc(dayLabel(day.date))}"${no ? " disabled" : ""}>
      <option value="">${part === "from" ? "ab …" : "bis …"}</option>${list.map((t) => `<option value="${t}"${t === cur ? " selected" : ""}>${t}</option>`).join("")}</select>`;
  // Nach dem Speichern: ein Knopf zum nächsten Tag, der noch fehlt (erst danach, dann wieder von vorn)
  const missing = days.filter((d) => d.date !== day.date && todo(d)), nextDay = missing.find((d) => d.date > day.date) || missing[0];
  const form = !votes ? "" : `<div class="vb-form">${sel("from", RANGE_FROM, r && r.from)}${sel("to", RANGE_TO, r && r.to)}
        <button class="chip-btn no" type="button" id="pr-no-${day.date}" data-action="plan-pick" data-week="${esc(w.id)}" data-date="${day.date}" data-slot="no" aria-pressed="${no}">kann nicht</button></div>
      <div class="vb-state">${no ? '<span class="st-x">✗ kann nicht, gespeichert</span>' : r ? '<span class="st-ok">✓ gespeichert</span>' : '<span class="vb-open">Wähl „ab“ und „bis“, dann wird gespeichert.</span>'}
        ${(no || r) && nextDay ? `<button class="btn small" type="button" data-action="plan-day" data-date="${nextDay.date}">Weiter: ${esc(dayLabel(nextDay.date))}</button>` : ""}</div>`;
  const detail = `<div class="vb-detail" id="vb-detail"><div class="vb-top"><h3>${esc(dayLabel(day.date))}</h3><span class="tag">${esc(kindLabel(day.kind))}</span>${restOn(day.date) ? '<span class="tag rest">Ruhetag</span>' : ""}</div>
      ${form}<p class="vb-best${best.ok ? " ok" : ""}">${esc(best.text)}</p>
      ${st.ranges.length ? `<ul class="vb-people">${st.ranges.map((x) => `<li><span>${esc(x.name)}</span><b>${esc(x.text)}</b></li>`).join("")}</ul>` : ""}
      ${st.no.length ? `<p class="vb-extra"><span class="st-x">kann nicht:</span> ${st.no.map(esc).join(", ")}</p>` : ""}
      ${st.open.length ? `<p class="vb-extra">noch offen: ${st.open.map(esc).join(", ")}</p>` : ""}</div>`;

  const note = !me ? '<p class="hint">Wähl zuerst aus, wer du im Roster bist. Das merkt sich die App. (Ein Admin kann dein Konto im Tab „Team“ auch fest zuordnen.)</p>'
    : me === "none" && !linked ? '<p class="hint">Du spielst nicht mit, deshalb gibt es für dich nichts abzustimmen.</p>' : "";
  return `<section class="panel vb"><div class="panel-head"><h2>Wann könnt ihr?</h2><span class="hint">${votedCount(w)} abgestimmt</span></div>
    <div class="panel-body">${whoBox(w, me, linked)}${note}
      <p class="vb-sum"><b>${full}</b> ${full === 1 ? "Tag" : "Tage"} mit mindestens ${FULL} Leuten</p>
      <div class="vb-grid"><div><div class="vb-axis" aria-hidden="true"><span></span><span>${[12, 14, 16, 18, 20, 22].map((h) => `<i>${h}</i>`).join("")}</span></div>
        <div class="vb-rows">${rows}</div>
        <p class="vb-legend">${votes ? '<span><i class="own"></i>dein Zeitraum</span><span><i class="no"></i>du kannst nicht</span><span><i class="todo"></i>fehlt noch</span>' : ""}<span><i class="ok"></i>mindestens ${FULL}</span><span>Zahl = wie viele</span></p></div>
        ${detail}</div>
      <p class="hint">Für einen Termin zählst du, wenn du ab dessen Beginn mindestens eine Stunde Zeit hast.</p></div></section>`;
}

const votedCount = (w) => new Set(Object.values(w.votes || {}).filter((v) => v && votePid(v) && Object.values(v.picks || {}).some((p) => p && p.length)).map(votePid)).size;

// "Du stimmst ab als …" bzw. die Auswahl "Ich bin"
function whoBox(w, me, linked) {
  const players = S.players.filter((p) => p.status !== "staff").sort((a, b) => a.name.localeCompare(b.name, "de"));
  // Ist das Konto im Tab "Team" fest zugeordnet, gibt es nichts zu wählen. Sonst "Ich bin" als Notlösung:
  // Spieler, die schon einem anderen Konto gehören, lassen sich dort nicht wählen.
  const taken = new Set(Object.values(links()).filter((id) => !isStaff(id)));
  return linked
    ? `<p class="pv-me-fixed">${staff(linked) ? `Du bist als <b>${esc(staffLabel(linked))}</b> eingetragen.` : `Du stimmst ab als <b>${esc(playerName(linked) || "?")}</b>.`}</p>`
    : `<label class="field pv-me"><span>Ich bin</span>
      <select data-change="plan-me" data-week="${esc(w.id)}">
        <option value=""${me ? "" : " selected"}>Bitte wählen …</option>
        ${players.map((p) => `<option value="${esc(p.id)}"${me === p.id ? " selected" : ""}${taken.has(p.id) ? " disabled" : ""}>${esc(p.name)}${taken.has(p.id) ? " (anderes Konto)" : ""}</option>`).join("")}
        <option value="none"${me === "none" ? " selected" : ""}>Ich spiele nicht mit</option>
      </select></label>`;
}

// Ältere Umfragen: einzelne Uhrzeiten antippen
function votePanel(w) {
  const me = myPlayer(w), linked = myLink();
  let body;
  if (!me) body = '<p class="hint">Wähl zuerst aus, wer du im Roster bist. Das merkt sich die App. (Ein Admin kann dein Konto im Tab „Team“ auch fest zuordnen.)</p>';
  else if (me === "none") body = `<p class="hint">${staff(linked) ? `Als ${esc(staffLabel(linked))} stimmst du nicht mit ab.` : "Du spielst nicht mit, deshalb gibt es für dich nichts abzustimmen."} Unten siehst du, wer wann kann.</p>`;
  else {
    const picks = ((w.votes || {})[uid()] || {}).picks || {};
    body = `<div class="pv-days">${(w.days || []).map((day) => {
      const mine = picks[day.date] || [];
      const chip = (slot, label, cls = "") => `<button class="chip-btn${cls}" type="button" data-action="plan-pick" data-week="${esc(w.id)}" data-date="${day.date}" data-slot="${slot}" aria-pressed="${mine.includes(slot)}">${label}</button>`;
      return `<div class="pv-day"><div class="pv-label"><b>${esc(dayLabel(day.date))}</b><span class="tag">${esc(kindLabel(day.kind))}</span></div>
        <div class="chips">${(SLOTS[day.kind] || SLOTS.scrim).map((s) => chip(s, slotLabel(s))).join("")}${chip("no", "kann nicht", " no")}</div></div>`;
    }).join("")}</div>
    <p class="hint">Alle Uhrzeiten antippen, zu denen du kannst (mehrere gehen). Gespeichert wird sofort.</p>`;
  }
  return `<section class="panel"><div class="panel-head"><h2>Abstimmen</h2><span class="hint">${votedCount(w)} abgestimmt</span></div>
    <div class="panel-body">${whoBox(w, me, linked)}${body}</div></section>`;
}

function overviewPanel(w) {
  const days = (w.days || []).map((day) => {
    const st = dayStats(w, day);
    const shown = Object.entries(st.slots);
    const slots = shown.map(([s, names]) => `<div class="ov-slot${names.length >= FULL ? " ok" : ""}">
        <div class="ov-time">${esc(slotLabel(s))} <b>${names.length}</b></div>
        <div class="ov-names">${names.length ? names.map(esc).join(", ") : "–"}</div></div>`).join("");
    const rest = (w.plan || []).some((e) => isRest(e) && e.date === day.date);
    return `<div class="ov-day"><div class="pv-label"><b>${esc(dayLabel(day.date))}</b><span class="tag">${esc(kindLabel(day.kind))}</span>${rest ? '<span class="tag rest">Ruhetag</span>' : ""}</div>
      <div class="ov-slots">${slots}</div>
      ${st.no.length ? `<div class="ov-extra"><span class="st-x">kann nicht:</span> ${st.no.map(esc).join(", ")}</div>` : ""}
      ${st.open.length ? `<div class="ov-extra muted">noch offen: ${st.open.map(esc).join(", ")}</div>` : ""}</div>`;
  }).join("");
  return `<section class="panel"><div class="panel-head"><h2>Wer kann wann?</h2><span class="hint">grün = mindestens ${FULL}</span></div>
    <div class="panel-body ov">${days || '<p class="hint">Keine Tage in dieser Umfrage.</p>'}</div></section>`;
}

// Ruhetag eintragen oder ändern: nur Tag und Notiz
function restForm(w, e) {
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(w.start, i));
  // Vorschlag für einen neuen Ruhetag: erster Tag der Woche, an dem noch nichts geplant ist
  const busyDays = new Set((w.plan || []).map((x) => x.date));
  const date = e ? e.date : days.find((d) => !busyDays.has(d)) || days[days.length - 1];
  return `<form class="pe-form" data-form="plan-entry" data-week="${esc(w.id)}" data-id="${e ? esc(e.id) : "new"}" novalidate>
      <input type="hidden" name="type" value="${REST}">
      <label class="field"><span>Ruhetag am</span><select name="date">${days.map((d) => `<option value="${d}"${d === date ? " selected" : ""}>${esc(dayLabel(d))}</option>`).join("")}</select></label>
      <label class="field wide"><span>Notiz (freiwillig)</span><input type="text" name="note" maxlength="120" value="${esc(e ? e.note || "" : "")}" placeholder="z. B. Pause vor Premier" autocomplete="off"></label>
      <div class="actions wide"><button class="btn primary" type="submit">${e ? "Speichern" : "Ruhetag eintragen"}</button>
        <button class="btn" type="button" data-action="plan-entry-cancel">Abbrechen</button>
        ${e ? `<button class="btn danger" type="button" data-action="plan-entry-delete" data-week="${esc(w.id)}" data-id="${esc(e.id)}">Ruhetag löschen</button>` : ""}</div>
    </form>`;
}

function entryForm(w, e) {
  if (isRest(e)) return restForm(w, e);
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(w.start, i));
  const date = e ? e.date : ((w.days || [])[0] || {}).date || w.start;
  const day = (w.days || []).find((d) => d.date === date);
  const best = day ? bestSlot(w, day) : null;
  const time = e ? e.time : best ? (best.slot.includes(":") ? best.slot : best.slot + ":00") : "19:00";
  const type = e ? e.type : day ? kindLabel(day.kind) : "Scrim";
  const matchesThatDay = S.matches.filter((m) => m.date === date);
  const opts = (list, cur) => list.map((x) => `<option value="${esc(x)}"${x === cur ? " selected" : ""}>${esc(x)}</option>`).join("");
  const oppList = [...new Set(S.matches.map((m) => String(m.opponent || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, "de"));
  return `<form class="pe-form" data-form="plan-entry" data-week="${esc(w.id)}" data-id="${e ? esc(e.id) : "new"}" novalidate>
      <label class="field"><span>Tag</span><select name="date">${days.map((d) => `<option value="${d}"${d === date ? " selected" : ""}>${esc(dayLabel(d))}</option>`).join("")}</select></label>
      <label class="field"><span>Uhrzeit(en)</span><input type="text" name="time" class="time-in" inputmode="text" autocomplete="off" maxlength="40" value="${esc(time)}" placeholder="19:00, 20:30"></label>
      <label class="field"><span>Art</span><input type="text" name="type" list="dl-plan-types" maxlength="30" value="${esc(type)}" autocomplete="off"></label>
      <datalist id="dl-plan-types">${[...new Set([...KIND_SUGGEST, ...PLAN_TYPES])].map((k) => `<option value="${esc(k)}"></option>`).join("")}</datalist>
      <p class="hint wide">Mehrere Scrims am selben Tag: Uhrzeiten mit Komma trennen (z. B. <b>19:00, 20:30</b>), dann wird jede ein eigener Termin. Gegner genauso, in derselben Reihenfolge.</p>
      <label class="field wide"><span>Gegner (falls bekannt)</span><input type="text" name="opponent" list="dl-plan-opp" maxlength="40" value="${esc(e ? e.opponent || "" : "")}" autocomplete="off"></label>
      <datalist id="dl-plan-opp">${oppList.map((o) => `<option value="${esc(o)}"></option>`).join("")}</datalist>
      <label class="field wide"><span>Notiz</span><input type="text" name="note" maxlength="120" value="${esc(e ? e.note || "" : "")}" autocomplete="off"></label>
      ${e ? `<label class="field"><span>Status</span><select name="status">
          <option value="planned"${e.status !== "cancelled" ? " selected" : ""}>geplant / gespielt</option>
          <option value="cancelled"${e.status === "cancelled" ? " selected" : ""}>abgesagt (rotes X)</option></select></label>
        <label class="field wide"><span>Match</span><select name="match">
          <option value=""${!e.match ? " selected" : ""}>automatisch (gleicher Tag und Art)</option>
          <option value="none"${e.match === "none" ? " selected" : ""}>keins verknüpfen</option>
          ${matchesThatDay.map((m) => `<option value="${esc(m.id)}"${e.match === m.id ? " selected" : ""}>${esc(`${m.type || "Match"} · ${m.map || "Map?"} vs ${m.opponent || "?"} ${m.scoreUs ?? "?"}:${m.scoreThem ?? "?"}`)}</option>`).join("")}
        </select></label>` : ""}
      ${!e && best ? `<p class="hint wide">Vorschlag aus der Umfrage: ${esc((best.slot.includes(":") ? best.slot + " Uhr" : slotLabel(best.slot)))}, da können ${best.n}.</p>` : ""}
      <div class="actions wide"><button class="btn primary" type="submit">${e ? "Speichern" : "Termin eintragen"}</button>
        <button class="btn" type="button" data-action="plan-entry-cancel">Abbrechen</button>
        ${e ? `<button class="btn danger" type="button" data-action="plan-entry-delete" data-week="${esc(w.id)}" data-id="${esc(e.id)}">Termin löschen</button>` : ""}</div>
    </form>`;
}

function planPanel(w) {
  const plan = (w.plan || []).slice().sort(byTime);
  const todayIso = isoDate(new Date());
  // Ein Kasten pro Tag (Wunsch Tim, 22.11.2026): Mehrere Termine am selben Tag stehen untereinander im selben Kasten
  const item = (e) => {
    if (editId === e.id) return `<div class="pl-row editing">${entryForm(w, e)}</div>`;
    if (isRest(e)) {
      return `<div class="pl-row rest"><div class="pl-main"><div class="pl-when"><span>frei</span></div>
        <div class="pl-what"><span class="tag rest">Ruhetag</span>${e.note ? `<small>${esc(e.note)}</small>` : ""}</div></div>
        ${S.isAdmin ? `<button class="btn small ghost" type="button" data-action="plan-entry-edit" data-id="${esc(e.id)}">Bearbeiten</button>` : ""}</div>`;
    }
    const m = linkedMatch(e, w);
    let status;
    if (e.status === "cancelled") status = '<span class="pl-st st-x" title="Abgesagt">✗ abgesagt</span>';
    else if (m) {
      const r = result(m);
      status = `<a class="pl-st st-ok" href="#match-${esc(m.id)}" title="Zum Match">✓ ${r === "Q" ? "eingetragen" : `${esc(m.scoreUs)}:${esc(m.scoreThem)} ${esc(RES_LABEL[r])}`}</a>`;
    }
    else if (noMatchType(e.type)) status = "";
    else if (e.date < todayIso) status = '<span class="pl-st muted">noch kein Match eingetragen</span>';
    else status = '<span class="pl-st muted">geplant</span>';
    // Gegner steht oft erst am Spieltag fest (Wunsch Tim, 22.11.2026): schnell nachtragen, ohne den ganzen Termin zu öffnen.
    // Kennt die App den Gegner schon aus Matches, führt "Steckbrief" zu seiner Seite.
    const open = e.status !== "cancelled" && !m && !noMatchType(e.type) && e.date >= todayIso;
    // Gegner leer gelassen, Match später eingetragen: der Gegner aus dem Match steht dann im Plan (Wunsch Tim, 22.11.2026)
    const oppShown = e.opponent || (m && String(m.opponent || "").trim()) || "";
    const known = e.opponent && S.matches.some((x) => oppKey(x.opponent) === oppKey(e.opponent));
    const oppTools = oppId === e.id
      ? `<form class="pl-opp" data-form="plan-opp" data-week="${esc(w.id)}" data-id="${esc(e.id)}" novalidate>
          <input type="text" id="pl-opp-${esc(e.id)}" name="opponent" list="dl-plan-opp2" maxlength="40" value="${esc(e.opponent || "")}" placeholder="Gegner" autocomplete="off" aria-label="Gegner">
          <datalist id="dl-plan-opp2">${[...new Set(S.matches.map((x) => String(x.opponent || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, "de")).map((o) => `<option value="${esc(o)}"></option>`).join("")}</datalist>
          <button class="btn small primary" type="submit">OK</button><button class="btn small ghost" type="button" data-action="plan-opp-cancel">✕</button></form>`
      : open ? `<button class="btn small ghost" type="button" data-action="plan-opp" data-id="${esc(e.id)}">${e.opponent ? "Gegner ändern" : "+ Gegner"}</button>` : "";
    const scoutLink = known && !m && e.status !== "cancelled" ? `<a class="linkish pl-scout" href="#opponent-${esc(encodeURIComponent(e.opponent))}">🔎 Steckbrief</a>` : "";
    // Aufstellung: wer spielt (aus der Umfrage oder von Hand), bei mehr als 5 wählt ein Admin
    const lu = lineupOf(w, e);
    let lineupHtml = "", whoHtml = "", lineupBtn = "";
    if (lineupId === e.id) {
      const pool = [...lu.avail, ...S.players.filter((p) => p.status !== "staff" && !lu.avail.includes(p.id)).sort(byName).map((p) => p.id)];
      const chosen = new Set(lu.manual ? lu.ids : lu.ids.length ? lu.ids : lu.avail.slice(0, TEAM_SIZE));
      lineupHtml = `<form class="pl-lineup-form" data-form="plan-lineup" data-week="${esc(w.id)}" data-id="${esc(e.id)}" novalidate>
          <p class="hint">Wähl die ${TEAM_SIZE} Spieler.${lu.avail.length ? ` Oben die ${lu.avail.length}, die laut Umfrage um ${esc(e.time)} können.` : ""}</p>
          <div class="pl-pick">${pool.map((id) => `<label class="check${lu.avail.includes(id) ? "" : " muted"}"><input type="checkbox" name="p" value="${esc(id)}"${chosen.has(id) ? " checked" : ""}> ${esc(playerName(id))}${lu.avail.includes(id) ? "" : " <small>(nicht abgestimmt)</small>"}</label>`).join("")}</div>
          <div class="actions"><button class="btn small primary" type="submit">Speichern</button>
            <button class="btn small ghost" type="button" data-action="plan-lineup-cancel">Abbrechen</button>
            ${lu.manual ? '<button class="btn small ghost" type="button" data-action="plan-lineup-auto" data-week="' + esc(w.id) + '" data-id="' + esc(e.id) + '">Wieder aus der Umfrage</button>' : ""}</div></form>`;
    } else if (hasLineup(e) && (lu.ids.length || ((lu.need || S.isAdmin) && !m))) {
      const names = lineupNames(lu.ids);
      const text = lu.need ? `<b>${lu.avail.length} können</b> · Aufstellung noch wählen`
        : !lu.ids.length && lu.noSlot ? `<span class="muted">${esc(e.time || "Diese Uhrzeit")} stand nicht in der Umfrage · Aufstellung von Hand wählen</span>`
        : names.length ? `👥 ${lineupNames(lu.ids).map((n) => esc(n) + (lu.subs.some((id) => playerName(id) === n) ? ' <span class="tag">Ersatz</span>' : "")).join(", ")}${names.length < TEAM_SIZE ? ` <span class="muted">(noch ${TEAM_SIZE - names.length} offen)</span>` : ""}${lu.manual ? "" : ' <span class="muted">· aus der Umfrage</span>'}`
        : '<span class="muted">Noch niemand eingetragen</span>';
      const outLine = lu.out.length ? `<br><span class="st-x">✗ abgesagt:</span> ${lineupNames(lu.out).map(esc).join(", ")}` : "";
      // Die Namen stehen direkt unter Art und Gegner im Termin selbst (nicht unter den Knöpfen): Sonst sah es am Handy
      // so aus, als gehörten sie zum nächsten Termin (Tim, 22.11.2026)
      whoHtml = `<small class="pl-who${lu.need ? " need" : ""}">${text}${outLine}</small>`;
      lineupBtn = S.isAdmin ? `<button class="btn small ghost" type="button" data-action="plan-lineup" data-id="${esc(e.id)}">${lu.need ? "Aufstellung wählen" : "Aufstellung"}</button>` : "";
    }
    // "Ich kann doch nicht": für den Spieler selbst, wenn er aufgestellt ist oder laut Umfrage kann (nur bevorstehende Termine)
    const me = myPlayer(w);
    if (hasLineup(e) && me && me !== "none" && e.date >= todayIso && !m) {
      if (lu.out.includes(me)) lineupBtn += `<button class="btn small ghost" type="button" data-action="plan-in" data-week="${esc(w.id)}" data-id="${esc(e.id)}">Ich kann doch</button>`;
      else if (lu.ids.includes(me) || lu.avail.includes(me)) lineupBtn += `<button class="btn small danger" type="button" data-action="plan-out" data-week="${esc(w.id)}" data-id="${esc(e.id)}">Ich kann doch nicht</button>`;
    }
    const main = `<div class="pl-when"><b>${esc(e.time || "–")}</b></div>
      <div class="pl-what"><span class="tag">${esc(e.type)}</span>${oppShown ? ` vs ${esc(oppShown)}` : ""}${e.note ? `<small>${esc(e.note)}</small>` : ""}${whoHtml}</div>`;
    return `<div class="pl-row${e.status === "cancelled" ? " cancelled" : ""}">
      ${m ? `<a class="pl-main" href="#match-${esc(m.id)}">${main}</a>` : `<div class="pl-main">${main}</div>`}
      ${status}${scoutLink}${oppTools}${lineupBtn}
      ${S.isAdmin ? `<button class="btn small ghost" type="button" data-action="plan-entry-edit" data-id="${esc(e.id)}">Bearbeiten</button>` : ""}
      ${lineupHtml}</div>`;
  };
  const days = [];
  for (const e of plan) { const d = days[days.length - 1]; if (d && d.date === e.date) d.list.push(e); else days.push({ date: e.date, list: [e] }); }
  const rows = days.map((d) => `<div class="pl-day${d.list.every(isRest) ? " rest" : ""}"><div class="pl-day-label"><b>${esc(dayLabel(d.date))}</b>${d.list.length > 1 ? `<small>${d.list.length} Termine</small>` : ""}</div>
      <div class="pl-items">${d.list.map(item).join("")}</div></div>`).join("");
  const add = !S.isAdmin ? ""
    : editId === "new" ? `<div class="pl-row editing">${entryForm(w, null)}</div>`
    : editId === "rest" ? `<div class="pl-row editing">${restForm(w, null)}</div>`
    : `<div class="actions"><button class="btn" type="button" data-action="plan-entry-new">+ Termin</button>
        <button class="btn" type="button" data-action="plan-rest-new">+ Ruhetag</button></div>`;
  const rests = plan.filter(isRest).length, dates = plan.length - rests;
  const count = [dates ? `${dates} ${dates === 1 ? "Termin" : "Termine"}` : "", rests ? `${rests} ${rests === 1 ? "Ruhetag" : "Ruhetage"}` : ""].filter(Boolean).join(" · ");
  return `<section class="panel"><div class="panel-head"><h2>Wochenplan</h2><span class="hint">${count || "noch leer"}</span></div>
    <div class="panel-body">
      ${rows ? `<div class="pl-list">${rows}</div>` : `<p class="hint">${S.isAdmin ? "Noch keine Termine. Schau oben, wann die meisten können, und trag die Termine ein." : "Die Managerin hat den Plan noch nicht eingetragen."}</p>`}
      ${add}
      <p class="hint">✓ = Match gespielt (antippen springt zum Match), ✗ = abgesagt, Ruhetag = bewusst frei.</p>
    </div></section>`;
}

function adminPanel(w) {
  const hook = scheduleHookOn(), miss = missingVoters(w);
  const when = (t) => (t ? fmtDate(isoDate(new Date(t))).full : "");
  return `<section class="panel"><div class="panel-head"><h2>Discord und Umfrage</h2><span class="hint">nur Admins</span></div>
    <div class="panel-body">
      ${hook ? `<div class="actions">
          <button class="btn primary" type="button" data-action="plan-post-plan" data-week="${esc(w.id)}"${busy ? " disabled" : ""}>${w.planMsg ? "Wochenplan in Discord aktualisieren" : "Wochenplan in Discord posten"}</button>
          ${w.planMsg ? `<button class="btn ghost" type="button" data-action="plan-post-plan-new" data-week="${esc(w.id)}"${busy ? " disabled" : ""}>Als neue Nachricht posten</button>` : ""}
          <button class="btn" type="button" data-action="plan-post-poll" data-week="${esc(w.id)}"${busy ? " disabled" : ""}>Umfrage nochmal ankündigen</button>
          ${miss.length ? `<button class="btn" type="button" data-action="plan-post-remind" data-week="${esc(w.id)}"${busy ? " disabled" : ""}>Erinnerung posten (${miss.length})</button>` : ""}</div>
        ${miss.length ? `<p class="hint">Noch nicht abgestimmt: ${miss.map((x) => esc(x.name) + (x.all ? "" : ` (${x.open} ${x.open === 1 ? "Tag" : "Tage"} offen)`)).join(", ")}${w.remindPostedAt ? ` · Erinnerung zuletzt am ${esc(when(w.remindPostedAt))}` : ""}</p>` : '<p class="hint">Alle haben abgestimmt.</p>'}
        <p class="hint">${w.planMsg ? "Der Wochenplan-Post in Discord aktualisiert sich von selbst, wenn sich Termine, Aufstellung, Stimmen oder Matches ändern. " : ""}${w.planPostedAt ? `Plan zuletzt gepostet am ${esc(when(w.planPostedAt))}. ` : ""}${w.pollPostedAt ? `Umfrage angekündigt am ${esc(when(w.pollPostedAt))}.` : ""}</p>`
      : '<p class="hint">Für Discord-Posts im Tab „Team“ unter „Discord“ einen Planungs-Kanal eintragen.</p>'}
      <div class="actions"><button class="btn danger" type="button" data-action="plan-delete" data-week="${esc(w.id)}">Umfrage und Plan dieser Woche löschen</button></div>
    </div></section>`;
}

// ---------- Wochenplan-Post aktuell halten ----------
// Nach jeder Änderung an Plan, Stimmen oder Matches einer Woche: kurz warten (mehrere Änderungen gehen zusammen raus),
// dann den gemerkten Discord-Post der Woche bearbeiten (js/discord.js, refreshPlanPost)
const refreshTimers = new Map();
export function refreshSoon(weekId) {
  if (!weekId) return;
  clearTimeout(refreshTimers.get(weekId));
  refreshTimers.set(weekId, setTimeout(() => {
    refreshTimers.delete(weekId);
    const w = S.weeks.find((x) => x.id === weekId && !x.deleted);
    if (w && w.planMsg) refreshPlanPost(w);
  }, 2500));
}
const refreshAfter = (w) => refreshSoon(w && w.id);
// Für das Match-Formular: Ein Match an diesem Tag wurde gespeichert oder gelöscht
export function refreshPlanFor(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return;
  const w = weekOf(mondayOf(date));
  if (w) refreshSoon(w.id);
}

// ---------- Aktionen ----------
const wk = (el) => S.weeks.find((x) => x.id === el.dataset.week);
const fail = (e) => toast(e && e.plain ? e.message : (errorText(e) || "Das hat nicht geklappt."));

async function savePicks(w, date, picks) {
  const me = myPlayer(w);
  const old = (w.votes || {})[uid()] || {};
  const next = { email: S.user ? S.user.email : "", playerId: me && me !== "none" ? me : null, name: playerName(me) || (S.user && S.user.name) || "", picks: { ...(old.picks || {}), [date]: picks }, at: Date.now() };
  await setPath("weeks", w.id, ["votes", uid()], next);
  refreshSoon(w.id);
}

export const actions = {
  "plan-create-open": () => { creating = true; changed(); },
  "plan-create-cancel": () => { creating = false; changed(); },
  // Zeitraum-Umfrage: einen Tag öffnen. Am Handy ins Bild holen, falls die Eingabe darunter nicht zu sehen ist.
  "plan-day": (el) => {
    openDay = el.dataset.date;
    changed();
    const box = document.getElementById("vb-detail");
    if (box) box.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  },
  "plan-pick": async (el) => {
    const w = wk(el);
    if (!w || !uid()) return;
    const date = el.dataset.date, slot = el.dataset.slot;
    const cur = (((w.votes || {})[uid()] || {}).picks || {})[date] || [];
    let next;
    if (slot === "no") next = cur.includes("no") ? [] : ["no"];
    else next = cur.includes(slot) ? cur.filter((s) => s !== slot) : [...cur.filter((s) => s !== "no"), slot];
    try { await savePicks(w, date, next); } catch (e) { fail(e); }
  },
  "plan-entry-new": () => { editId = "new"; changed(); },
  "plan-opp": (el) => { oppId = el.dataset.id; changed(); const f = document.getElementById("pl-opp-" + oppId); if (f) f.focus(); },
  "plan-opp-cancel": () => { oppId = null; changed(); },
  "plan-lineup": (el) => { lineupId = el.dataset.id; changed(); },
  "plan-lineup-cancel": () => { lineupId = null; changed(); },
  "plan-lineup-auto": async (el) => {
    const w = wk(el);
    if (!w || !S.isAdmin) return;
    const plan = (w.plan || []).map((e) => (e.id === el.dataset.id ? { ...e, lineup: null } : e));
    try { refreshAfter(w); await change("weeks", w.id, { plan }); lineupId = null; changed(); toast("Aufstellung kommt wieder aus der Umfrage."); }
    catch (e) { fail(e); }
  },
  "plan-rest-new": () => { editId = "rest"; changed(); },
  "plan-entry-edit": (el) => { editId = el.dataset.id; changed(); },
  "plan-entry-cancel": () => { editId = null; changed(); },
  "plan-entry-delete": async (el) => {
    const w = wk(el);
    if (!w || !S.isAdmin) return;
    try { refreshAfter(w); await change("weeks", w.id, { plan: (w.plan || []).filter((e) => e.id !== el.dataset.id) }); editId = null; changed(); toast("Termin gelöscht."); }
    catch (e) { fail(e); }
  },
  "plan-post-poll": async (el) => postNow(wk(el), "poll"),
  "plan-post-plan": async (el) => postNow(wk(el), "plan"),
  "plan-post-plan-new": async (el) => { if (confirmTwice(el, "Neue Nachricht? Nochmal tippen")) postNow(wk(el), "plan-new"); },
  "plan-post-remind": async (el) => postNow(wk(el), "remind"),
  // Absage für einen Termin: Aufstellung vorher und nachher vergleichen, wer nachrückt, und das in Discord melden
  "plan-out": async (el) => {
    const w = wk(el), me = w ? myPlayer(w) : "";
    if (!w || !me || me === "none" || busy) return;
    if (!confirmTwice(el, "Wirklich absagen? Nochmal tippen")) return;
    const e = (w.plan || []).find((x) => x.id === el.dataset.id);
    if (!e) return;
    const before = lineupOf(w, e);
    const next = { ...e, out: [...new Set([...(e.out || []), me])] };
    const after = lineupOf(w, next);
    const sub = after.ids.find((id) => !before.ids.includes(id)) || null;
    const plan = (w.plan || []).map((x) => (x.id === e.id ? next : x));
    busy = true; changed();
    try {
      await change("weeks", w.id, { plan });
      refreshSoon(w.id);
      let posted = false;
      if (scheduleHookOn()) { try { await postAbsence(w, next, me, sub, after); posted = true; } catch (err) { toast("Abgesagt, aber Discord: " + (err.plain ? err.message : "Posten hat nicht geklappt.")); } }
      if (posted || !scheduleHookOn()) toast(`Abgesagt.${sub ? ` Ersatz: ${playerName(sub)}.` : before.ids.includes(me) ? " Kein Ersatz in der Umfrage." : ""}${posted ? " In Discord gemeldet." : ""}`);
    } catch (err) { fail(err); }
    finally { busy = false; changed(); }
  },
  "plan-in": async (el) => {
    const w = wk(el), me = w ? myPlayer(w) : "";
    if (!w || !me || busy) return;
    const plan = (w.plan || []).map((x) => (x.id === el.dataset.id ? { ...x, out: (x.out || []).filter((id) => id !== me) } : x));
    try { refreshAfter(w); await change("weeks", w.id, { plan }); toast("Absage zurückgenommen."); } catch (err) { fail(err); }
  },
  // Rückblick geht auch für Wochen ohne Umfrage (dann wird nicht vermerkt, wann gepostet wurde)
  "plan-post-recap": async (el) => {
    if (!S.isAdmin || busy) return;
    const start = el.dataset.start, w = weekOf(start);
    busy = true; changed();
    try {
      await postRecap(start, w);
      if (w) await change("weeks", w.id, { recapPostedAt: Date.now() });
      await upsertPath("weeks", RECAPS_ID, ["posted", recapKey(start)], Date.now(), { kind: "recaps" });
      toast(S.demo ? "Vorschau: Rückblick würde jetzt in Discord gepostet." : "Wochenrückblick in Discord gepostet.");
    } catch (e) { fail(e); }
    finally { busy = false; changed(); }
  },
  "plan-delete": async (el) => {
    const w = wk(el);
    if (!w || !S.isAdmin) return;
    if (!confirmTwice(el, "Wirklich löschen? Nochmal tippen")) return;
    try { await remove("weeks", w.id); toast("Umfrage und Plan dieser Woche gelöscht (Admins können das im Papierkorb nicht zurückholen)."); }
    catch (e) { fail(e); }
  },
};

// Zweimal tippen statt eines Browser-Dialogs (der Knopf zeigt beim ersten Mal die Rückfrage)
function confirmTwice(el, text) {
  if (el.dataset.sure) return true;
  el.dataset.sure = "1";
  el.textContent = text;
  setTimeout(() => { if (el.isConnected) { delete el.dataset.sure; changed(); } }, 4000);
  return false;
}

async function postNow(w, what) {
  if (!w || !S.isAdmin || busy) return;
  busy = true; changed();
  try {
    if (what === "remind") { await postRemind(w, missingVoters(w)); await change("weeks", w.id, { remindPostedAt: Date.now() }); toast(S.demo ? "Vorschau: Erinnerung würde jetzt in Discord gepostet." : "Erinnerung in Discord gepostet."); }
    else if (what === "poll") { await postPoll(w); await change("weeks", w.id, { pollPostedAt: Date.now() }); toast(S.demo ? "Vorschau: Umfrage würde jetzt in Discord angekündigt." : "Umfrage in Discord angekündigt."); }
    else {
      const r = await postPlan(w, { fresh: what === "plan-new" });
      await change("weeks", w.id, { planPostedAt: Date.now(), ...(r.msg ? { planMsg: r.msg } : {}) });
      toast(S.demo ? `Vorschau: Wochenplan würde jetzt in Discord ${r.edited ? "aktualisiert" : "gepostet"}.` : r.edited ? "Wochenplan in Discord aktualisiert." : "Wochenplan in Discord gepostet. Er aktualisiert sich ab jetzt von selbst.");
    }
  } catch (e) { fail(e); }
  finally { busy = false; changed(); }
}

export const forms = {
  // Aufstellung von Hand (Admins): genau die angehakten Spieler
  "plan-lineup": async (form) => {
    const w = S.weeks.find((x) => x.id === form.dataset.week);
    if (!w || !S.isAdmin) return;
    const ids = new FormData(form).getAll("p").map(String);
    if (!ids.length) return toast("Bitte mindestens einen Spieler anhaken.");
    if (ids.length > TEAM_SIZE) return toast(`Das sind ${ids.length}. Bitte genau ${TEAM_SIZE} anhaken.`);
    const plan = (w.plan || []).map((e) => (e.id === form.dataset.id ? { ...e, lineup: ids } : e));
    try { refreshAfter(w); await change("weeks", w.id, { plan }); lineupId = null; changed(); toast(ids.length < TEAM_SIZE ? `Gespeichert (${ids.length} von ${TEAM_SIZE}).` : "Aufstellung gespeichert."); }
    catch (e) { fail(e); }
  },
  // Gegner am Spieltag nachtragen: darf jeder im Team (nur dieses Feld ändert sich)
  "plan-opp": async (form) => {
    const w = S.weeks.find((x) => x.id === form.dataset.week);
    if (!w) return;
    const opponent = String(new FormData(form).get("opponent") || "").trim().slice(0, 40);
    const plan = (w.plan || []).map((e) => (e.id === form.dataset.id ? { ...e, opponent } : e));
    try { refreshAfter(w); await change("weeks", w.id, { plan }); oppId = null; changed(); toast(opponent ? `Gegner eingetragen: ${opponent}.` : "Gegner entfernt."); }
    catch (e) { fail(e); }
  },
  "plan-create": async (form) => {
    if (!S.isAdmin || busy) return;
    const data = new FormData(form);
    const start = form.dataset.start;
    const days = data.getAll("day").map(String).sort().map((date) => ({ date, kind: String(data.get("kind-" + date) || "").trim().slice(0, 30) || "Scrim" }));
    if (!days.length) return toast("Bitte mindestens einen Tag anhaken.");
    if (weekOf(start)) return toast("Für diese Woche gibt es schon eine Umfrage.");
    busy = true; changed();
    try {
      const id = await create("weeks", { start, days, votes: {}, plan: [], mode: "range" });
      creating = false;
      if (scheduleHookOn()) {
        try { await postPoll(weekOf(start) || { id, start, days }); await change("weeks", id, { pollPostedAt: Date.now() }); toast(S.demo ? "Umfrage erstellt (Vorschau: nichts an Discord gesendet)." : "Umfrage erstellt und in Discord angekündigt."); }
        catch (e) { toast("Umfrage erstellt, aber Discord: " + (e.plain ? e.message : "Posten hat nicht geklappt.")); }
      } else toast("Umfrage erstellt. Sag dem Team Bescheid, dass abgestimmt werden kann.");
    } catch (e) { fail(e); }
    finally { busy = false; changed(); }
  },
  "plan-entry": async (form) => {
    const w = S.weeks.find((x) => x.id === form.dataset.week);
    if (!w || !S.isAdmin) return;
    const data = new FormData(form);
    const isNew = form.dataset.id === "new";
    const plan = (w.plan || []).slice();
    if (data.get("type") === REST) {
      const date = String(data.get("date"));
      if (plan.some((e) => isRest(e) && e.date === date && e.id !== form.dataset.id)) return toast("An dem Tag ist schon ein Ruhetag eingetragen.");
      const rest = { date, time: "", type: REST, opponent: "", note: String(data.get("note") || "").trim().slice(0, 120), status: "planned", match: "none" };
      if (isNew) plan.push({ id: "e" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ...rest });
      else {
        const i = plan.findIndex((e) => e.id === form.dataset.id);
        if (i < 0) return;
        plan[i] = { ...plan[i], ...rest };
      }
      try { refreshAfter(w); await change("weeks", w.id, { plan }); editId = null; changed(); toast(isNew ? "Ruhetag eingetragen." : "Ruhetag gespeichert."); }
      catch (e) { fail(e); }
      return;
    }
    // 19 → 19:00, 1930 → 19:30, 930 → 09:30, 19.30 / 19,30 → 19:30
    const fix = (t) => t.trim().replace(/^(\d{1,2})[.,h](\d{2})$/, "$1:$2").replace(/^(\d{1,2})(\d{2})$/, "$1:$2").replace(/^(\d{1,2})$/, "$1:00").replace(/^(\d):/, "0$1:");
    // Neuer Termin: mehrere Uhrzeiten mit Komma = mehrere Termine am selben Tag (Wunsch Tim, 22.11.2026)
    // Auch beim Bearbeiten: weitere Uhrzeiten werden zusätzliche Termine am selben Tag
    const times = [...new Set(String(data.get("time") || "").split(/[,;]+|\s+(?=\d)/).map(fix).filter(Boolean))];
    if (times.some((t) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(t))) return toast("Uhrzeit bitte als 19:00 oder 18:30 eintragen (mehrere mit Komma).");
    if (times.length > 6) return toast("Höchstens 6 Termine auf einmal.");
    const opps = String(data.get("opponent") || "").split(times.length > 1 ? /\s*[,;]\s*/ : /$^/).map((x) => x.trim().slice(0, 40));
    const base = {
      date: String(data.get("date")),
      // Art frei wählbar (seit 03.12.2026); bekannte Arten in ihrer üblichen Schreibweise
      type: (() => { const t = String(data.get("type") || "").trim().slice(0, 30); return [...KIND_SUGGEST, ...PLAN_TYPES].find((k) => norm(k) === norm(t)) || t || "Scrim"; })(),
      note: String(data.get("note") || "").trim().slice(0, 120),
    };
    const fields = { ...base, time: times[0] || "", opponent: opps[0] || "" };
    const extra = (from) => (times.length ? times : [""]).forEach((t, i) => i >= from && plan.push({
        id: "e" + Date.now().toString(36) + i + Math.random().toString(36).slice(2, 6), ...base, time: t,
        opponent: opps.length === 1 ? opps[0] : opps[i] || "", status: "planned", match: null,
      }));
    if (isNew) extra(0);
    else {
      const i = plan.findIndex((e) => e.id === form.dataset.id);
      if (i < 0) return;
      const match = String(data.get("match") || "");
      plan[i] = { ...plan[i], ...fields, status: data.get("status") === "cancelled" ? "cancelled" : "planned", match: match || null };
      extra(1);
    }
    try { refreshAfter(w); await change("weeks", w.id, { plan }); editId = null; changed(); toast(times.length > 1 ? `${times.length} Termine ${isNew ? "eingetragen" : "gespeichert"}.` : isNew ? "Termin eingetragen." : "Termin gespeichert."); }
    catch (e) { fail(e); }
  },
};

// Uhrzeit tippen: Nach vier Ziffern kommt der Doppelpunkt von selbst (1930 → 19:30). Der Doppelpunkt geht auch direkt.
document.addEventListener("input", (e) => {
  const el = e.target;
  if (!el.classList || !el.classList.contains("time-in") || e.inputType === "deleteContentBackward") return;
  const v = el.value.replace(/(^|[,;]\s*|\s)(\d{2})(\d{2})(?=$|[,;\s])/g, "$1$2:$3");
  if (v !== el.value) el.value = v;
});

export const changes = {
  // Zeitraum-Umfrage: "ab" oder "bis" geändert. Gespeichert wird erst, wenn beides gewählt ist und "bis" nach "ab" liegt.
  "plan-range": async (el) => {
    const w = S.weeks.find((x) => x.id === el.dataset.week);
    if (!w || !uid()) return;
    const date = el.dataset.date;
    const from = ($("#pr-from-" + date) || {}).value || "", to = ($("#pr-to-" + date) || {}).value || "";
    if (!from || !to) return;
    if (toMin(to) <= toMin(from)) return toast("„bis“ muss nach „ab“ liegen.");
    try { await savePicks(w, date, [`${from}-${to}`]); } catch (e) { fail(e); }
  },
  // "Ich bin …": merken (auf diesem Gerät und in der eigenen Stimme dieser Woche)
  "plan-me": async (el) => {
    const w = S.weeks.find((x) => x.id === el.dataset.week);
    const val = el.value;
    try { localStorage.setItem("valo-plan-me", val); } catch (e) { /* nur Bequemlichkeit */ }
    if (!w || !uid() || !val) { changed(); return; }
    const old = (w.votes || {})[uid()] || {};
    try {
      // Die Stimmen bleiben erhalten (auch bei "spiele nicht mit"): Wer sich nur verklickt hat, verliert nichts.
      // Gezählt werden sie nur mit Spieler (dayStats).
      await setPath("weeks", w.id, ["votes", uid()], { email: S.user ? S.user.email : "", playerId: val === "none" ? null : val, name: playerName(val) || (S.user && S.user.name) || "", picks: old.picks || {}, at: Date.now() });
      refreshSoon(w.id);
    } catch (e) { fail(e); }
  },
};
