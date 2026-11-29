// Rule-based stock analysis, no AI model: the same inputs always give the same answer, and every
// score says which rule produced it.
//   Technical:   trend on weekly / daily / 1-hour / 15-minute bars (EMA 20/50/200, slope, RSI)
//   Levels:      Key Levels zones (keylevels.js) on daily bars (swing) and 15-minute bars (intraday)
//   Volume:      Simple Volume signals on daily bars (pocket pivots, RVol, up/down ratio, HV events)
//   Plans:       swing and intraday entry / stop / targets from those zones and ATR, with reward/risk
//   Fundamentals: growth, margins, returns, debt, cash flow and valuation from the Financials data
//   Compare:     two stocks side by side, metric by metric
// Pure: no DOM or network, so it runs in tests.

import { ema, atr, rsiOf, defaults } from "./indicators.js";
import { keyLevels } from "./keylevels.js";
import { simpleVolume } from "./simplevolume.js";

const last = (a) => a[a.length - 1];
const r2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : NaN);

// ---------- trend on one timeframe ----------
// Five checks, each +1 bullish / -1 bearish: price vs EMA20, EMA20 vs EMA50, EMA50 vs EMA200, EMA50
// rising over 10 bars, RSI above 50. +3 or more is an uptrend, -3 or less a downtrend.
export function trendOf(bars) {
  if (!bars || bars.length < 60) return null;
  const c = bars.map((b) => b.close);
  const e20 = ema(c, 20), e50 = ema(c, 50), e200 = ema(c, 200), rsi = rsiOf(c, 14);
  const n = c.length - 1;
  const checks = [
    ["Price above EMA 20", c[n] > e20[n]],
    ["EMA 20 above EMA 50", e20[n] > e50[n]],
    ["EMA 50 above EMA 200", Number.isFinite(e200[n]) ? e50[n] > e200[n] : null],
    ["EMA 50 rising", e50[n] > e50[n - 10]],
    ["RSI above 50", rsi[n] > 50],
  ];
  const score = checks.reduce((s, [, ok]) => s + (ok === null ? 0 : ok ? 1 : -1), 0);
  return {
    score,
    label: score >= 3 ? "Uptrend" : score <= -3 ? "Downtrend" : "Sideways",
    rsi: r2(rsi[n]),
    close: c[n],
    ema20: r2(e20[n]),
    ema50: r2(e50[n]),
    ema200: r2(e200[n]),
    checks: checks.filter(([, ok]) => ok !== null).map(([label, ok]) => ({ label, ok })),
  };
}

// The live zones nearest the price: supports below, resistances above (nearest first).
function zonesAround(bars, price) {
  const kl = keyLevels(bars, defaults("keylevels"));
  // Aligned zones can be exact copies of each other: one of each.
  const live = [...new Map(kl.zones.filter((z) => z.live).map((z) => [`${z.top}|${z.bottom}`, z])).values()];
  const below = live.filter((z) => z.top < price).sort((a, b) => b.top - a.top);
  const above = live.filter((z) => z.bottom > price).sort((a, b) => a.bottom - b.bottom);
  const inside = live.filter((z) => z.bottom <= price && z.top >= price);
  return { below, above, inside };
}

