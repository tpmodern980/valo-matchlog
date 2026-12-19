// Statistik der Spieler: die Tabelle im Spieler-Tab (Stamm, Subs) und die Detailseite #player-<id>.
import { badgePanel } from "./badges.js";
import { orphansOf, linkOrphans } from "../relink.js";
import { run } from "./auth.js";
import { S } from "../state.js";
import { RES_LABEL } from "../constants.js";
import { esc, fmtDate, fmt0, fmt1, fmt2, pct, toast } from "../util.js";
import { filtered, playerStats, rowKey, formOf, FORM_N, result } from "../stats.js";
import { agentPool } from "../analysis.js";
import { profileHead, avatar } from "./profile.js";
import { lineChart, barChart, chartTable } from "../charts.js";
import { filterBar, record, nMatches, tiles, chartPanel, noMatches } from "./parts.js";

const BLOCKS = [["stamm", "Stammspieler"], ["trial", "Trials"], ["sub", "Subs"], ["ex", "Nicht mehr im Roster"]];
// Ältere Matches, in denen der Spieler nur mit Namen steht (vor dem Roster-Eintrag gespielt): Admins können zuordnen
function orphanNote(p) {
  if (!p || !S.isAdmin) return "";
  const list = orphansOf(p);
  if (!list.length) return "";
  const former = list.filter((x) => x.former).length;
  const names = [...new Set(list.flatMap((x) => x.names))].slice(0, 4).map((n) => `„${esc(n)}“`).join(", ");
  return `<div class="notice orphan"><span><b>${list.length} ${list.length === 1 ? "älteres Match" : "ältere Matches"}</b> mit ${names} ${list.length === 1 ? "ist" : "sind"} noch nicht ${esc(p.name)} zugeordnet${former ? `, davon ${former} beim Eintragen als „ehemalig“ markiert` : ""}. Dort zählt er bisher nicht für ihn.</span>
    <button class="btn small primary" type="button" data-action="pl-relink" data-id="${esc(p.id)}">Zuordnen</button></div>`;
}

export const actions = {
  "pl-relink": (el) => {
    const p = S.players.find((x) => x.id === el.dataset.id);
    if (!p || !S.isAdmin) return;
    run(async () => {
      const n = await linkOrphans(p, { withFormer: true });
      toast(n ? `${n} ${n === 1 ? "Match" : "Matches"} ${p.name} zugeordnet.` : "Nichts zum Zuordnen gefunden.");
    }, { demoOk: true });
  },
};

// Trial (Probespieler): seit wann und wie viele Matches seitdem (alle Matches, unabhängig von den Filtern)
function trialNote(p) {
  if (!p || p.status !== "trial") return "";
  const since = /^\d{4}-\d{2}-\d{2}$/.test(p.trialSince || "") ? p.trialSince : "";
  const list = S.matches.filter((m) => (!since || (m.date || "") >= since) && (m.players || []).some((r) => r.playerId === p.id));
  const w = list.filter((m) => result(m) === "W").length;
  return `<p class="trial-note"><span class="tag trial">Trial</span>${since ? ` seit ${esc(since.split("-").reverse().join("."))}` : ""} · ${list.length} ${list.length === 1 ? "Match" : "Matches"}${list.length ? ` (${w} gewonnen)` : ""}${S.isAdmin ? ' · Übernehmen unter Spieler → aufklappen → Status' : ""}</p>`;
}

const STATUS = { stamm: "Stammspieler", sub: "Sub", trial: "Trial (Probespieler)", staff: "Staff", ex: "Nicht mehr im Roster" };

// Tabelle: beste K/D zuerst, Spieler ohne Wert unten
const byKd = (a, b) => (b.kd ?? -1) - (a.kd ?? -1) || b.n - a.n || a.name.localeCompare(b.name, "de");
// Diagramm: beste KPR zuerst
const byKpr = (a, b) => (b.kpr ?? -1) - (a.kpr ?? -1) || b.n - a.n || a.name.localeCompare(b.name, "de");
// K/D/A zusammengezählt. Ein Wert, der in keinem Match eingetragen ist, wird "–" (nicht 0).
const kda = (s) => ["kills", "deaths", "assists"].map((f) => s.series.some((x) => x[f] !== null) ? s[f] : "–").join(" / ");
const link = (s) => `<a class="plink pl-av" href="#player-${esc(encodeURIComponent(s.id))}">${s.player ? avatar(s.player, 24) : ""}${esc(s.name)}</a>`;

