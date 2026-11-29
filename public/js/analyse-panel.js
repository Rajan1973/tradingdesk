// The Analyse tab: one stock, or two compared, read by fixed rules (public/lib/analyse.js) from
// weekly / daily / hourly / 15-minute bars and the company's reported results. No AI model.

import { api, esc, fmtPrice, ticker } from "./api.js";
import { technical, fundamentals, compare } from "../lib/analyse.js";
import { findSymbol, symbolSuggest } from "./panels.js";

const TFS = { "1W": 400, "1D": 600, "1h": 500, "15m": 400 };
const TF_NAME = { "1W": "Weekly", "1D": "Daily", "1h": "1 hour", "15m": "15 min" };
const name = (s) => ticker(s).replace(/\.(NS|BO)$/, "");
const fmt = (v, d = 2) => (Number.isFinite(v) ? v.toLocaleString("en-IN", { maximumFractionDigits: d }) : "—");

let last = { a: "", b: "" };

export function renderAnalyse(side, app) {
  const chart = app.active?.cfg.symbol || "";
  side.innerHTML = `<div class="an pad">
    <form id="anForm" class="an-form">
      <label class="field">Stock<input id="anA" autocomplete="off" placeholder="Name or code: Eicher, TVSMOTOR" value="${esc(last.a || (/\.(NS|BO)$/.test(chart) ? name(chart) : ""))}"></label>
      <label class="field">Compare with <span class="muted">(optional)</span><input id="anB" autocomplete="off" placeholder="Second stock" value="${esc(last.b)}"></label>
      <button class="btn primary" type="submit" id="anGo">Analyse</button>
    </form>
    <p class="hint-text">Rule-based: trend on weekly, daily, 1-hour and 15-minute charts, Key Levels zones, Simple Volume signals and reported results. Same inputs, same answer. Not investment advice.</p>
    <div id="anOut"></div></div>`;
  const a = side.querySelector("#anA"), b = side.querySelector("#anB"), out = side.querySelector("#anOut");
  for (const box of [a, b]) {
    symbolSuggest(box, (sym) => {
      box.value = name(sym);
      box.dataset.sym = sym;
    });
    box.oninput = () => delete box.dataset.sym;
  }
  side.querySelector("#anForm").onsubmit = (e) => {
    e.preventDefault();
    run(app, out, a, b);
  };
}

// Which stock each box means; asks when a name fits several.
async function resolveBox(box) {
  const text = box.value.trim();
  if (!text) return null;
  if (box.dataset.sym) return { symbol: box.dataset.sym };
  const r = await findSymbol(text);
  return { ...r, text };
}

async function run(app, out, a, b) {
  last = { a: a.value.trim(), b: b.value.trim() };
  if (!last.a) return (out.innerHTML = '<p class="hint-text">Enter a stock to analyse.</p>');
  out.innerHTML = '<p class="hint-text">Finding the stocks…</p>';
  const picks = [await resolveBox(a), await resolveBox(b)];
  // Ask before researching: a name with several matches gets a list to choose from.
  for (const [k, p] of picks.entries()) {
    if (!p || p.symbol) continue;
    const box = k ? b : a;
    if (p.choices) {
      // One button per company, its NSE listing when it has one.
      const byName = new Map();
      for (const c of p.choices) if (!byName.has(name(c.symbol)) || /\.NS$/i.test(c.symbol)) byName.set(name(c.symbol), c);
      out.innerHTML = `<div class="an-ask"><p>Which stock did you mean by <b>${esc(p.text)}</b>?</p>${[...byName.values()]
        .slice(0, 8)
        .map((c) => `<button class="btn small" type="button" data-pick="${esc(c.symbol)}">${esc(name(c.symbol))} <span class="muted">${esc(c.name || "")}</span></button>`)
        .join("")}</div>`;
      out.querySelectorAll("[data-pick]").forEach((x) => (x.onclick = () => ((box.value = name(x.dataset.pick)), (box.dataset.sym = x.dataset.pick), run(app, out, a, b))));
      return;
    }
    return (out.innerHTML = `<p class="an-err">${esc(p.error || `No NSE or BSE stock matches "${p.text}". Try its NSE code or full name.`)}</p>`);
  }
  const syms = picks.filter(Boolean).map((p) => p.symbol);
  out.innerHTML = `<p class="hint-text">Reading ${syms.map(name).join(" and ")}: four timeframes and the reported results…</p>`;
  let reports;
  try {
    reports = await Promise.all(syms.map(load));
  } catch (e) {
    return (out.innerHTML = `<p class="an-err">${esc(e.message)}</p>`);
  }
  out.innerHTML = (reports.length === 2 ? compareHtml(reports[0], reports[1]) : "") + reports.map((r) => stockHtml(r, reports.length === 1)).join("");
  out.querySelectorAll("[data-chart]").forEach((x) => (x.onclick = () => app.setSymbol(x.dataset.chart)));
  out.querySelectorAll("[data-mark]").forEach((x) => (x.onclick = () => mark(app, reports.find((r) => r.symbol === x.dataset.mark))));
}