// ---------- a trade plan from zones ----------
// Long only (cash market): buy at the top of the nearest support (or now, if price sits in a zone),
// stop below that zone by `stopAtr` × ATR, first target the nearest resistance, second the next one
// or 2R. A plan needs the higher timeframe not in a downtrend and at least 1.5 reward/risk.
function plan(bars, price, bias, stopAtr, label, maxGap = Infinity) {
  const z = zonesAround(bars, price);
  const a = last(atr(bars, 14));
  const support = z.inside[0] || z.below[0];
  if (!support || !Number.isFinite(a)) return { label, ok: false, why: "No support zone close enough to plan from." };
  // Intraday: a support far below the price isn't a trade for today.
  if (!z.inside[0] && price - support.top > maxGap * a && price - support.top > price * 0.0075)
    return { label, ok: false, why: `No trade: the nearest support (${r2(support.bottom)}-${r2(support.top)}) is too far below the price for today.`, supports: z.below.slice(0, 3).map((x) => [r2(x.bottom), r2(x.top)]), resistances: z.above.slice(0, 3).map((x) => [r2(x.bottom), r2(x.top)]) };
  const entry = r2(z.inside[0] ? price : support.top);
  const stop = r2(support.bottom - stopAtr * a);
  const risk = entry - stop;
  const t1 = r2(z.above[0] ? z.above[0].bottom : entry + 2 * risk);
  const t2 = r2(z.above[1] ? z.above[1].bottom : Math.max(t1, entry + 3 * risk));
  const rr = r2((t1 - entry) / risk);
  const why = [];
  if (bias === "Downtrend") why.push("the higher timeframe is in a downtrend");
  if (!(rr >= 1.5)) why.push(`reward/risk to the first target is only ${rr}`);
  return {
    label,
    ok: !why.length,
    why: why.length ? `No trade: ${why.join(" and ")}.` : "",
    entry,
    stop,
    t1,
    t2,
    rr,
    riskPct: r2((risk / entry) * 100),
    support: [r2(support.bottom), r2(support.top)],
    resistances: z.above.slice(0, 3).map((x) => [r2(x.bottom), r2(x.top)]),
    supports: z.below.slice(0, 3).map((x) => [r2(x.bottom), r2(x.top)]),
  };
}

// Today's volume-weighted average price from intraday bars (IST day of the last bar).
function vwapToday(bars) {
  const day = (t) => Math.floor((t + 19800) / 86400);
  const d = day(last(bars).time);
  let pv = 0, v = 0;
  for (const b of bars) if (day(b.time) === d) (pv += ((b.high + b.low + b.close) / 3) * (b.volume || 0)), (v += b.volume || 0);
  return v > 0 ? r2(pv / v) : NaN;
}

// ---------- technical report ----------
// tf: { "1W": bars, "1D": bars, "1h": bars, "15m": bars } (any may be missing).
export function technical(tf) {
  const daily = tf["1D"] || [];
  const price = last(daily)?.close ?? last(tf["15m"] || [])?.close;
  const trends = Object.fromEntries(["1W", "1D", "1h", "15m"].map((k) => [k, trendOf(tf[k])]));
  const sv = daily.length > 60 ? simpleVolume(daily, defaults("simplevolume")) : null;
  const recent = sv ? sv.colors.slice(-20) : [];
  const volume = sv && {
    pocketPivots20: recent.filter((c) => c === "#2196f3").length,
    distribution20: recent.filter((c) => c === "#f23645").length,
    table: sv.table,
    events: sv.paneMarkers.filter((m) => m.kind === "hv").map((m) => ({ text: m.text, time: m.time })),
  };
  const weekly = trends["1W"]?.label, hourly = trends["1h"]?.label;
  const swing = daily.length > 60 ? plan(daily, price, weekly, 0.5, "Swing (daily zones)") : { label: "Swing", ok: false, why: "Not enough daily history." };
  const m15 = tf["15m"] || [];
  const intraday = m15.length > 60 ? { ...plan(m15, last(m15).close, hourly, 0.25, "Intraday (15-minute zones)", 3), vwap: vwapToday(m15) } : { label: "Intraday", ok: false, why: "No 15-minute data." };
  // Weekly and daily count double: they set the direction swing and intraday trades lean on.
  const weights = { "1W": 2, "1D": 2, "1h": 1, "15m": 1 };
  let sum = 0, max = 0;
  for (const [k, t] of Object.entries(trends)) if (t) (sum += t.score * weights[k]), (max += 5 * weights[k]);
  const score = max ? Math.round(((sum / max) * 50 + 50) / 10) : NaN; // 0..10
  return { price, trends, volume, swing, intraday, score };
}