// Form-Trend: Pfeil und Änderung der KPR der letzten 5 Matches gegenüber dem Schnitt
const ARROW = { up: "↑", down: "↓", flat: "→" };
const signedPct = (d) => { const p = Math.round(d * 100); return `${p > 0 ? "+" : p < 0 ? "−" : "±"}${Math.abs(p)} %`; };
function formTip(f) {
  return `Letzte ${f.n} Matches: KPR ${fmt2(f.kpr.recent)} (Schnitt ${fmt2(f.kpr.all)})${f.kd ? `, K/D ${fmt2(f.kd.recent)} (Schnitt ${fmt2(f.kd.all)})` : ""}`;
}
export function formBadge(s) {
  const f = formOf(s);
  if (!f) return `<span class="form none" title="Braucht mindestens ${FORM_N + 1} Matches mit Kills und Score">–</span>`;
  return `<span class="form ${f.dir}" title="${esc(formTip(f))}">${ARROW[f.dir]} ${signedPct(f.delta)}</span>`;
}

// ---------- Tabelle im Spieler-Tab ----------

// Am Handy wird aus jeder Zeile eine Karte: Die Beschriftung steht dann über dem Wert (data-label)
const cell = (label, value, cls = "") => `<td data-label="${esc(label)}"${cls ? ` class="${cls}"` : ""}>${value}</td>`;

// Auf dem Handy bleiben nur die ersten fünf Spalten (class "x" = nur am PC), die Agents stehen dort klein unter dem Namen
function statRow(s) {
  const top = s.agents.slice(0, 2).map((a) => esc(a.name)).join(", ");
  const agents = s.agents.slice(0, 3).map((a) => `${esc(a.name)} <span class="muted">${a.n}</span>`).join(" · ") || "–";
  return `<tr><td class="name">${link(s)}<small class="ps-ag">${s.n ? top || "–" : "noch kein Match"}</small></td>
    ${cell("K/D", fmt2(s.kd), "ps-kd")}${cell("KPR", fmt2(s.kpr))}${cell("FB/Match", fmt1(s.fbPer))}${cell("Form", formBadge(s))}
    ${cell("Matches", s.n, "x")}${cell("Win%", pct(s.wr), "x")}${cell("K/D/A", s.n ? kda(s) : "–", "x")}
    ${cell("Plants", s.plantsN ? fmt0(s.plants) : "–", "x")}${cell("Defuses", s.defusesN ? fmt0(s.defuses) : "–", "x")}
    ${cell("Agents", agents, "l x")}</tr>`;
}

// Die Besten über der Tabelle: K/D, First Bloods pro Match und Form. Nur wer mindestens ein Drittel so viele Matches
// hat wie der Spieler mit den meisten, damit nicht jemand mit einem einzigen guten Match oben steht.
function leaders(stats) {
  const most = Math.max(0, ...stats.map((s) => s.n));
  const pool = stats.filter((s) => s.status !== "ex" && s.n && s.n * 3 >= most);
  const best = (title, value, text) => {
    const top = pool.filter((s) => value(s) !== null).sort((a, b) => value(b) - value(a) || b.n - a.n)[0];
    return top ? `<a class="ps-top" href="#player-${esc(encodeURIComponent(top.id))}"><span>${title}</span><b>${text(top)}</b><em>${esc(top.name)}</em></a>` : "";
  };
  const delta = (s) => { const f = formOf(s); return f ? f.delta : null; };
  const cards = best("Beste K/D", (s) => s.kd, (s) => fmt2(s.kd))
    + best('<abbr title="First Bloods pro Match">FB pro Match</abbr>', (s) => s.fbPer, (s) => fmt1(s.fbPer))
    + best("Beste Form", delta, (s) => signedPct(delta(s)));
  return cards ? `<div class="ps-tops">${cards}</div>` : "";
}

