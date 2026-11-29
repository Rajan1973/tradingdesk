// What a typed or imported watchlist entry means, before any lookup:
//   "###STOCKS"                 a section heading (TradingView's export writes them this way)
//   "NSE:RELIANCE", "BSE:500325" an NSE / BSE stock (TradingView style); NSE:NIFTY etc. are indices
//   "RELIANCE.NS", "YAHOO:TCS.NS" already an app symbol
//   "BINANCE:BTCUSDT", "NASDAQ:AAPL" another market, left to the app's resolver
//   anything else ("EICHERMOT", "Eicher Motors", "tvs") a name to search for
// Pure: no DOM or network, so it runs in tests.

const INDICES = {
  NIFTY: "YAHOO:^NSEI",
  NIFTY50: "YAHOO:^NSEI",
  BANKNIFTY: "YAHOO:^NSEBANK",
  CNXIT: "YAHOO:^CNXIT",
  NIFTYIT: "YAHOO:^CNXIT",
  SENSEX: "YAHOO:^BSESN",
  INDIAVIX: "YAHOO:^INDIAVIX",
};

export function parseEntry(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (/^#{2,}/.test(s)) {
    const name = s.replace(/^#+/, "").trim().toUpperCase();
    return name ? { section: name } : null;
  }
  const ex = /^(NSE|BSE):(.+)$/i.exec(s);
  if (ex) {
    const code = ex[2].trim().toUpperCase();
    if (INDICES[code]) return { symbol: INDICES[code] };
    // Continuous futures (NIFTY1!) and the like have no stock to chart.
    if (!/^[A-Z0-9&\-_]+$/.test(code)) return { skip: s };
    return { symbol: `YAHOO:${code}.${ex[1].toUpperCase() === "NSE" ? "NS" : "BO"}` };
  }
  if (/^(YAHOO:)?[A-Z0-9&\-^_]+\.(NS|BO)$/i.test(s)) return { symbol: `YAHOO:${s.toUpperCase().replace(/^YAHOO:/, "")}` };
  if (/^[A-Z_]+:\S+$/i.test(s)) return { resolve: s };
  return { query: s };
}

// A whole file: entries split by commas, new lines or tabs (TradingView exports one comma-separated line).
export function parseWatchlistText(text) {
  return String(text || "")
    .replace(/^﻿/, "")
    .split(/[,\r\n\t]+/)
    .map(parseEntry)
    .filter(Boolean);
}

// Picks the stock a search means, or says it can't tell. `results` are the app's India search results.
// An exact NSE / BSE code wins; otherwise one company (its NSE listing preferred) is a match.
export function pickStock(query, results) {
  const code = String(query).toUpperCase().replace(/\s+/g, "");
  const base = (r) => r.symbol.replace(/^YAHOO:/, "").replace(/\.(NS|BO)$/i, "");
  const exact = results.filter((r) => base(r) === code);
  if (exact.length) return { symbol: (exact.find((r) => /\.NS$/i.test(r.symbol)) || exact[0]).symbol };
  const companies = [...new Map(results.map((r) => [base(r), r])).keys()];
  if (companies.length === 1) {
    const same = results.filter((r) => base(r) === companies[0]);
    return { symbol: (same.find((r) => /\.NS$/i.test(r.symbol)) || same[0]).symbol };
  }
  return companies.length ? { choices: results } : { none: true };
}
