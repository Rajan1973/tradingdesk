// The Analyse tab: one stock, or two compared, or a whole watchlist / portfolio scanned, read by fixed
// rules (public/lib/analyse.js) from weekly / daily / hourly / 15-minute bars and the company's
// reported results. No AI model.

import { api, esc, fmtPrice, ticker } from "./api.js";
import { technical, fundamentals, compare, verdict } from "../lib/analyse.js";
import { isIntraday } from "../lib/series.js";
import { findSymbol, symbolSuggest } from "./panels.js";
import { BROKER_LISTS } from "./broker.js";

const TFS = { "1W": 400, "1D": 600, "1h": 500, "15m": 400 };
const TF_NAME = { "1W": "Weekly", "1D": "Daily", "1h": "1 hour", "15m": "15 min" };
const MODES = { both: "Technical and fundamental", technical: "Technical only", fundamental: "Fundamental only" };
const SCAN_MAX = 50;
const name = (s) => ticker(s).replace(/\.(NS|BO)$/, "");
const fmt = (v, d = 2) => (Number.isFinite(v) ? v.toLocaleString("en-IN", { maximumFractionDigits: d }) : "—");

let last = { a: "", b: "", mode: "both", list: "" };

export function renderAnalyse(side, app) {
  const chart = app.active?.cfg.symbol || "";
  const lists = Object.keys(app.state.watchlists || {}).filter((n) => (app.state.watchlists[n] || []).some((s) => !s.startsWith("§")));
  const listName = (n) => (BROKER_LISTS.includes(n) ? `${n} portfolio` : n);
  side.innerHTML = `<div class="an pad">
    <form id="anForm" class="an-form">
      <label class="field">Stock<input id="anA" autocomplete="off" placeholder="Name or code: Eicher, TVSMOTOR" value="${esc(last.a || (/\.(NS|BO)$/.test(chart) ? name(chart) : ""))}"></label>
      <label class="field">Compare with <span class="muted">(optional)</span><input id="anB" autocomplete="off" placeholder="Second stock" value="${esc(last.b)}"></label>
      <label class="field">Look at<select id="anMode">${Object.entries(MODES).map(([k, v]) => `<option value="${k}" ${k === last.mode ? "selected" : ""}>${v}</option>`).join("")}</select></label>
      <button class="btn primary" type="submit" id="anGo">Analyse</button>
    </form>
    <details class="an-scanbox" ${last.list ? "open" : ""}><summary>Scan a watchlist or portfolio</summary>
      <p class="hint-text">Every stock in the list, read by the same rules: which look worth adding, which look weak enough to short.</p>
      <div class="row-flex an-acts"><select id="anList">${lists.map((n) => `<option value="${esc(n)}" ${n === (last.list || app.state.activeWatchlist) ? "selected" : ""}>${esc(listName(n))} (${app.state.watchlists[n].filter((s) => !s.startsWith("§")).length})</option>`).join("")}</select><button class="btn small" type="button" id="anScan">Scan</button></div>
    </details>
    <p class="hint-text">Rule-based: trend on weekly, daily, 1-hour and 15-minute charts, Key Levels zones, Simple Volume signals and reported results. Same inputs, same answer. Not investment advice.</p>
    <div id="anOut"></div></div>`;
  const a = side.querySelector("#anA"), b = side.querySelector("#anB"), out = side.querySelector("#anOut"), mode = side.querySelector("#anMode");
  for (const box of [a, b]) {
    symbolSuggest(box, (sym) => {
      box.value = name(sym);
      box.dataset.sym = sym;
    });
    box.oninput = () => delete box.dataset.sym;
  }
  mode.onchange = () => (last.mode = mode.value);
  side.querySelector("#anForm").onsubmit = (e) => {
    e.preventDefault();
    run(app, out, a, b);
  };
  side.querySelector("#anScan").onclick = () => scan(app, out, side.querySelector("#anList").value, (sym) => {
    a.value = name(sym);
    a.dataset.sym = sym;
    b.value = "";
    delete b.dataset.sym;
    run(app, out, a, b);
  });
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
  last = { ...last, a: a.value.trim(), b: b.value.trim() };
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
  out.innerHTML = `<p class="hint-text">Reading ${syms.map(name).join(" and ")}: ${last.mode === "fundamental" ? "the reported results" : last.mode === "technical" ? "four timeframes" : "four timeframes and the reported results"}…</p>`;
  let reports;
  try {
    reports = await Promise.all(syms.map((s) => load(s, last.mode)));
  } catch (e) {
    return (out.innerHTML = `<p class="an-err">${esc(e.message)}</p>`);
  }
  out.innerHTML = (reports.length === 2 ? compareHtml(reports[0], reports[1]) : "") + reports.map((r) => stockHtml(r, reports.length === 1, app)).join("");
  out.querySelectorAll("[data-chart]").forEach((x) => (x.onclick = () => app.setSymbol(x.dataset.chart)));
  out.querySelectorAll("[data-mark]").forEach((x) => (x.onclick = () => mark(app, reports.find((r) => r.symbol === x.dataset.mark), x.parentElement.querySelector(".an-on").value)));
  out.querySelectorAll("[data-clear]").forEach((x) => (x.onclick = () => clearMarks(app, x.dataset.clear)));
}