// ---------- fundamentals ----------
const num = (s) => {
  const t = String(s ?? "").replace(/[₹,\s]|Cr/g, "");
  const v = parseFloat(t.replace(/^\((.*)\)$/, "-$1")); // "(183)" is a loss of 183
  return Number.isFinite(v) ? v : NaN;
};
const row = (block, label) => (block?.rows || []).find((r) => r.label === label)?.values.map(num) || [];
const stat = (fin, label) => num(fin?.stats?.find((s) => s.label === label)?.value);
const cagr = (now, then, years) => (now > 0 && then > 0 ? (Math.pow(now / then, 1 / years) - 1) * 100 : NaN);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthNo = (p) => {
  const [m, y] = String(p).split(" ");
  return MONTHS.indexOf(m) >= 0 && +y ? +y * 12 + MONTHS.indexOf(m) : NaN;
};

// EPS and P/E on three bases: trailing twelve months (the last four quarters, when they run back to
// back), the last full year, and the latest quarter's EPS × 4. Price comes from the Financials data.
export function earningsNow(annual, quarterly, price = stat(annual, "Price")) {
  const epsRow = (block) => (block?.rows || []).find((r) => /EPS/.test(r.label))?.values.map(num) || [];
  const qEps = epsRow(quarterly?.income), qp = quarterly?.income?.periods || [];
  const fyEps = epsRow(annual?.income)[0];
  const backToBack = qp.length >= 4 && [1, 2, 3].every((i) => monthNo(qp[i - 1]) - monthNo(qp[i]) === 3);
  const ttm = backToBack && qEps.slice(0, 4).every(Number.isFinite) ? qEps.slice(0, 4).reduce((a, b) => a + b, 0) : NaN;
  const yearAgo = qp.findIndex((p) => monthNo(qp[0]) - monthNo(p) === 12);
  const pe = (eps) => (price > 0 && eps > 0 ? r2(price / eps) : NaN);
  return {
    price,
    ttm: { eps: r2(ttm), pe: pe(ttm), periods: backToBack ? `${qp[3]} to ${qp[0]}` : "" },
    fy: { eps: r2(fyEps), pe: pe(fyEps), period: annual?.income?.periods?.[0] || "" },
    quarter: { eps: r2(qEps[0]), pe: pe(qEps[0] * 4), period: qp[0] || "", yearAgo: yearAgo > 0 ? r2(qEps[yearAgo]) : NaN, yearAgoPeriod: yearAgo > 0 ? qp[yearAgo] : "" },
  };
}

