// Match als Bild (Wunsch Tim, 25.12.2026): Ergebniskarte 1200×675 (Querformat, passt in die Discord-Vorschau).
// Wird direkt auf ein <canvas> gezeichnet, ohne Bibliothek und ohne Netz. Gebraucht von
//   - der Match-Seite: Knopf "Als Bild teilen" (Handy: Teilen-Menü, PC: Download)
//   - postMatch in js/discord.js: das Bild hängt am Discord-Post (klappt es nicht, geht der Post ohne Bild raus)
import { S } from "./state.js";
import { num, fmt2, fmtDate } from "./util.js";
import { result, roundInfo, kdOf } from "./stats.js";

const W = 1200, H = 675, SCALE = 1.5;
const C = { bg: "#0D0A14", ink: "#ECE8E1", muted: "#9A93AB", accent: "#AE92FF", accentLight: "#C9B6FF", accentInk: "#180B3B",
  win: "#3DD3AC", loss: "#FF6B76", lossSoft: "#3B1A22", draw: "#E7BE57", mvp: "#F1B53D", mvpInk: "#2A1E05", open: "#2F2942" };
const WORD = { W: ["SIEG", C.win], L: ["NIEDERLAGE", C.loss], D: ["UNENTSCHIEDEN", C.draw], Q: ["OFFEN", C.muted] };
const STAR = [256, 116, 293.03, 215.03, 398.66, 219.65, 315.92, 285.47, 344.17, 387.35, 256, 329, 167.83, 387.35, 196.08, 285.47, 113.34, 219.65, 218.97, 215.03];

// Unser Scoreboard wie auf der Match-Seite: nach Kills, bei Gleichstand nach K/D. Höchstens 5 Zeilen.
function rows(m) {
  return (m.players || []).filter((r) => !r.former).map((r) => {
    const p = r.playerId ? S.players.find((x) => x.id === r.playerId) : null;
    const k = num(r.kills), d = num(r.deaths);
    return { name: p ? p.name : String(r.name || "?").split("#")[0], agent: r.agent || "", k, d, a: num(r.assists), kd: kdOf(k, d) };
  }).sort((a, b) => ((b.k ?? -1) - (a.k ?? -1)) || ((b.kd ?? -1) - (a.kd ?? -1))).slice(0, 5);
}

// Text kürzen, bis er in die Breite passt
function fit(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + "…").width > max) t = t.slice(0, -1);
  return t + "…";
}
function rr(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }

function logo(ctx, x, y, s) {
  ctx.fillStyle = C.accent; rr(ctx, x, y, s, s, s * .215); ctx.fill();
  ctx.fillStyle = C.accentInk; ctx.beginPath();
  for (let i = 0; i < STAR.length; i += 2) ctx[i ? "lineTo" : "moveTo"](x + STAR[i] / 512 * s, y + STAR[i + 1] / 512 * s);
  ctx.closePath(); ctx.fill();
}