// Statistik-Tabelle und KPR-Diagramm für den Spieler-Tab. filterBar muss vorher gelaufen sein.
export function playerTable() {
  if (!S.loaded.matches) return '<p class="loading">Lade Statistik …</p>';
  const list = filtered();
  if (!list.length) return noMatches("Hier steht dann für jeden Spieler K/D, KPR und mehr.");
  const stats = playerStats(list);
  const blocks = BLOCKS.map(([status, title]) => {
    const rows = stats.filter((s) => s.status === status).sort(byKd);
    if (!rows.length) return "";
    return `<tbody><tr class="grp"><th colspan="5">${title} <span>${rows.length}</span></th><th class="x" colspan="6"></th></tr>${rows.map(statRow).join("")}</tbody>`;
  }).join("");
  const table = `<section class="panel"><div class="panel-head"><h2>Statistik</h2><span class="hint">${nMatches(list.length)} · Name antippen für Details</span></div>
    <div class="table-wrap"><table class="rtable pstats">
      <thead><tr><th>Spieler</th><th aria-sort="descending">K/D ↓</th><th title="Kills pro Runde">KPR</th><th title="First Bloods pro Match">FB</th><th title="KPR der letzten ${FORM_N} Matches gegenüber dem Schnitt">Form</th><th class="x">Matches</th><th class="x">Win%</th><th class="x" title="Kills / Deaths / Assists, zusammengezählt">K/D/A</th>
        <th class="x">Plants</th><th class="x">Defuses</th><th class="l x">Agents</th></tr></thead>
      ${blocks}</table></div></section>`;

  const ranked = stats.filter((s) => s.kpr !== null).sort(byKpr);
  const chart = chartPanel("KPR pro Spieler", "Kills pro Runde",
    barChart({
      rows: ranked.map((s) => ({ label: s.name, tag: s.status === "sub" ? "Sub" : s.status === "trial" ? "Trial" : "", value: s.kpr, text: fmt2(s.kpr), tip: `${s.kprK} Kills in ${s.kprR} Runden` })),
      unit: "KPR", empty: "Noch keine Werte: Für die KPR braucht ein Match den Score und die Kills.",
    }),
    chartTable(["Spieler", "Kills", "Runden", "KPR"], ranked.map((s) => [s.name, s.kprK, s.kprR, fmt2(s.kpr)])));
  return leaders(stats) + table + chart;
}

// ---------- Detailseite ----------

function historyRow(x) {
  const m = x.m, d = fmtDate(m.date);
  const kda = [x.kills, x.deaths, x.assists].map((v) => v === null ? "–" : v).join('<span class="sep">/</span>');
  const extra = [x.kd !== null ? "K/D " + fmt2(x.kd) : "", x.kpr !== null ? "KPR " + fmt2(x.kpr) : ""].filter(Boolean).join(" · ");
  const score = x.res === "Q" ? "" : ` · <span class="nw">${esc(m.scoreUs)}:${esc(m.scoreThem)}</span>`;
  return `<a class="mrow ${x.res}" href="#match-${esc(m.id)}">
    <div class="mrow-date"><b>${esc(d.day)}</b>${esc(d.wd)}</div>
    <div class="mrow-main"><div class="mrow-map">${esc(m.map || "Map?")}</div>
      <div class="mrow-sub">${x.agent ? `<span class="tag">${esc(x.agent)}</span>` : ""}vs ${esc(m.opponent || "unbekannt")}${score}</div></div>
    <div class="score hstat" title="Kills / Deaths / Assists">${kda}${extra ? `<small>${extra}</small>` : ""}</div>
    <div class="res ${x.res}">${RES_LABEL[x.res]}</div>
  </a>`;
}