async function load(symbol, mode = "both") {
  const tf = {};
  let tech = null, fund = null;
  if (mode !== "fundamental") {
    await Promise.all(Object.entries(TFS).map(async ([k, n]) => (tf[k] = (await api.candles(symbol, k, n).catch(() => null))?.candles || [])));
    if (!tf["1D"].length) throw new Error(`No daily prices for ${name(symbol)}.`);
    tech = technical(tf);
  }
  if (mode !== "technical") {
    const [annual, quarterly] = await Promise.all(["", "&frequency=quarterly"].map((f) => api.get(`/api/financials?symbol=${encodeURIComponent(symbol)}${f}`).catch(() => null)));
    fund = fundamentals(annual, quarterly);
    if (!fund && mode === "fundamental") throw new Error(`No reported results for ${name(symbol)}.`);
  }
  const at = (bars, back) => bars?.at(-back)?.time ?? bars?.[0]?.time;
  return { symbol, mode, tech, fund, price: tech?.price ?? fund?.now.price, startTime: at(tf["1D"], 60), intraStart: at(tf["15m"], 60) };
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

// EPS and P/E on the last four quarters, the last full year and the latest quarter × 4, with a
// one-line reading of the direction.
function earningsHtml(n) {
  if (!n || ![n.ttm.eps, n.fy.eps, n.quarter.eps].some(Number.isFinite)) return "";
  const rowOf = (label, title, eps, pe) => `<tr><td class="l" title="${esc(title)}">${label}</td><td>${fmt(eps)}</td><td>${fmt(pe, 1)}</td></tr>`;
  const [q, t, y] = [n.quarter.pe, n.ttm.pe, n.fy.pe];
  const read =
    [q, t, y].every(Number.isFinite) && q < t && t < y
      ? "Earnings are rising: the P/E gets lower on more recent earnings."
      : [q, t, y].every(Number.isFinite) && q > t && t > y
        ? "Earnings are slipping: the P/E gets higher on more recent earnings."
        : "";
  const ago = Number.isFinite(n.quarter.yearAgo) ? ` Same quarter a year earlier (${esc(n.quarter.yearAgoPeriod)}): EPS ${fmt(n.quarter.yearAgo)}.` : "";
  return `<h4>Earnings and P/E now <span class="muted">at ₹${fmt(n.price)}</span></h4>
    <table class="t an-pe"><thead><tr><th class="l">Basis</th><th>EPS ₹</th><th>P/E</th></tr></thead><tbody>
      ${rowOf(`TTM <span class="muted">${esc(n.ttm.periods ? n.ttm.periods.replace(" to ", "–") : "")}</span>`, "Trailing twelve months: the last four quarters added up", n.ttm.eps, n.ttm.pe)}
      ${rowOf(`Year <span class="muted">${esc(n.fy.period)}</span>`, "The last full financial year", n.fy.eps, n.fy.pe)}
      ${rowOf(`Quarter ×4 <span class="muted">${esc(n.quarter.period)}</span>`, "The latest quarter's EPS, times four for a yearly rate", n.quarter.eps, n.quarter.pe)}
    </tbody></table>${read || ago ? `<p class="muted">${read}${ago}</p>` : ""}`;
}

// The timeframes on screen, this chart's first, for "Mark levels on".
function tfOptions(app) {
  const act = app.active?.cfg.tf;
  const tfs = [...new Set([act, ...app.panes.map((p) => p.cfg.tf)].filter(Boolean))];
  return tfs.map((tf, i) => `<option value="${esc(tf)}">${i ? `${esc(tf)} chart` : `This chart (${esc(tf)})`}</option>`).join("") + '<option value="all">All timeframes</option>';
}

function stockHtml(r, open, app) {
  const t = r.tech, f = r.fund, v = t?.volume;
  const pe = f?.metrics.peTtm ?? f?.metrics.pe;
  return `<details class="an-stock" ${open ? "open" : ""}><summary><b>${esc(name(r.symbol))}</b> ₹${fmtPrice(r.price)} ${t ? `<span class="an-chip">Technical ${t.score}/10</span>` : ""}${f ? `<span class="an-chip">Fundamental ${f.score}/10</span><span class="an-chip">${esc(f.valuation)}${Number.isFinite(pe) ? `, P/E ${fmt(pe, 1)}` : ""}</span>` : ""}</summary>
    <div class="row-flex an-acts"><button class="btn small" data-chart="${esc(r.symbol)}">Open chart</button>${
      t
        ? `<span class="an-markrow"><button class="btn small primary" data-mark="${esc(r.symbol)}">Mark levels on</button><select class="an-on" aria-label="Which chart to mark">${tfOptions(app)}</select></span><button class="btn small" data-clear="${esc(r.symbol)}" title="Remove the levels Analyse drew on ${esc(name(r.symbol))}'s charts">Clear marks</button>`
        : ""
    }</div>
    ${f ? earningsHtml(f.now) : ""}
    ${
      t
        ? `<h4>Trend by timeframe</h4>
    <table class="t an-tf"><tbody>${Object.entries(t.trends)
      .map(([k, x]) => `<tr><td class="l">${TF_NAME[k]}</td><td class="l ${x ? tone(x.label) : ""}">${x ? x.label : "—"}</td><td title="Five checks: +1 or -1 each">${x ? (x.score > 0 ? "+" : "") + x.score : ""}</td><td>${x ? `RSI ${fmt(x.rsi, 1)}` : ""}</td></tr>`)
      .join("")}</tbody></table>
    ${v ? `<h4>Volume (daily)</h4><p>${v.pocketPivots20} pocket pivot${v.pocketPivots20 === 1 ? "" : "s"} and ${v.distribution20} heavy down day${v.distribution20 === 1 ? "" : "s"} in the last 20 days. ${v.table.map((x) => `${esc(x.label)} ${esc(x.text)}`).join(" · ")}${v.events.length ? ` · Latest: ${v.events.map((e) => esc(e.text)).join(", ")}` : ""}</p>` : ""}
    <h4>Trade plans</h4>${planHtml(t.swing)}${planHtml(t.intraday)}`
        : ""
    }
    ${
      f
        ? `<h4>Fundamentals</h4><table class="t an-fund"><tbody>${f.checks.map((c) => `<tr><td class="l">${esc(c.label)}</td><td class="l">${esc(c.value)}</td><td>${dots(c.score)}</td></tr>`).join("")}</tbody></table>
      <p class="muted">Market cap ₹${fmt(f.metrics.marketCapCr, 0)} Cr · P/B ${fmt(f.metrics.pb)} · 52-week ${fmt(f.metrics.low52)}-${fmt(f.metrics.high52)}</p>`
        : r.mode === "technical"
          ? ""
          : '<p class="muted">No reported results available.</p>'
    }</details>`;
}

function compareHtml(a, b) {
  const c = compare(a, b);
  const [na, nb] = [name(a.symbol), name(b.symbol)];
  const outOf = a.mode === "both" ? 20 : 10;
  const verdictText = c.leader ? `On these rules <b>${esc(c.leader === "a" ? na : nb)}</b> scores higher: ${c.totals[c.leader]} of ${outOf} against ${c.totals[c.leader === "a" ? "b" : "a"]}.` : `On these rules they score the same (${c.totals.a} of ${outOf}).`;
  const cell = (v, win) => `<td class="${win ? "an-win" : ""}">${fmt(v)}</td>`;
  return `<div class="an-compare"><h4>${esc(na)} vs ${esc(nb)}</h4><p>${verdictText} ${esc(na)} leads on ${c.wins.a} measures, ${esc(nb)} on ${c.wins.b}.</p>
    <table class="t an-cmp"><thead><tr><th class="l"></th><th>${esc(na)}</th><th>${esc(nb)}</th></tr></thead><tbody>${c.rows
      .map((r) => `<tr><td class="l" title="${esc(r.full)}">${esc(r.label)}</td>${cell(r.a, r.win === "a")}${cell(r.b, r.win === "b")}</tr>`)
      .join("")}</tbody></table><p class="muted">Hover a row name for what it means. Lower is better for P/E and P/B. TTM is the last four quarters; FY the last full year.</p></div>`;
}

// ---------- scanning a list ----------
async function scan(app, out, list, analyseOne) {
  last.list = list;
  const mode = last.mode;
  const all = (app.state.watchlists[list] || []).filter((s) => !s.startsWith("§") && !s.startsWith("^"));
  const syms = all.slice(0, SCAN_MAX);
  if (!syms.length) return (out.innerHTML = '<p class="hint-text">That list has no stocks.</p>');
  const rows = [];
  let done = 0, failed = 0;
  const show = () => (out.innerHTML = `<p class="hint-text">Scanning ${esc(list)}: ${done} of ${syms.length}…</p>`);
  show();
  // Four at a time, so the data source isn't flooded.
  const queue = [...syms];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let s; (s = queue.shift()); ) {
        try {
          const r = await load(s, mode);
          rows.push({ r, v: verdict(r, mode) });
        } catch {
          failed++;
        }
        done++;
        show();
      }
    }),
  );
  const score = (x) => (x.r.tech?.score ?? 0) + (x.r.fund?.score ?? 0);
  const table = (side) => {
    const xs = rows.filter((x) => x.v.side === side).sort((p, q) => (side === "short" ? score(p) - score(q) : score(q) - score(p)));
    if (!xs.length) return '<p class="muted">None on these rules.</p>';
    return `<table class="t an-scan"><tbody>${xs
      .map((x) => `<tr data-sym="${esc(x.r.symbol)}" title="Open ${esc(name(x.r.symbol))} on the chart"><td class="l"><b>${esc(name(x.r.symbol))}</b><div class="muted">${esc(x.v.why)}</div></td><td>${fmtPrice(x.r.price)}</td><td><button class="btn small" data-full="${esc(x.r.symbol)}" title="Full analysis">›</button></td></tr>`)
      .join("")}</tbody></table>`;
  };
  const rest = rows.filter((x) => !x.v.side);
  out.innerHTML = `<div class="an-scanres"><h4>Worth adding <span class="muted">(${rows.filter((x) => x.v.side === "add").length})</span></h4>${table("add")}
    <h4>Short candidates <span class="muted">(${rows.filter((x) => x.v.side === "short").length})</span></h4><p class="muted">Shorting cash-market stocks is intraday only; use futures to hold a short.</p>${table("short")}
    <p class="muted">${rest.length} with no clear signal${rest.length ? `: ${rest.map((x) => esc(name(x.r.symbol))).join(", ")}` : ""}.${failed ? ` ${failed} couldn't be read.` : ""}${all.length > SCAN_MAX ? ` Only the first ${SCAN_MAX} of ${all.length} were scanned.` : ""} ${esc(MODES[mode])}; click a stock to open its chart.</p></div>`;
  out.querySelectorAll("tr[data-sym]").forEach((tr) => (tr.onclick = (e) => !e.target.closest("[data-full]") && app.setSymbol(tr.dataset.sym)));
  out.querySelectorAll("[data-full]").forEach((x) => (x.onclick = () => analyseOne(x.dataset.full)));
}

