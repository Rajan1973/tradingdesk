// Rule-based analysis: trend scoring, plans from zones, fundamentals from Financials data, comparison.
import { test } from "node:test";
import assert from "node:assert/strict";
import { trendOf, technical, fundamentals, compare } from "../public/lib/analyse.js";

const DAY = 86400;
// A smooth series with a little noise so pivots and zones form.
const barsOf = (fn, n = 400, step = DAY) =>
  Array.from({ length: n }, (_, i) => {
    const c = fn(i);
    return { time: 1.7e9 + i * step, open: c - 0.5, high: c + 2, low: c - 2, close: c, volume: 1000 + (i % 5) * 100 };
  });

test("trend: rising prices score an uptrend, falling a downtrend, too little data none", () => {
  const up = trendOf(barsOf((i) => 100 + i * 0.5 + Math.sin(i / 3) * 3));
  assert.equal(up.label, "Uptrend");
  assert.ok(up.score >= 3);
  assert.equal(trendOf(barsOf((i) => 400 - i * 0.5 + Math.sin(i / 3) * 3)).label, "Downtrend");
  assert.equal(trendOf(barsOf((i) => 100, 30)), null);
});

test("technical report: scores 0-10, plans with entry below price, stop below entry, targets above", () => {
  const wave = (i) => 100 + i * 0.3 + Math.sin(i / 6) * 12;
  const r = technical({ "1W": barsOf(wave, 300, 7 * DAY), "1D": barsOf(wave), "1h": barsOf(wave, 300, 3600), "15m": barsOf(wave, 300, 900) });
  assert.ok(r.score >= 0 && r.score <= 10);
  for (const p of [r.swing, r.intraday]) {
    if (!p.ok) {
      assert.ok(p.why.length > 0, "a refused plan says why");
      continue;
    }
    assert.ok(p.stop < p.entry && p.entry <= r.price + 1e-9 + 50 && p.t1 > p.entry, JSON.stringify(p));
    assert.ok(p.rr >= 1.5);
  }
  assert.ok(r.volume && Number.isFinite(r.volume.pocketPivots20));
});

const fin = (rows, stats = []) => ({ stats, income: { periods: ["FY26", "FY25", "FY24", "FY23"], rows }, balance: { periods: ["FY26"], rows: [{ label: "Shareholders' equity", values: ["1,000"] }, { label: "Total debt", values: ["100"] }] }, cashflow: { periods: ["FY26", "FY25", "FY24"], rows: [{ label: "Free cash flow", values: ["50", "40", "30"] }] } });

test("fundamentals: growth, returns, margins, balance sheet; '(183)' is a loss; missing quarters are left out", () => {
  const a = fundamentals(
    fin(
      [
        { label: "Total revenue", values: ["2,000", "1,600", "1,300", "1,000"] },
        { label: "EBITDA", values: ["400", "300", "(183)", "100"] },
        { label: "Net income", values: ["250", "200", "150", "100"] },
      ],
      [{ label: "P/E (last full year)", value: "39.9" }, { label: "Market cap", value: "₹2,19,713 Cr" }],
    ),
    null,
  );
  assert.equal(a.metrics.revenueCagr, 25.99); // 2,000 vs 1,000 over 3 years
  assert.equal(a.metrics.roe, 25);
  assert.equal(a.metrics.opMargin, 20);
  assert.equal(a.metrics.marketCapCr, 219713);
  assert.equal(a.valuation, "Premium");
  assert.equal(a.checks[1].score, null, "no quarterly data");
  assert.equal(a.score, 10, "every scored check at its best: 8 of 8, out of 10");
});

test("compare: wins per metric (lower P/E wins), leader by total score", () => {
  const s = (tech, fund, pe) => ({ tech: { score: tech, trends: {}, swing: {} }, fund: { score: fund, metrics: { pe } } });
  const c = compare(s(8, 8, 40), s(8, 6, 70));
  assert.equal(c.rows.find((r) => r.label === "P/E").win, "a");
  assert.equal(c.rows.find((r) => r.label.startsWith("Technical")).win, "—");
  assert.equal(c.leader, "a");
  assert.equal(compare(s(5, 5, 20), s(5, 5, 20)).leader, null);
});