export function playerView(id) {
  const back = '<a class="back" href="#players"><i class="goback" aria-hidden="true"></i>Alle Spieler</a>';
  if (!S.loaded.players || !S.loaded.matches) return back + '<p class="loading">Lade Spieler …</p>';
  const p = S.players.find((x) => x.id === id);
  const inMatches = S.matches.some((m) => (m.players || []).some((row) => rowKey(row) === id));
  if (!p && !inMatches) return back + '<div class="empty"><h2>Spieler nicht gefunden</h2><p>Diesen Spieler gibt es nicht (mehr), und er steht in keinem Match.</p></div>';

  // Staff (z. B. die Managerin): nur Profil mit Bild, Riot-ID und Tracker, keine Statistik
  if (p && p.status === "staff") {
    return back + `<div class="view-head"><div><div class="eyebrow">Team · Staff</div><h1>${esc(p.name)}</h1>
        <p>Spielt nicht mit, deshalb ohne Statistik und Abzeichen.</p></div></div>` + profileHead(p);
  }
  const bar = filterBar(true);   // vor filtered(): räumt veraltete Filter weg
  const s = playerStats(filtered()).find((x) => x.id === id)
    // Nicht mehr im Roster und kein Match für diese Filter: leere Zeile mit dem Namen aus den alten Matches
    || { ...playerStats([], [{ id, name: playerStats(S.matches).find((x) => x.id === id).name }])[0], player: null, status: "ex" };

  const roles = p ? [p.role, p.role2].filter(Boolean).map((r) => `<span class="tag">${esc(r)}</span>`).join("") : "";
  const aliases = p && (p.aliases || []).length ? p.aliases.map(esc).join(" · ") : "";
  const head = `<div class="view-head"><div><div class="eyebrow">Spieler · ${STATUS[s.status]}</div><h1>${esc(s.name)}</h1>
      ${roles || aliases ? `<p class="pmeta">${roles}${aliases}</p>` : ""}${trialNote(p)}</div>
    <div class="head-side">${bar}</div></div>` + profileHead(p) + orphanNote(p);
  if (!s.n) {
    return back + head + (S.matches.length && !inMatches
      ? `<div class="empty"><h2>Noch kein Match</h2><p>${esc(s.name)} steht noch in keinem Match. Sobald ein Match mit diesem Spieler eingetragen ist, erscheinen hier Kennzahlen und Diagramme.</p></div>`
      : noMatches("Hier stehen dann Kennzahlen und Diagramme."));
  }

  const f = formOf(s);
  const formTile = f
    ? `<div class="stat form-tile ${f.dir}"><span>Form (letzte ${f.n})</span><b>${ARROW[f.dir]} ${signedPct(f.delta)}</b><small>${esc(formTip(f))}</small></div>`
    : `<div class="stat form-tile"><span>Form (letzte ${FORM_N})</span><b>–</b><small>braucht mindestens ${FORM_N + 1} Matches mit Kills und Score</small></div>`;
  const cards = tiles([
    ["K/D", fmt2(s.kd), s.kdN ? `${s.kdK} Kills : ${s.kdD} Deaths` : "keine Werte eingetragen"],
    ["KPR", fmt2(s.kpr), s.kprR ? `${s.kprK} Kills in ${s.kprR} Runden` : "braucht Score und Kills"],
    ["FB/Match", fmt1(s.fbPer), s.fbN ? `${s.fb} First Bloods` : "keine Werte eingetragen"],
    ["Plants/Match", fmt1(s.plantsPer), s.plantsN ? `${s.plants} Plants` : "keine Werte eingetragen"],
    ["Defuses/Match", fmt1(s.defusesPer), s.defusesN ? `${s.defuses} Defuses` : "keine Werte eingetragen"],
    ["Winrate", pct(s.wr), `${record(s)} in ${nMatches(s.n)}`],
  ]);
  const cardsWithForm = cards.replace(/<\/div>$/, formTile + "</div>");

  // Diagramme: älteste Matches links. Die Tabellen darunter: neueste oben, wie überall in der App.
  const point = (x, value) => {
    const d = fmtDate(x.m.date), year = d.wd.split(" ")[1] || "";   // das Jahr nur, wenn es nicht das laufende ist
    return { value, text: fmt2(value), title: d.full, sub: `${x.m.map || "Map?"} · vs ${x.m.opponent || "unbekannt"}`, x: d.day + year };
  };
  const where = (x) => [fmtDate(x.m.date).full, x.m.map || "–", x.m.opponent || "–"];
  const kprSeries = s.series.filter((x) => x.kpr !== null), kdSeries = s.series.filter((x) => x.kd !== null);
  const kprChart = chartPanel("KPR pro Match", "Kills pro Runde",
    lineChart({ points: kprSeries.map((x) => point(x, x.kpr)), area: true, unit: "KPR", label: "KPR pro Match", empty: "Noch keine Werte: Für die KPR braucht ein Match den Score und die Kills." }),
    chartTable(["Datum", "Map", "Gegner", "Kills", "Runden", "KPR"], kprSeries.slice().reverse().map((x) => [...where(x), x.kills, x.rounds, fmt2(x.kpr)])));
  const kdChart = chartPanel("K/D pro Match", "Linie bei 1,0: so viele Kills wie Deaths",
    lineChart({ points: kdSeries.map((x) => point(x, x.kd)), ref: 1, unit: "K/D", label: "K/D pro Match", empty: "Noch keine Werte: Für die K/D braucht ein Match Kills und Deaths." }),
    chartTable(["Datum", "Map", "Gegner", "Kills", "Deaths", "K/D"], kdSeries.slice().reverse().map((x) => [...where(x), x.kills, x.deaths, fmt2(x.kd)])));

  const maps = s.maps.filter((mp) => mp.kd !== null).sort((a, b) => b.kd - a.kd || a.name.localeCompare(b.name, "de"));
  const mapChart = chartPanel("K/D nach Map", "Strich bei 1,0",
    barChart({ rows: maps.map((mp) => ({ label: mp.name, value: mp.kd, text: fmt2(mp.kd), tip: `${mp.k} Kills : ${mp.d} Deaths in ${nMatches(mp.kdN)}` })), ref: 1, unit: "K/D", empty: "Noch keine Werte." }),
    chartTable(["Map", "Matches", "Kills", "Deaths", "K/D"], maps.map((mp) => [mp.name, mp.kdN, mp.k, mp.d, fmt2(mp.kd)])));
  const agentChart = chartPanel("Agents", "Anzahl Matches · Winrate",
    barChart({ rows: s.agents.map((a) => ({ label: a.name, value: a.n, text: `${a.n} · ${pct(a.wr)}`, short: String(a.n), tip: `Bilanz ${record(a)}, Winrate ${pct(a.wr)}` })), room: 5.5, unit: "Matches", empty: "Noch kein Agent eingetragen." }),
    chartTable(["Agent", "Matches", "Bilanz", "Winrate"], s.agents.map((a) => [a.name, a.n, record(a), pct(a.wr)])));

  // Agent-Pool (seit 22.11.2026, vorher im Tab "Analyse"): Rollen-Anteil und wer auf welcher Map was gespielt hat
  const pool = agentPool(filtered()).find((x) => x.id === id);
  const poolPanel = pool && pool.maps.length ? `<section class="panel"><div class="panel-head"><h2>Agent-Pool pro Map</h2>
      <span class="hint">${pool.roles.map((r) => `${esc(r.role === "?" ? "Rolle unbekannt" : r.role)} ${pct(r.share)}`).join(" · ")}</span></div>
    <div class="table-wrap"><table><thead><tr><th>Map</th><th>Matches</th><th class="l">Agents</th></tr></thead>
    <tbody>${pool.maps.map((mp) => `<tr><td class="name">${esc(mp.name)}</td><td>${mp.n}</td><td class="l">${mp.agents.map(([a, n]) => `<span class="tag">${esc(a)}${n > 1 ? ` ${n}×` : ""}</span>`).join("")}</td></tr>`).join("")}</tbody></table></div></section>` : "";

  const history = `<section class="sec"><div class="sec-head"><h2>Match-Historie</h2><span class="hint">${nMatches(s.n)}</span></div>
    <div class="match-list">${s.series.slice().reverse().map(historyRow).join("")}</div></section>`;

  return back + head + cardsWithForm + badgePanel(s.id) + `<div class="chart-grid">${kprChart}${kdChart}${mapChart}${agentChart}</div>` + poolPanel + history;
}
