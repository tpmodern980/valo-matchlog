// Team-Liste im Dokument config/team: { emails: [...], admins: [...], updatedAt }.
// Wer in "emails" steht, darf die App benutzen. Wer in "admins" steht, darf die Liste ändern.
// Die Firestore-Regeln setzen das durch. Diese Datei liest und schreibt nur.
import { S, changed } from "./state.js";
import { loadDb } from "./firebase.js";

// E-Mails immer kleingeschrieben und ohne Doppelte (die Regeln vergleichen kleingeschrieben)
export const cleanEmails = (list) => [...new Set((Array.isArray(list) ? list : []).map((x) => String(x || "").trim().toLowerCase()).filter(Boolean))];
export const validEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
// Zuordnung Konto -> Spieler: E-Mail kleingeschrieben, nur Einträge mit Spieler-ID oder einer Rolle aus STAFF
export const cleanLinks = (v) => (v && typeof v === "object" && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v).map(([k, id]) => [String(k).trim().toLowerCase(), typeof id === "string" ? id : ""]).filter(([k, id]) => k && id))
  : {});
// Konten ohne Spieler im Roster (Wert in links statt einer Spieler-ID). Wunsch Tim, 30.11.2026: Coach dazu.
export const STAFF = { manager: "Managerin", coach: "Coach" };
// Spielt nicht mit: Managerin, Coach oder ein Staff-Eintrag im Roster (mit Profil). Stimmt in Planung und Map-Pool nicht ab.
export const isStaff = (l) => Boolean(l) && (Object.hasOwn(STAFF, l) || S.players.some((p) => p.id === l && p.status === "staff"));
export const staffLabel = (l) => STAFF[l] || "Staff";
const myLink = () => (S.user && S.team && S.team.links ? S.team.links[S.user.email] || "" : "");
// Sieht alles, auch den Papierkorb (nur ansehen): Admins und Staff, also auch der Coach. Ändern dürfen nur Admins.
export const seesAll = () => S.isAdmin || isStaff(myLink());
// Webhooks pro Map: nur Einträge mit Text behalten
const cleanHooks = (v) => (v && typeof v === "object" && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v).filter(([k, url]) => k && typeof url === "string" && url.trim()).map(([k, url]) => [k, url.trim()]))
  : {});

let stop = null;
let run = 0;   // zählt hoch, damit Antworten einer alten Abfrage ignoriert werden

export function stopTeam() {
  run++;
  if (stop) { stop(); stop = null; }
}

// Beobachtet config/team und meldet an cb, was für den angemeldeten Nutzer gilt:
//   { state: "member", team }  freigeschaltet
//   { state: "new" }           Lesen erlaubt, aber das Dokument fehlt: Das geht nur beim Besitzer
//   { state: "blocked" }       Lesen verboten: nicht auf der Liste
//   { state: "waiting" }       noch keine Antwort vom Server
//   { state: "error", error }  alles andere
export async function watchTeam(email, cb) {
  stopTeam();
  const mine = run;
  let db, F;
  try { ({ db, F } = await loadDb()); }
  catch (error) { if (mine === run) cb({ state: "error", error }); return; }
  if (mine !== run) return;

  stop = F.onSnapshot(F.doc(db, "config", "team"), { includeMetadataChanges: true }, (snap) => {
    if (mine !== run) return;
    const cached = snap.metadata.fromCache;
    if (!snap.exists()) { cb({ state: cached ? "waiting" : "new" }); return; }
    const d = snap.data();
    // discordWebhook: Standard-Adresse zum Posten in Discord (js/discord.js), leer = keine.
    // discordMaps: { "<Map>": Adresse } für einen eigenen Kanal pro Map (Wunsch Tim, 19.11.2026)
    const team = {
      emails: cleanEmails(d.emails), admins: cleanEmails(d.admins),
      discordWebhook: typeof d.discordWebhook === "string" ? d.discordWebhook : "",
      discordMaps: cleanHooks(d.discordMaps),
      // discordPlan: Webhook des Planungs-Kanals (Umfragen und Wochenplan, Tab "Planung")
      discordPlan: typeof d.discordPlan === "string" ? d.discordPlan : "",
      // discordSchedule: eigener Kanal nur für Umfrage und Wochenplan (z. B. #scrim-zeiten, Wunsch Tim, 22.11.2026).
      // Leer = die gehen auch in den Planungs-Kanal. Ziele, Rückblick und Steckbrief bleiben im Planungs-Kanal.
      discordSchedule: typeof d.discordSchedule === "string" ? d.discordSchedule : "",
      // links: { "<email>": "<playerId>" | "manager" | "coach" }: Wer ist welches Konto (Tab "Team"). Damit stimmt im Tab
      // "Planung" jeder automatisch als er selbst ab; "manager" und "coach" stimmen nicht mit ab (Wunsch Tim, 19.11. und 30.11.2026)
      links: cleanLinks(d.links),
      // Strats aus Google Drive (Tab "Strats", js/strats.js, Wunsch Tim, 22.11.2026): ID des Ordners und API-Schlüssel.
      // Stehen hier statt im öffentlichen Repo, damit niemand den Ordner über GitHub findet.
      stratsFolder: typeof d.stratsFolder === "string" ? d.stratsFolder : "",
      stratsKey: typeof d.stratsKey === "string" ? d.stratsKey : "",
      // Acts/Saisons als Zeitraum im Filter (Wunsch Tim, 22.11.2026): [{ name, start: "JJJJ-MM-TT" }], älteste zuerst
      seasons: cleanSeasons(d.seasons),
    };
    // Stammt die Liste nur aus dem Zwischenspeicher des Geräts, zählt sie erst, wenn man selbst draufsteht.
    // (Auf einem geteilten Gerät könnte sie von jemand anderem stammen.)
    const listed = team.emails.includes(email) || team.admins.includes(email);
    if (cached && !listed) { cb({ state: "waiting" }); return; }
    cb({ state: "member", team });
  }, (error) => {
    if (mine !== run) return;
    stop = null;
    cb(error.code === "permission-denied" ? { state: "blocked" } : { state: "error", error });
  });
}