async function load(symbol) {
  const tf = {};
  await Promise.all(Object.entries(TFS).map(async ([k, n]) => (tf[k] = (await api.candles(symbol, k, n).catch(() => null))?.candles || [])));
  if (!tf["1D"].length) throw new Error(`No daily prices for ${name(symbol)}.`);
  const [annual, quarterly] = await Promise.all(["", "&frequency=quarterly"].map((f) => api.get(`/api/financials?symbol=${encodeURIComponent(symbol)}${f}`).catch(() => null)));
  return { symbol, tech: technical(tf), fund: fundamentals(annual, quarterly), lastTime: tf["1D"].at(-1).time, startTime: tf["1D"].at(-60)?.time ?? tf["1D"][0].time };
}

const dots = (s) => (s == null ? '<span class="muted">n/a</span>' : `<span class="an-dots" aria-label="${s} of 2">${"●".repeat(s)}${"○".repeat(2 - s)}</span>`);
const tone = (label) => (label === "Uptrend" ? "up" : label === "Downtrend" ? "down" : "");

function planHtml(p) {
  if (!p.ok)
    return `<div class="an-plan"><b>${esc(p.label)}</b><p class="muted">${esc(p.why)}</p>${p.supports ? `<p class="muted">Supports: ${p.supports.map((z) => `${fmt(z[0])}-${fmt(z[1])}`).join(", ") || "—"}. Resistances: ${(p.resistances || []).map((z) => `${fmt(z[0])}-${fmt(z[1])}`).join(", ") || "—"}.</p>` : ""}</div>`;
  return `<div class="an-plan ok"><b>${esc(p.label)}</b>
    <div class="an-grid"><span>Entry</span><b>${fmt(p.entry)}</b><span>Stop</span><b class="down">${fmt(p.stop)}</b><span>Target 1</span><b class="up">${fmt(p.t1)}</b><span>Target 2</span><b class="up">${fmt(p.t2)}</b><span>Reward/risk</span><b>${fmt(p.rr)}</b><span>Risk</span><b>${fmt(p.riskPct)}%</b>${Number.isFinite(p.vwap) ? `<span>VWAP today</span><b>${fmt(p.vwap)}</b>` : ""}</div>
    <p class="muted">Buy near the top of the ${fmt(p.support[0])}-${fmt(p.support[1])} support; stop below it. Resistances: ${p.resistances.map((z) => `${fmt(z[0])}-${fmt(z[1])}`).join(", ") || "none above"}.</p></div>`;
}

function stockHtml(r, open) {
  const t = r.tech, f = r.fund, v = t.volume;
  return `<details class="an-stock" ${open ? "open" : ""}><summary><b>${esc(name(r.symbol))}</b> ₹${fmtPrice(t.price)} <span class="an-chip">Technical ${t.score}/10</span>${f ? `<span class="an-chip">Fundamental ${f.score}/10</span><span class="an-chip">${esc(f.valuation)}${Number.isFinite(f.metrics.pe) ? `, P/E ${f.metrics.pe}` : ""}</span>` : ""}</summary>
    <div class="row-flex an-acts"><button class="btn small" data-chart="${esc(r.symbol)}">Open chart</button><button class="btn small primary" data-mark="${esc(r.symbol)}">Mark levels on chart</button></div>
    <h4>Trend by timeframe</h4>
    <table class="t an-tf"><tbody>${Object.entries(t.trends)
      .map(([k, x]) => `<tr><td class="l">${TF_NAME[k]}</td><td class="l ${x ? tone(x.label) : ""}">${x ? x.label : "—"}</td><td title="Five checks: +1 or -1 each">${x ? (x.score > 0 ? "+" : "") + x.score : ""}</td><td>${x ? `RSI ${fmt(x.rsi, 1)}` : ""}</td></tr>`)
      .join("")}</tbody></table>
    ${v ? `<h4>Volume (daily)</h4><p>${v.pocketPivots20} pocket pivot${v.pocketPivots20 === 1 ? "" : "s"} and ${v.distribution20} heavy down day${v.distribution20 === 1 ? "" : "s"} in the last 20 days. ${v.table.map((x) => `${esc(x.label)} ${esc(x.text)}`).join(" · ")}${v.events.length ? ` · Latest: ${v.events.map((e) => esc(e.text)).join(", ")}` : ""}</p>` : ""}
    <h4>Trade plans</h4>${planHtml(t.swing)}${planHtml(t.intraday)}
    ${
      f
        ? `<h4>Fundamentals</h4><table class="t an-fund"><tbody>${f.checks.map((c) => `<tr><td class="l">${esc(c.label)}</td><td class="l">${esc(c.value)}</td><td>${dots(c.score)}</td></tr>`).join("")}</tbody></table>
      <p class="muted">Market cap ₹${fmt(f.metrics.marketCapCr, 0)} Cr · P/B ${fmt(f.metrics.pb)} · 52-week ${fmt(f.metrics.low52)}-${fmt(f.metrics.high52)}</p>`
        : '<p class="muted">No reported results available.</p>'
    }</details>`;
}

