// Alte Matches einem Spieler zuordnen (seit 02.12.2026, Wunsch Tim): Ein Spieler hat schon mitgespielt, bevor er im
// Roster stand (z. B. ein Trial). In diesen Matches steht er nur mit Namen (ohne playerId), wurde beim Eintragen als
// "ehemalig" markiert oder hängt an einem gelöschten Roster-Eintrag.
import { S } from "./state.js";
import { norm } from "./util.js";
import { change } from "./data.js";

const keys = (text) => {
  const full = norm(text), bare = norm(String(text || "").replace(/#.*$/, ""));
  return [full, bare].filter(Boolean);
};

// Passt eine Match-Zeile zu diesem Spieler, ohne ihm schon zu gehören? Offen ist eine Zeile ohne Zuordnung oder eine,
// deren Spieler es im Roster nicht mehr gibt (z. B. erst als "fable" angelegt, gelöscht und als "Fabian" neu angelegt).
// Erkannt wird über Anzeigename, Ingame-Namen und die Riot-ID aus dem Profil (jeweils mit oder ohne #Tag).
const open = (row) => !row.playerId || !S.players.some((x) => x.id === row.playerId);
function fits(row, p) {
  if (row.playerId === p.id || !open(row)) return false;
  const mine = new Set([p.name, ...(p.aliases || []), p.riotId].flatMap(keys));
  return keys(row.name).some((k) => mine.has(k));
}

// Matches mit Zeilen, die zu p passen, aber nicht zugeordnet sind: [{ match, rows, former }]
export function orphansOf(p) {
  if (!p || p.status === "staff") return [];
  const out = [];
  for (const m of S.matches) {
    const rows = (m.players || []).filter((r) => fits(r, p));
    // Steht der Spieler im selben Match schon zugeordnet drin, nichts doppelt zuordnen
    if (rows.length && !(m.players || []).some((r) => r.playerId === p.id)) out.push({ match: m, rows: rows.length, former: rows.some((r) => r.former), names: rows.map((r) => String(r.name || "").trim()) });
  }
  return out;
}

// Zuordnen: playerId setzen, "ehemalig" nur mit withFormer entfernen. Liefert die Zahl der geänderten Matches.
export async function linkOrphans(p, { withFormer = false } = {}) {
  let n = 0, first = "";
  for (const { match } of orphansOf(p)) {
    let hit = false;
    const players = (match.players || []).map((r) => {
      if (hit || !fits(r, p) || (r.former && !withFormer)) return r;
      hit = true;
      const { former, ...rest } = r;
      return { ...rest, playerId: p.id };
    });
    if (hit) { await change("matches", match.id, { players }); n++; if (!first || (match.date || "") < first) first = match.date || ""; }
  }
  // Trial: Hat er schon vorher mitgespielt, beginnt die Probezeit mit seinem ersten Match
  if (n && p.status === "trial" && /^\d{4}-\d{2}-\d{2}$/.test(first) && (!p.trialSince || first < p.trialSince)) {
    await change("players", p.id, { trialSince: first });
  }
  return n;
}

// Einmal pro Sitzung bei Admins (Wunsch Tim, 02.12.2026: "mach du das"): alle Roster-Spieler durchgehen und ältere
// Matches, in denen sie nur mit Namen oder als "ehemalig" stehen, zuordnen. Schreibt nur, wenn es etwas zu tun gibt.
let autoDone = false, running = false;
export const relinkAgain = () => { autoDone = false; };   // nach Änderungen an Spielern (Name, Ingame-Namen, Riot-ID)
export async function autoRelink(toast) {
  if (autoDone || running || !S.isAdmin || S.demo || !S.loaded.matches || !S.loaded.players) return;
  autoDone = true; running = true;
  const done = [];
  try {
    for (const p of S.players.filter((x) => x.status !== "staff")) {
      if (!orphansOf(p).length) continue;
      const n = await linkOrphans(p, { withFormer: true });
      if (n) done.push(`${p.name} (${n})`);
    }
  } catch (e) { console.warn("Ältere Matches zuordnen:", e); }
  running = false;
  if (done.length && toast) toast(`Ältere Matches zugeordnet: ${done.join(", ")}.`);
}