export async function matchCanvas(m) {
  // Schriften der App (css/look.css, css/app.css) sicher geladen, sonst zeichnet das Canvas mit Ersatzschrift
  try { await Promise.all(["600 40px Teko", "400 20px Barlow", "600 20px Barlow", "700 20px Barlow"].map((f) => document.fonts.load(f))); } catch (e) { /* dann eben Ersatzschrift */ }
  const cv = document.createElement("canvas");
  cv.width = W * SCALE; cv.height = H * SCALE;
  const ctx = cv.getContext("2d");
  ctx.scale(SCALE, SCALE);
  ctx.textBaseline = "alphabetic";

  // Hintergrund: fast schwarz, oben rechts Lila, unten links Grün
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  const glow = (x, y, r, col) => { const g = ctx.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, col); g.addColorStop(1, "rgba(0,0,0,0)"); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H); };
  glow(W, 0, 760, "rgba(59,42,122,.95)");
  glow(0, H, 560, "rgba(15,58,51,.9)");

  // Links: Logo, Map und Gegner, Ergebnis
  const L = 56;
  logo(ctx, L, 48, 46);
  ctx.fillStyle = C.ink; ctx.font = "600 34px Teko"; ctx.letterSpacing = "2px";
  ctx.fillText("SCRIMSTAR", L + 58, 84); ctx.letterSpacing = "0px";

  const r = result(m), [word, col] = WORD[r] || WORD.Q, d = fmtDate(m.date);
  ctx.fillStyle = C.accentLight; ctx.font = "600 28px Barlow";
  ctx.fillText(fit(ctx, [m.map, m.opponent ? "vs " + m.opponent : ""].filter(Boolean).join(" · ") || "Match", 470), L, 168);
  ctx.fillStyle = C.muted; ctx.font = "400 21px Barlow";
  ctx.fillText([m.type || "Match", d.full !== "–" ? `${d.wd ? d.wd.slice(0, 2) + " " : ""}${d.day}${String(m.date || "").slice(0, 4)}` : ""].filter(Boolean).join(" · "), L, 198);

  const us = num(m.scoreUs), them = num(m.scoreThem);
  let x = L;
  ctx.font = "600 170px Teko";
  if (us !== null && them !== null) {
    ctx.fillStyle = C.ink; ctx.fillText(String(us), x, 370); x += ctx.measureText(String(us)).width;
    ctx.fillStyle = C.muted; ctx.fillText(":", x, 370); x += ctx.measureText(":").width;
    ctx.fillStyle = C.ink; ctx.fillText(String(them), x, 370); x += ctx.measureText(String(them)).width + 20;
  }
  ctx.fillStyle = col; ctx.font = `600 ${word.length > 6 ? 44 : 58}px Teko`; ctx.letterSpacing = "2px";
  ctx.fillText(word, x, 362); ctx.letterSpacing = "0px";

  // Rundenverlauf: ein Kästchen pro Runde, Pistol-Runden umrandet, Lücke zwischen den Hälften
  const ri = roundInfo(m);
  if (ri && ri.n) {
    const gap = 3, half = 12, n = ri.n;
    const sz = Math.min(16, (470 - half - gap * (n - 1)) / n);
    let rx = L;
    const ry = 560;
    ri.rounds.split("").forEach((c, i) => {
      if (i === 12) rx += half;
      ctx.fillStyle = c === "W" ? C.win : c === "L" ? C.lossSoft : C.open;
      rr(ctx, rx, ry, sz, sz * 1.5, 3); ctx.fill();
      if (c === "L") { ctx.strokeStyle = "rgba(255,107,118,.4)"; ctx.lineWidth = 1.5; rr(ctx, rx + .75, ry + .75, sz - 1.5, sz * 1.5 - 1.5, 3); ctx.stroke(); }
      if (i === 0 || i === 12) { ctx.strokeStyle = C.ink; ctx.lineWidth = 2; rr(ctx, rx - 3, ry - 3, sz + 6, sz * 1.5 + 6, 5); ctx.stroke(); }
      rx += sz + gap;
    });
    const parts = [];
    if (ri.atk.w + ri.atk.l) parts.push(["Angriff ", `${ri.atk.w}:${ri.atk.l}`]);
    if (ri.def.w + ri.def.l) parts.push(["Vert. ", `${ri.def.w}:${ri.def.l}`]);
    if (ri.pistolN) parts.push(["Pistols ", `${ri.pistolW}/${ri.pistolN}`]);
    let tx = L;
    for (const [a, b] of parts) {
      ctx.font = "400 19px Barlow"; ctx.fillStyle = C.muted; ctx.fillText(a, tx, 616); tx += ctx.measureText(a).width;
      ctx.font = "700 19px Barlow"; ctx.fillStyle = C.ink; ctx.fillText(b, tx, 616); tx += ctx.measureText(b).width + 22;
    }
  }

  // Rechts: Scoreboard, beste Zeile (MVP = meiste Kills) hervorgehoben
  const list = rows(m), R0 = 574, R1 = W - 56, RW = R1 - R0;
  if (list.length) {
    const rowH = 72, top = (H - (list.length * rowH + 34)) / 2 + 34;
    ctx.font = "400 15px Barlow"; ctx.fillStyle = C.muted;
    ctx.fillText("Spieler", R0 + 18, top - 12);
    ctx.textAlign = "right"; ctx.fillText("K / D / A", R1 - 130, top - 12); ctx.fillText("K/D", R1 - 18, top - 12); ctx.textAlign = "left";
    list.forEach((p, i) => {
      const y = top + i * rowH, mvp = i === 0 && p.k !== null;
      if (mvp) {
        const g = ctx.createLinearGradient(R0, 0, R1, 0); g.addColorStop(0, "rgba(174,146,255,.18)"); g.addColorStop(.75, "rgba(174,146,255,0)");
        ctx.fillStyle = g; rr(ctx, R0, y + 2, RW, rowH - 6, 12); ctx.fill();
      }
      ctx.fillStyle = C.ink; ctx.font = "700 25px Barlow";
      const name = fit(ctx, p.name, mvp ? 170 : 240);
      ctx.fillText(name, R0 + 18, y + 36);
      if (mvp) {
        const bx = R0 + 18 + ctx.measureText(name).width + 10;
        ctx.font = "700 14px Barlow"; const bw = ctx.measureText("MVP").width + 18;
        ctx.fillStyle = C.mvp; rr(ctx, bx, y + 16, bw, 24, 12); ctx.fill();
        ctx.fillStyle = C.mvpInk; ctx.fillText("MVP", bx + 9, y + 33);
      }
      ctx.fillStyle = C.muted; ctx.font = "400 17px Barlow"; ctx.fillText(fit(ctx, p.agent, 240), R0 + 18, y + 60);
      // K groß, D und A klein dahinter (rechtsbündig)
      const rest = ` / ${p.d ?? "–"} / ${p.a ?? "–"}`;
      ctx.textAlign = "right";
      ctx.font = "600 25px Teko"; ctx.fillStyle = C.muted; ctx.fillText(rest, R1 - 130, y + 46);
      const rw = ctx.measureText(rest).width;
      ctx.font = "600 42px Teko"; ctx.fillStyle = C.ink; ctx.fillText(String(p.k ?? "–"), R1 - 130 - rw, y + 46);
      ctx.font = "600 30px Teko"; ctx.fillStyle = p.kd !== null && p.kd >= 1 ? C.win : C.ink; ctx.fillText(fmt2(p.kd), R1 - 18, y + 46);
      ctx.textAlign = "left";
    });
  }
  return cv;
}

export const fileName = (m) => `ScrimStar ${[m.map, m.opponent, m.date].filter(Boolean).join(" ")}.png`.replace(/[^\p{L}\p{N} ._-]+/gu, "");

export async function matchImage(m) {
  const cv = await matchCanvas(m);
  return new Promise((ok, no) => cv.toBlob((b) => (b ? ok(b) : no(new Error("Bild ließ sich nicht erstellen."))), "image/png"));
}

// Teilen: Handy (und alles, was Dateien teilen kann) über das Teilen-Menü, sonst herunterladen
export async function shareMatch(m) {
  const blob = await matchImage(m);
  const file = new File([blob], fileName(m), { type: "image/png" });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: "ScrimStar" }); return "shared"; }
    catch (e) { if (e && e.name === "AbortError") return "cancelled"; /* sonst herunterladen */ }
  }
  const url = URL.createObjectURL(blob), a = document.createElement("a");
  a.href = url; a.download = file.name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return "downloaded";
}