function compareHtml(a, b) {
  const c = compare(a, b);
  const [na, nb] = [name(a.symbol), name(b.symbol)];
  const verdict = c.leader ? `On these rules <b>${esc(c.leader === "a" ? na : nb)}</b> scores higher: ${c.totals[c.leader]} of 20 against ${c.totals[c.leader === "a" ? "b" : "a"]}.` : `On these rules they score the same (${c.totals.a} of 20).`;
  const cell = (v, win) => `<td class="${win ? "an-win" : ""}">${fmt(v)}</td>`;
  return `<div class="an-compare"><h4>${esc(na)} vs ${esc(nb)}</h4><p>${verdict} ${esc(na)} leads on ${c.wins.a} measures, ${esc(nb)} on ${c.wins.b}.</p>
    <table class="t"><thead><tr><th class="l"></th><th>${esc(na)}</th><th>${esc(nb)}</th></tr></thead><tbody>${c.rows
      .map((r) => `<tr><td class="l">${esc(r.label)}</td>${cell(r.a, r.win === "a")}${cell(r.b, r.win === "b")}</tr>`)
      .join("")}</tbody></table><p class="muted">Lower is better for P/E and price/book. Check the plans below before acting.</p></div>`;
}

// The swing plan and nearby zones as horizontal rays on that stock's chart, replacing any earlier
// analysis lines (their ids start with "an-"); your own drawings stay.
function mark(app, r) {
  if (!r) return;
  const p = r.tech.swing;
  const keep = app.getDrawings(r.symbol).filter((d) => !String(d.id).startsWith("an-"));
  const at = r.startTime;
  const ray = (price, color, text) => [
    { id: `an-${Math.random().toString(36).slice(2, 9)}`, type: "hray", points: [{ time: at, price }], color },
    { id: `an-${Math.random().toString(36).slice(2, 9)}`, type: "text", points: [{ time: at, price }], text, color },
  ];
  const items = [];
  // A zone edge that is also the entry or a target gets just the plan's line, not two labels.
  const planned = new Set(p.ok ? [p.entry, p.t1, p.t2] : []);
  for (const z of p.supports || []) if (!planned.has(z[1])) items.push(...ray(z[1], "#2196f3", `Support ${fmt(z[0])}-${fmt(z[1])}`));
  for (const z of p.resistances || []) if (!planned.has(z[0])) items.push(...ray(z[0], "#ff9800", `Resistance ${fmt(z[0])}-${fmt(z[1])}`));
  if (p.ok) {
    items.push(...ray(p.entry, "#2962ff", `Swing entry ${fmt(p.entry)}`), ...ray(p.stop, "#f23645", `Stop ${fmt(p.stop)}`), ...ray(p.t1, "#089981", `Target 1 ${fmt(p.t1)}`));
    if (p.t2 !== p.t1) items.push(...ray(p.t2, "#089981", `Target 2 ${fmt(p.t2)}`));
  }
  app.saveDrawings(r.symbol, [...keep, ...items]);
  app.setSymbol(r.symbol);
  app.toast(`${name(r.symbol)}: ${items.length / 2} levels marked. Your own drawings are untouched; Analyse again to replace these.`);
}