// annual / quarterly: /api/financials responses. Each check scores 0, 1 or 2; the total is out of 10.
export function fundamentals(annual, quarterly) {
  if (!annual?.income) return null;
  const rev = row(annual.income, "Total revenue"), ni = row(annual.income, "Net income"), op = row(annual.income, "EBITDA");
  const eq = row(annual.balance, "Shareholders' equity"), debt = row(annual.balance, "Total debt");
  const fcf = row(annual.cashflow, "Free cash flow");
  const years = Math.min(3, rev.filter(Number.isFinite).length - 1);
  const qRev = row(quarterly?.income, "Total revenue"), qNi = row(quarterly?.income, "Net income");
  const qp = quarterly?.income?.periods || [];
  // Latest quarter against the same quarter a year earlier, when both are listed.
  const yoyAt = qp.findIndex((p, i) => i > 0 && p.split(" ")[0] === qp[0].split(" ")[0]);
  const now = earningsNow(annual, quarterly);
  const m = {
    years,
    fy: annual.income.periods?.[0] || "",
    quarter: qp[0] || "",
    quarterYearAgo: yoyAt > 0 ? qp[yoyAt] : "",
    peTtm: now.ttm.pe,
    epsTtm: now.ttm.eps,
    revenueCagr: r2(cagr(rev[0], rev[years], years)),
    profitCagr: r2(cagr(ni[0], ni[years], years)),
    // EBITDA margin: Yahoo's "operating income" is distorted for groups with a lending arm.
    opMargin: r2((op[0] / rev[0]) * 100),
    opMarginPrev: r2((op[1] / rev[1]) * 100),
    roe: r2((ni[0] / eq[0]) * 100),
    debtEquity: r2((debt[0] || 0) / eq[0]),
    fcfPositive: fcf.slice(0, 3).filter(Number.isFinite).every((v) => v > 0) && Number.isFinite(fcf[0]),
    qRevYoy: yoyAt > 0 ? r2((qRev[0] / qRev[yoyAt] - 1) * 100) : NaN,
    qProfitYoy: yoyAt > 0 ? r2((qNi[0] / qNi[yoyAt] - 1) * 100) : NaN,
    pe: stat(annual, "P/E (last full year)"),
    pb: stat(annual, "Price / book"),
    marketCapCr: stat(annual, "Market cap"),
    high52: stat(annual, "52-week high"),
    low52: stat(annual, "52-week low"),
  };
  const growth = Math.max(m.revenueCagr, m.profitCagr);
  const checks = [
    { label: `Growth: ${years}-year yearly CAGR to ${m.fy} (revenue / profit)`, score: growth >= 15 ? 2 : growth >= 8 ? 1 : 0, value: `${m.revenueCagr}% / ${m.profitCagr}%` },
    { label: m.quarterYearAgo ? `Quarter: ${m.quarter} vs ${m.quarterYearAgo} (revenue / profit)` : `Quarter: ${m.quarter || "latest"} vs a year ago (revenue / profit)`, score: !Number.isFinite(m.qProfitYoy) ? null : m.qProfitYoy >= 15 && m.qRevYoy > 0 ? 2 : m.qProfitYoy > 0 ? 1 : 0, value: Number.isFinite(m.qRevYoy) ? `${m.qRevYoy}% / ${m.qProfitYoy}%` : "not available" },
    { label: `Return on equity (${m.fy})`, score: m.roe >= 18 ? 2 : m.roe >= 12 ? 1 : 0, value: `${m.roe}%` },
    { label: "EBITDA margin (and its direction)", score: (m.opMargin >= 15 ? 1 : 0) + (m.opMargin >= m.opMarginPrev ? 1 : 0), value: `${m.opMargin}% (was ${m.opMarginPrev}%)` },
    { label: "Balance sheet (debt / equity, free cash flow)", score: (m.debtEquity <= 0.5 ? 1 : 0) + (m.fcfPositive ? 1 : 0), value: `D/E ${m.debtEquity}, FCF ${m.fcfPositive ? "positive" : "mixed or negative"}` },
  ];
  // Out of 10, from the checks that had data.
  const scored = checks.filter((c) => c.score !== null);
  const score = scored.length ? Math.round((scored.reduce((s, c) => s + c.score, 0) / (2 * scored.length)) * 10) : NaN;
  return { metrics: m, checks, score, now, valuation: Number.isFinite(m.pe) ? (m.pe > 60 ? "Expensive" : m.pe > 30 ? "Premium" : m.pe > 15 ? "Fair" : "Cheap") : "—" };
}

