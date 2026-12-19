// Beispieldaten für die Vorschau (index.html?demo=1). Alles erfunden, nichts wird gespeichert.
// Die Zahlen entstehen aus einem festen Zufalls-Startwert, sind also bei jedem Laden gleich.
import { S } from "./state.js";
import { setLocal } from "./data.js";
import { daysAgo, isoDate } from "./util.js";
import { mondayOf, addDays } from "./views/plan.js";
import { demoSince } from "./flair.js";

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

const PLAYERS = [
  { id: "pdemo1", name: "Kairo", aliases: ["Kairo#EUW", "kairo2#7781"], role: "Duelist", status: "stamm", skill: 1.18, agents: ["Jett", "Raze", "Neon"] },
  { id: "pdemo2", name: "Mats", aliases: ["matsn#4711"], role: "Initiator", role2: "Controller", status: "stamm", skill: 1.0, agents: ["Sova", "Fade", "Skye"] },
  { id: "pdemo3", name: "Lumo", aliases: ["Lumo#0001"], role: "Controller", status: "stamm", skill: 0.94, agents: ["Omen", "Viper", "Clove"] },
  { id: "pdemo4", name: "Feli", aliases: ["feli#cat"], role: "Sentinel", status: "stamm", skill: 0.9, agents: ["Killjoy", "Cypher", "Vyse"] },
  { id: "pdemo5", name: "Brix", aliases: ["Brix#EUW"], role: "Flex", status: "stamm", skill: 1.02, agents: ["KAY/O", "Breach", "Gekko"] },
  { id: "pdemo6", name: "Zeno", aliases: ["zeno#sub"], role: "Flex", status: "sub", skill: 0.84, agents: ["Sage", "Phoenix", "Tejo"] },
];

// [Tage her, Art, Gegner, Map, wir, die, Sub spielt statt Feli]
const GAMES = [
  [1, "Scrim", "Nordlicht", "Ascent", 13, 9],
  [2, "Premier", "Team Kiesel", "Lotus", 11, 13],
  [3, "Scrim", "Graue Wölfe", "Haven", null, null],
  [4, "Scrim", "Lowground", "Haven", 15, 9],   // Scrims gehen oft über alle 24 Runden
  [6, "Scrim", "Nordlicht", "Bind", 14, 12],
  [8, "Premier", "FC Spike", "Split", 13, 11, true],
  [9, "Scrim", "Mitternacht", "Sunset", 8, 13],
  [12, "Scrim", "Lowground", "Ascent", 13, 5],
  [15, "Turnier", "Team Kiesel", "Abyss", 13, 15, true],
  [16, "Scrim", "FC Spike", "Corrode", 13, 10],
  [22, "Premier", "Mitternacht", "Lotus", 13, 6],
  [27, "Scrim", "Nordlicht", "Split", 9, 13],
  [35, "Turnier", "Graue Wölfe", "Bind", 13, 8, true],
  [44, "Scrim", "Lowground", "Fracture", 10, 13],
  [58, "Scrim", "FC Spike", "Ascent", 13, 11],
];

// Rundenverlauf passend zum Endstand erzeugen
function makeRounds(us, them, rand) {
  const shuffle = (arr) => {
    for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
    return arr;
  };
  const fill = (n, c) => Array(Math.max(0, n)).fill(c);
  const winner = us > them ? "W" : "L";
  if (Math.min(us, them) < 12) {
    // Normales Ende: Die letzte Runde gewinnt der Sieger
    return shuffle([...fill(us - (winner === "W" ? 1 : 0), "W"), ...fill(them - (winner === "L" ? 1 : 0), "L")]).join("") + winner;
  }
  // Overtime: 12:12 nach 24 Runden, dann abwechselnd, am Ende zwei Runden für den Sieger
  const pairs = Math.min(us, them) - 12;
  return shuffle([...fill(12, "W"), ...fill(12, "L")]).join("") + "WL".repeat(pairs) + winner + winner;
}

// Ein altes Match mit nachgetragenen Pistols und Folgerunden (Runde 1–3 und 13–15), der Rest offen ("?").
// Der Verlauf wird trotzdem ganz erzeugt: So bleibt der Zufall für alle anderen Beispielzahlen gleich.
const onlyPistols = (yes, r) => (yes ? [...r].map((c, i) => (i < 3 || (i >= 12 && i < 15) ? c : "?")).join("").replace(/\?+$/, "") : r);