// Acts: nur gültige Einträge (Name, Datum), nach Start sortiert, kein Datum doppelt
export function cleanSeasons(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : [])
    .filter((x) => x && typeof x.name === "string" && x.name.trim() && /^\d{4}-\d{2}-\d{2}$/.test(String(x.start || "")))
    .map((x) => ({ name: x.name.trim().slice(0, 40), start: x.start }))
    .sort((a, b) => a.start.localeCompare(b.start))
    .filter((x) => !seen.has(x.start) && seen.add(x.start));
}

// ---------- Schreiben ----------
// In der Vorschau (S.demo) wird nur die Liste im Arbeitsspeicher geändert.

function demoChange(fn) {
  const t = { emails: [...S.team.emails], admins: [...S.team.admins] };
  fn(t);
  S.team = { ...S.team, emails: cleanEmails(t.emails), admins: cleanEmails(t.admins) };
  changed();
}

async function teamRef() {
  const { db, F } = await loadDb();
  return { F, ref: F.doc(db, "config", "team") };
}

// Erster Start: Der Besitzer legt die Liste an und steht selbst als Mitglied und Admin drauf.
export async function createTeam(moreEmails) {
  const me = S.user.email;
  const { F, ref } = await teamRef();
  await F.setDoc(ref, { emails: cleanEmails([me, ...moreEmails]), admins: [me], updatedAt: F.serverTimestamp() });
}

export async function addMember(email, asAdmin) {
  if (S.demo) return demoChange((t) => { t.emails.push(email); if (asAdmin) t.admins.push(email); });
  const { F, ref } = await teamRef();
  const change = { emails: F.arrayUnion(email), updatedAt: F.serverTimestamp() };
  if (asAdmin) change.admins = F.arrayUnion(email);
  await F.updateDoc(ref, change);
}

export async function removeMember(email) {
  // Die Zuordnung zum Spieler geht mit
  const links = { ...((S.team && S.team.links) || {}) };
  delete links[email];
  if (S.demo) { S.team = { ...S.team, links }; return demoChange((t) => { t.emails = t.emails.filter((x) => x !== email); t.admins = t.admins.filter((x) => x !== email); }); }
  const { F, ref } = await teamRef();
  await F.updateDoc(ref, { emails: F.arrayRemove(email), admins: F.arrayRemove(email), links, updatedAt: F.serverTimestamp() });
}

// Konto einem Spieler zuordnen (value = Spieler-ID), als Managerin oder Coach markieren ("manager", "coach") oder lösen (""). Nur Admins.
// Geschrieben wird die ganze Liste (E-Mails enthalten Punkte, die Firestore sonst als Feldpfad lesen würde).
export async function setLink(email, value) {
  const links = { ...((S.team && S.team.links) || {}) };
  if (value) links[email] = value; else delete links[email];
  if (S.demo) { S.team = { ...S.team, links }; changed(); return; }
  const { F, ref } = await teamRef();
  await F.updateDoc(ref, { links, updatedAt: F.serverTimestamp() });
}

// Discord-Webhooks speichern: Standard-Adresse (url, "" = keine), ein Ziel pro Map (maps) und der Planungs-Kanal
// (plan). Ersetzt alles ganz. Nur Admins (Firestore-Regeln: config/team).
export async function setDiscordHooks(url, maps, plan = "", schedule = "") {
  const clean = cleanHooks(maps);
  if (S.demo) { S.team = { ...S.team, discordWebhook: url, discordMaps: clean, discordPlan: plan, discordSchedule: schedule }; changed(); return; }
  const { F, ref } = await teamRef();
  await F.updateDoc(ref, { discordWebhook: url, discordMaps: clean, discordPlan: plan, discordSchedule: schedule, updatedAt: F.serverTimestamp() });
}

// Google-Drive-Ordner der Strats speichern (folder = Ordner-ID, key = API-Schlüssel; beides "" = getrennt). Nur Admins.
export async function setStratsDrive(folder, key) {
  if (S.demo) { S.team = { ...S.team, stratsFolder: folder, stratsKey: key }; changed(); return; }
  const { F, ref } = await teamRef();
  await F.updateDoc(ref, { stratsFolder: folder, stratsKey: key, updatedAt: F.serverTimestamp() });
}

// Acts speichern (ganze Liste). Nur Admins (Firestore-Regeln: config/team).
export async function setSeasons(list) {
  const seasons = cleanSeasons(list);
  if (S.demo) { S.team = { ...S.team, seasons }; changed(); return; }
  const { F, ref } = await teamRef();
  await F.updateDoc(ref, { seasons, updatedAt: F.serverTimestamp() });
}

export async function setAdmin(email, on) {
  if (S.demo) return demoChange((t) => { if (on) { t.admins.push(email); t.emails.push(email); } else t.admins = t.admins.filter((x) => x !== email); });
  const { F, ref } = await teamRef();
  const change = { admins: on ? F.arrayUnion(email) : F.arrayRemove(email), updatedAt: F.serverTimestamp() };
  if (on) change.emails = F.arrayUnion(email);   // ein Admin muss auch Mitglied sein, sonst darf er nichts lesen
  await F.updateDoc(ref, change);
}