// ---------- levels on the chart ----------
// Analyse's drawings are one group per timeframe ("an:15m", or "an:all" on every timeframe): they
// select and delete together, show only on charts of that timeframe, and a new mark replaces them.
const isMark = (d) => String(d.group || "").startsWith("an:") || String(d.id).startsWith("an-");

function mark(app, r, on) {
  if (!r?.tech) return;
  const tf = on === "all" ? null : on;
  const intra = tf && isIntraday(tf);
  const p = intra ? r.tech.intraday : r.tech.swing;
  const group = `an:${tf || "all"}`;
  // Replace earlier marks on the same charts; marks made for other timeframes stay.
  const keep = app.getDrawings(r.symbol).filter((d) => !isMark(d) || (tf && d.group && d.group !== group && d.group !== "an:all"));
  const at = intra ? r.intraStart : r.startTime;
  const uid = () => `an-${Math.random().toString(36).slice(2, 9)}`;
  const ray = (price, color, text) => [
    { id: uid(), type: "hray", points: [{ time: at, price }], color, tf, group },
    { id: uid(), type: "text", points: [{ time: at, price }], text, color, tf, group },
  ];
  const items = [];
  // A zone edge that is also the entry or a target gets just the plan's line, not two labels.
  const planned = new Set(p.ok ? [p.entry, p.t1, p.t2] : []);
  for (const z of p.supports || []) if (!planned.has(z[1])) items.push(...ray(z[1], "#2196f3", `Support ${fmt(z[0])}-${fmt(z[1])}`));
  for (const z of p.resistances || []) if (!planned.has(z[0])) items.push(...ray(z[0], "#ff9800", `Resistance ${fmt(z[0])}-${fmt(z[1])}`));
  if (p.ok) {
    const kind = intra ? "Intraday" : "Swing";
    items.push(...ray(p.entry, "#2962ff", `${kind} entry ${fmt(p.entry)}`), ...ray(p.stop, "#f23645", `Stop ${fmt(p.stop)}`), ...ray(p.t1, "#089981", `Target 1 ${fmt(p.t1)}`));
    if (p.t2 !== p.t1) items.push(...ray(p.t2, "#089981", `Target 2 ${fmt(p.t2)}`));
  }
  if (!items.length) return app.toast(`${name(r.symbol)}: no levels to mark (${p.why || "no zones found"}).`);
  app.saveDrawings(r.symbol, [...keep, ...items]);
  app.setSymbol(r.symbol);
  app.toast(`${name(r.symbol)}: ${items.length / 2} ${intra ? "intraday" : "swing"} levels marked on ${tf ? `the ${tf} chart` : "every timeframe"}. Click one to select them all; Delete removes them together.`);
}

function clearMarks(app, symbol) {
  const all = app.getDrawings(symbol);
  const keep = all.filter((d) => !isMark(d));
  if (keep.length === all.length) return app.toast(`No Analyse marks on ${name(symbol)}.`);
  app.saveDrawings(symbol, keep);
  app.toast(`${name(symbol)}: Analyse marks cleared. Your own drawings are untouched.`);
}