function makeRow(p, rounds, won, rand) {
  const kpr = 0.7 * p.skill * (0.72 + rand() * 0.56) * (won ? 1.06 : 0.94);
  const kills = Math.round(kpr * rounds);
  return {
    playerId: p.id, name: p.aliases[0],
    agent: p.agents[Math.floor(rand() * rand() * p.agents.length)],
    kills,
    deaths: Math.max(4, Math.round(rounds * (0.7 / p.skill) * (0.8 + rand() * 0.35) * (won ? 0.93 : 1.05))),
    assists: Math.round(rounds * (0.18 + rand() * 0.25)),
    firstBloods: Math.round(rand() * kills * 0.22),
    plants: Math.floor(rand() * 4),
    defuses: Math.floor(rand() * 2.4),
  };
}

// Scoreboard der Gegner für die ersten Beispiel-Matches. Eigener Zufall mit eigenem Startwert:
// So bleiben alle Zahlen unseres Teams genau wie vorher.
const FOES = [["Vexo", "Neon"], ["Rasko", "Yoru"], ["Tibor77", "Omen"], ["Milaa", "Cypher"], ["Jonte", "Sova"]];
function makeFoes(i, type, rounds, won) {
  const rand = rng(900 + i);
  return FOES.map(([name, agent]) => {
    const kills = Math.round(rounds * 0.7 * (0.7 + rand() * 0.6) * (won ? 0.94 : 1.06));
    const row = {
      name, agent, kills,
      deaths: Math.max(4, Math.round(rounds * 0.7 * (0.8 + rand() * 0.4) * (won ? 1.05 : 0.93))),
      assists: Math.round(rounds * (0.15 + rand() * 0.25)),
      firstBloods: Math.round(rand() * kills * 0.2), plants: Math.floor(rand() * 4), defuses: Math.floor(rand() * 2.4),
    };
    return type === "Premier" ? { ...row, trades: (row.kills + row.assists) % 7 } : row;
  });
}