// ---------- compare two ----------
// Each row: which stock wins (higher is better unless `lower`), or "—" when either is missing.
export function compare(a, b) {
  const fa = a.fund?.metrics, fb = b.fund?.metrics;
  const yrs = fa?.years || fb?.years || 3;
  const rows = [
    ["Tech score", "Technical score, 0 to 10", a.tech?.score, b.tech?.score],
    ["Fund score", "Fundamental score, 0 to 10", a.fund?.score, b.fund?.score],
    ["Weekly trend", "Weekly trend score, -5 to +5", a.tech?.trends["1W"]?.score, b.tech?.trends["1W"]?.score],
    ["Daily trend", "Daily trend score, -5 to +5", a.tech?.trends["1D"]?.score, b.tech?.trends["1D"]?.score],
    [`Sales ${yrs}Y CAGR`, `Revenue growth a year, over ${yrs} years of yearly results (%)`, fa?.revenueCagr, fb?.revenueCagr],
    [`Profit ${yrs}Y CAGR`, `Net profit growth a year, over ${yrs} years of yearly results (%)`, fa?.profitCagr, fb?.profitCagr],
    ["Qtr sales YoY", "Latest quarter's revenue against the same quarter a year earlier (%)", fa?.qRevYoy, fb?.qRevYoy],
    ["Qtr profit YoY", "Latest quarter's net profit against the same quarter a year earlier (%)", fa?.qProfitYoy, fb?.qProfitYoy],
    ["ROE %", "Return on equity, last full year (%)", fa?.roe, fb?.roe],
    ["EBITDA mgn %", "EBITDA margin, last full year (%)", fa?.opMargin, fb?.opMargin],
    ["P/E TTM", "Price / earnings on the last four quarters (lower is cheaper)", fa?.peTtm, fb?.peTtm, true],
    ["P/E FY", "Price / earnings on the last full year (lower is cheaper)", fa?.pe, fb?.pe, true],
    ["P/B", "Price / book value (lower is cheaper)", fa?.pb, fb?.pb, true],
    ["Swing R:R", "Swing plan's reward / risk to the first target", a.tech?.swing.rr, b.tech?.swing.rr],
  ]
    .filter(([, , x, y]) => Number.isFinite(x) || Number.isFinite(y))
    .map(([label, full, x, y, lower]) => {
      const ok = Number.isFinite(x) && Number.isFinite(y);
      return { label, full, a: x, b: y, win: !ok || x === y ? "—" : (lower ? x < y : x > y) ? "a" : "b" };
    });
  const wins = { a: rows.filter((r) => r.win === "a").length, b: rows.filter((r) => r.win === "b").length };
  const total = (s) => (s.tech?.score || 0) + (s.fund?.score || 0);
  return { rows, wins, leader: total(a) === total(b) ? null : total(a) > total(b) ? "a" : "b", totals: { a: total(a), b: total(b) } };
}

// ---------- scanning a list ----------
// One stock's verdict from its report, using only the parts that were analysed ("both",
// "technical" or "fundamental"). Add: strong trend with the weekly not falling (and decent
// results). Short: weak trend with daily and weekly not rising (shorting cash stocks is intraday only).
export function verdict(r, mode = "both") {
  const t = r.tech, f = r.fund;
  const tech = mode !== "fundamental" && t, fund = mode !== "technical" && f;
  const w = t?.trends?.["1W"]?.label, d = t?.trends?.["1D"]?.label;
  const fundOk = !fund || !Number.isFinite(f.score) || f.score >= 5;
  if (tech) {
    if (t.score >= 7 && w !== "Downtrend" && d === "Uptrend" && fundOk)
      return { side: "add", why: `Uptrend (technical ${t.score}/10${fund ? `, fundamental ${f.score}/10` : ""})${t.swing.ok ? `, swing entry ${t.swing.entry}` : ""}` };
    if (t.score <= 3 && d === "Downtrend" && w !== "Uptrend")
      return { side: "short", why: `Downtrend (technical ${t.score}/10${fund ? `, fundamental ${f.score}/10` : ""})` };
    return { side: null, why: `Mixed (technical ${t.score}/10)` };
  }
  if (fund && Number.isFinite(f.score)) {
    if (f.score >= 7) return { side: "add", why: `Strong results (fundamental ${f.score}/10, ${f.valuation})` };
    if (f.score <= 3) return { side: "short", why: `Weak results (fundamental ${f.score}/10, ${f.valuation})` };
    return { side: null, why: `Average results (fundamental ${f.score}/10)` };
  }
  return { side: null, why: "Not enough data" };
}