export function loadDemo() {
  const rand = rng(20261112);
  const now = Date.now();
  // setLocal legt die Daten so ab wie das echte Laden: Das Roster lässt sich in der Vorschau ändern (nur im Arbeitsspeicher)
  // Papierkorb (Etappe 8): ein entfernter Spieler, ein gelöschtes Match mit Clips, ein einzeln entfernter Clip.
  // Feste Zahlen ohne den Zufall: So bleiben alle übrigen Beispielzahlen genau wie vorher.
  const gone = (days) => ({ deleted: true, updatedAt: now - days * 86400000 });
  setLocal("players", [
    ...PLAYERS.map(({ skill, agents, ...p }) => ({ ...p, active: true, deleted: false })),
    // Trial (seit 02.12.2026): ein Probespieler ohne Matches
    { id: "pdemo9", name: "Rook", aliases: ["Rook#try"], role: "Initiator", role2: null, status: "trial", trialSince: new Date(now - 3 * 86400000).toISOString().slice(0, 10), active: true, createdAt: now - 3 * 86400000, createdBy: null, deleted: false },
    // Staff (seit 22.11.2026): die Managerin mit Profil, spielt nicht mit
    { id: "pdemo8", name: "Mira", aliases: ["Mira#mgr"], role: "Flex", role2: null, status: "staff", riotId: "Mira#mgr", active: true, createdAt: now - 60 * 86400000, createdBy: null, deleted: false },
    { id: "pdemo7", name: "Nox", aliases: ["nox#old"], role: "Duelist", role2: null, status: "sub", active: true, createdAt: now - 90 * 86400000, createdBy: null, ...gone(20) },
  ]);
  const trashedMatch = {
    id: "mdemo16", date: daysAgo(5), type: "Scrim", opponent: "Eisbrecher", map: "Pearl", scoreUs: 7, scoreThem: 13,
    startSide: null, rounds: null, notes: "Aus Versehen doppelt eingetragen.", createdAt: now - 5 * 86400000, createdBy: null,
    players: PLAYERS.filter((p) => p.status === "stamm").map((p, i) => ({
      playerId: p.id, name: p.aliases[0], agent: p.agents[0], kills: 12 + i, deaths: 15 - i, assists: 4 + i, firstBloods: i % 3, plants: i % 2, defuses: 0,
    })),
    opponents: [], ...gone(2),
  };
  // Im ältesten Match spielte noch ein ehemaliger Spieler mit (former: steht nur im Scoreboard, zählt nirgends).
  // Seine Zeile ersetzt die letzte Zeile erst nach dem Zufall: So bleiben alle übrigen Beispielzahlen gleich.
  const exRow = (m, i) => (i !== GAMES.length - 1 ? m : {
    ...m, players: m.players.map((row, k) => (k === m.players.length - 1 ? { ...row, playerId: null, name: "Vento#EUW", former: true } : row)),
  });
  // Match-Review (js/review.js) für ein paar Beispiel-Matches, ohne Zufall
  const REVIEW = {
    0: ["Retakes auf B\nComms in der Overtime", "Pistol in der Verteidigung\nNicht einzeln auf A peeken"],
    1: ["Starke Pistol im Angriff", "Pistol in der Verteidigung\nUtility früher nutzen"],
    3: ["Trades nach First Blood", "Nicht einzeln auf A peeken"],
    5: ["", "Pistol in der Verteidigung"],
  };
  // Eine Turnier-Serie (BO3 Halbfinale, js/series.js): Das Turnier-Match gegen Graue Wölfe wird Map 1, dazu zwei
  // weitere Maps am selben Tag. Ohne Zufall (Werte aus Map 1 abgeleitet): Alle übrigen Beispielzahlen bleiben gleich.
  const SER = { seriesId: "sdemo1", seriesName: "Halbfinale", seriesFormat: "bo3" };
  const demoSeries = (m) => {
    if (m.id !== "mdemo13") return [m];
    const more = (n, map, us, them, f) => ({
      ...m, ...SER, id: "mdemo13" + "xbc"[n], map, scoreUs: us, scoreThem: them, rounds: null, startSide: null, notes: "", good: "", work: "",
      createdAt: m.createdAt + n * 3600000,
      players: m.players.map((r) => ({ ...r, kills: Math.max(0, Math.round(r.kills * f)), deaths: Math.round(r.deaths / f) })),
    });
    return [{ ...m, ...SER }, more(1, "Ascent", 9, 13, 0.8), more(2, "Lotus", 13, 10, 1.05)];
  };
  const withReview = (m, i) => (REVIEW[i] ? { ...m, good: REVIEW[i][0], work: REVIEW[i][1] } : m);
  setLocal("matches", [...GAMES.map(([days, type, opponent, map, us, them, withSub], i) => {
    const open = us === null;
    const lineup = PLAYERS.filter((p) => withSub ? p.id !== "pdemo4" : p.status === "stamm");
    const rounds = open ? null : us + them;
    return {
      id: "mdemo" + (i + 1),
      date: daysAgo(days), type, opponent, map, scoreUs: us, scoreThem: them,
      startSide: open ? null : (i % 2 ? "def" : "atk"),
      // Ein Match bewusst ohne Verlauf: Der Rundenverlauf ist freiwillig
      rounds: open || i === 9 ? null : onlyPistols(i === 13, makeRounds(us, them, rand)),
      notes: i === 0 ? "Gute Retakes auf B. Auf A zu oft einzeln gepeekt." : "",
      createdAt: now - days * 86400000, createdBy: null, deleted: false,
      players: open
        ? lineup.map((p) => ({ playerId: p.id, name: p.aliases[0], agent: p.agents[0], kills: null, deaths: null, assists: null, firstBloods: null, plants: null, defuses: null }))
        // Trades gibt es nur bei Premier. Der Wert entsteht aus den anderen Zahlen, ohne den Zufall zu bemühen:
        // So bleiben alle übrigen Beispielzahlen genau wie vorher.
        : lineup.map((p) => makeRow(p, rounds, us > them, rand)).map((row) => (type === "Premier" ? { ...row, trades: (row.kills + row.assists) % 7 } : row)),
      // Die neuesten Matches haben auch das Scoreboard der Gegner (freiwillig, ältere Matches haben keins)
      opponents: !open && i < 5 ? makeFoes(i, type, rounds, us > them) : [],
    };
  }).map(exRow).map(withReview).flatMap(demoSeries), trashedMatch]);
  // Alle drei Arten von Clips. Das YouTube-Beispiel ist der frei lizenzierte Kurzfilm "Big Buck Bunny"
  // (Blender Foundation, CC BY), er darf eingebettet werden. Die Adresse example.com gehört niemandem.
  const clip = (n, matchId, title, kind, more = {}) => ({
    id: "cdemo" + n, matchId, title, kind, url: null, ytId: null, notes: [],
    createdAt: now - 86400000 + n * 60000, createdBy: null, deleted: false, ...more,
  });
  const note = (t, text, by, n) => ({ t, text, by, at: now - 80000000 + n * 60000 });
  setLocal("clips", [
    clip(1, "mdemo1", "Beispiel: Review bei YouTube", "youtube", {
      url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ", ytId: "aqz-KE-bpKQ",
      notes: [
        note(95, "Guter Trade. So wollen wir das öfter sehen.", "Mats", 2),
        note(12, "So sieht eine Notiz aus: Tipp auf die Zeit, dann springt das Video dorthin.", "Kairo", 1),
        note(47, "Utility zu früh benutzt. Beim nächsten Mal auf den Call warten.", "Kairo", 3),
      ],
    }),
    clip(2, "mdemo1", "Retake B, Runde 14", "local"),
    clip(3, "mdemo1", "VOD vom Gegner (anderer Link)", "link", {
      url: "https://example.com/vods/nordlicht-ascent",
      notes: [note(754, "Ihr Standard-Setup auf A: zwei vorne, einer hält Heaven.", "Lumo", 4)],
    }),
    clip(4, "mdemo1", "Pistol Verteidigung", "local"),
    clip(5, "mdemo5", "Overtime, letzte Runde", "local"),
    // Papierkorb: einzeln entfernt (Match sichtbar), einzeln entfernt (Match auch gelöscht),
    // und ein Clip des gelöschten Matches, der mit dem Match zurückkommt (steht nicht im Papierkorb)
    clip(6, "mdemo2", "Falscher Clip", "local", gone(1)),
    clip(7, "mdemo16", "Alter Clip vom Doppel-Match", "local", gone(3)),
    clip(8, "mdemo16", "Pistol Angriff", "link", { url: "https://example.com/vods/eisbrecher-pearl", notes: [note(30, "Zu langsam auf A.", "Mats", 5)] }),
  ]);
  // Agenten-Beispiele fürs Auslesen (js/agentrefs.js). Echte Agenten-Bilder gehören nicht ins öffentliche Repo:
  // In der Vorschau sind es farbige Kacheln mit Kürzel.
  const tile = (bg, text) => {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d");
    g.fillStyle = bg; g.fillRect(0, 0, 64, 64);
    g.fillStyle = "#fff"; g.font = "bold 22px Arial, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(text, 32, 34);
    const url = c.toDataURL("image/jpeg", 0.85);
    return url.slice(url.indexOf(",") + 1);
  };
  const ref = (n, agent, kind, wrong, bg) => ({
    id: "rdemo" + n, agent, pic: tile(bg, agent.slice(0, 2).toUpperCase()), kind, wrong,
    createdAt: now - n * 3600000, createdBy: null, deleted: false,
  });
  setLocal("agentRefs", [
    ref(1, "Waylay", "fix", "Deadlock", "#7A4FA0"),
    ref(2, "Deadlock", "fix", "Waylay", "#5D6B78"),
    ref(3, "Gekko", "fix", null, "#3E8F4F"),
  ]);
  // Erfundener angemeldeter Admin und eine Team-Liste (example.com gehört niemandem)
  // Planung (Tab "Planung"): Umfrage dieser Woche mit Stimmen und einem Plan. Die Termine nehmen die Beispiel-Matches
  // dieser Woche (dann steht dort ein grüner Haken), dazu ein abgesagter und ein kommender Termin.
  const monday = mondayOf(isoDate(new Date()));
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => ({ date: addDays(monday, i), kind: i === 5 ? "premier" : "scrim" }));
  // Feste Muster pro Spieler (kein Zufall): welche Zeiten an welchem Wochentag
  const pattern = {
    pdemo1: [["18", "19", "20"], ["19", "20"], ["no"], ["18", "19"], ["19", "20"], ["18:00", "18:30"], ["no"]],
    pdemo2: [["19", "20"], ["19"], ["19", "20"], ["no"], ["20"], ["18:30"], ["19", "20"]],
    pdemo3: [["19"], ["18", "19", "20"], ["19", "20"], ["19"], ["no"], ["18:00", "18:30"], []],
    pdemo4: [["19", "20"], ["19", "20"], ["20"], ["19", "20"], ["19"], ["18:30"], ["no"]],
    pdemo5: [["18", "19"], ["19"], ["19", "20"], ["no"], ["19", "20"], ["18:00", "18:30"], ["20"]],
    pdemo6: [["no"], ["20"], [], ["19", "20"], ["18", "19", "20"], ["no"], []],
  };
  // Umfrage mit Zeitraum (js/views/plan.js): aus den Uhrzeiten wird "von der ersten bis zwei Stunden nach der letzten"
  const toRange = (r) => r[0] === "no" ? r : [`${r[0].slice(0, 2)}:00-${parseInt(r[r.length - 1], 10) + 2}:00`];
  const votes = {};
  for (const [pid, rows] of Object.entries(pattern)) {
    const picks = {};
    rows.forEach((r, i) => { if (r.length) picks[days[i].date] = toRange(r); });
    // Kairo ist der angemeldete Beispiel-Admin (uid "demo"), die anderen bekommen erfundene Konten
    const name = PLAYERS.find((p) => p.id === pid).name;
    votes[pid === "pdemo1" ? "demo" : "u" + pid] = { email: name.toLowerCase() + "@example.com", playerId: pid, name, picks, at: now };
  }
  const weekMatches = GAMES.map(([d, type, opponent], i) => ({ date: daysAgo(d), type, opponent, id: "mdemo" + (i + 1) }))
    .filter((m) => m.date >= monday);
  const plan = weekMatches.map((m, i) => ({ id: "edemo" + i, date: m.date, time: m.type === "Premier" ? "18:30" : "19:00", type: m.type, opponent: m.opponent, note: "", status: "planned", match: null }));
  plan.push({ id: "edemo-x", date: addDays(monday, 4), time: "20:00", type: "Scrim", opponent: "Mitternacht", note: "Gegner hat kurzfristig abgesagt", status: "cancelled", match: null });
  plan.push({ id: "edemo-p", date: addDays(monday, 5), time: "18:30", type: "Premier", opponent: "", note: "Treffen 18:00 im Discord", status: "planned", match: null });
  plan.push({ id: "edemo-r", date: addDays(monday, 6), time: "", type: "Ruhetag", opponent: "", note: "Pause nach Premier", status: "planned", match: "none" });
  // Map-Pool-Umfrage (Tab "Maps"): Sterne und Bann-Wünsche der Beispiel-Spieler; Kairo (angemeldet) hat noch nicht abgestimmt
  const poolVotes = {
    pdemo2: [{ Bind: 5, Haven: 4, Sunset: 3, Abyss: 2, Summit: 4 }, ["Corrode"]],
    pdemo3: [{ Bind: 4, Haven: 5, Sunset: 4, Abyss: 3, Corrode: 2, Summit: 3 }, []],
    pdemo4: [{ Bind: 3, Haven: 4, Sunset: 5, Abyss: 1, Corrode: 2 }, ["Abyss"]],
    pdemo5: [{ Bind: 5, Haven: 3, Sunset: 4, Abyss: 2, Corrode: 1, Summit: 5 }, ["Corrode", "Abyss"]],
    pdemo6: [{ Bind: 4, Haven: 4, Summit: 3 }, []],
  };
  const ratings = {};
  for (const [pid, [stars, ban]] of Object.entries(poolVotes)) {
    const name = PLAYERS.find((p) => p.id === pid).name;
    ratings["u" + pid] = { email: name.toLowerCase() + "@example.com", name, stars, ban, at: now - 86400000 };
  }
  setLocal("weeks", [
    { id: "wdemo1", mode: "range", start: monday, days, votes, plan, pollPostedAt: now - 5 * 86400000, planPostedAt: null, createdAt: now - 6 * 86400000, createdBy: null, deleted: false },
    { id: "mappool", kind: "mappool", ratings, createdAt: now - 3 * 86400000, createdBy: null, deleted: false },
    // Wochenziele (Tab "Planung", js/goals.js): drei für diese Woche, zwei für die Vorwoche (zum Übernehmen und Prüfen)
    { id: "goals-" + monday.replace(/-/g, ""), kind: "goals", week: monday, createdAt: now - 6 * 86400000, createdBy: null, deleted: false, goals: {
      gd1: { id: "gd1", kind: "stat", metric: "pistol", target: 60, map: "", type: "", text: "", done: false, doneBy: null, by: "Kairo", at: now - 6 * 86400000, deleted: false },
      gd2: { id: "gd2", kind: "stat", metric: "conv", target: 75, map: "", type: "", text: "", done: false, doneBy: null, by: "Mats", at: now - 6 * 86400000 + 1, deleted: false },
      gd3: { id: "gd3", kind: "free", metric: null, target: null, map: "", type: "", text: "Retakes auf B üben (Ascent)", done: true, doneBy: "Lumo", by: "Lumo", at: now - 6 * 86400000 + 2, deleted: false },
    } },
    { id: "goals-" + addDays(monday, -7).replace(/-/g, ""), kind: "goals", week: addDays(monday, -7), createdAt: now - 13 * 86400000, createdBy: null, deleted: false, goals: {
      gd4: { id: "gd4", kind: "stat", metric: "winrate", target: 50, map: "", type: "", text: "", done: false, doneBy: null, by: "Kairo", at: now - 13 * 86400000, deleted: false },
      gd5: { id: "gd5", kind: "stat", metric: "pistolDef", target: 50, map: "", type: "", text: "", done: false, doneBy: null, by: "Feli", at: now - 13 * 86400000 + 1, deleted: false },
    } },
    // Ein gespeichertes Map-Veto (js/views/veto.js) zum neuesten Beispiel-Match (Ascent gegen Nordlicht)
    { id: "wdemo-veto", kind: "veto", type: "Premier", format: "bo1", opponent: "Nordlicht", date: daysAgo(1), first: "us",
      pool: ["Abyss", "Ascent", "Bind", "Corrode", "Haven", "Lotus", "Sunset"], maps: ["Ascent"], by: "Kairo", at: now - 86400000,
      steps: [["us", "Corrode"], ["them", "Bind"], ["us", "Abyss"], ["them", "Haven"], ["us", "Lotus"], ["them", "Sunset"]].map(([who, map]) => ({ who, act: "ban", map }))
        .concat([{ who: null, act: "decider", map: "Ascent" }]),
      createdAt: now - 86400000, createdBy: null, deleted: false },
    // Notizen pro Strat (Tab "Strats"): IDs wie die Beispiel-Bilder in js/strats.js (demoFiles)
    { id: "stratnotes", kind: "stratnotes", createdAt: now - 2 * 86400000, createdBy: null, deleted: false, notes: {
      "d-bind-attack-a-push": { text: "Nur gegen Eco oder wenn sie A stacken. Brix callt den Push.", clip: null, by: "Kairo", at: now - 2 * 86400000 },
      "d-bind-attack-fake-hookah": { text: "Fake muss laut sein: zwei Utility in Hookah, dann rotieren.", clip: "cdemo5", by: "Mats", at: now - 86400000 },
    } },
  ]);
  S.demo = true;
  S.user = { uid: "demo", email: "kairo@example.com", name: "Kairo" };
  // Neu-Markierung zum Ausprobieren: Was in den letzten 36 Stunden dazukam, gilt als neu
  demoSince(now - 36 * 3600000);
  S.team = {
    emails: ["kairo@example.com", "managerin@example.com", "mats@example.com", "lumo@example.com", "feli@example.com", "brix@example.com", "zeno@example.com", "coach@example.com"],
    admins: ["kairo@example.com", "managerin@example.com"],
    // Wer welches Konto ist (Tab "Team"): die Spieler und die Managerin
    links: {
      "kairo@example.com": "pdemo1", "mats@example.com": "pdemo2", "lumo@example.com": "pdemo3",
      "feli@example.com": "pdemo4", "brix@example.com": "pdemo5", "zeno@example.com": "pdemo6", "managerin@example.com": "pdemo8", "coach@example.com": "coach",
    },
    // Tab "Strats": erfundener Drive-Ordner mit gezeichneten Beispielbildern (js/strats.js, demoFiles)
    stratsFolder: "demo-root", stratsKey: "demo",
    // Acts (Filter "Zeitraum"): ein früherer und der aktuelle
    seasons: [{ name: "V26 Act 5", start: daysAgo(70) }, { name: "V26 Act 6", start: daysAgo(26) }],
  };
  S.isAdmin = true;
  // ?demo=coach: als Coach angemeldet (sieht alles, darf aber nichts verwalten)
  if (new URLSearchParams(location.search).get("demo") === "coach") {
    S.user = { uid: "demo-coach", email: "coach@example.com", name: "Coach" };
    S.isAdmin = false;
  }
}
