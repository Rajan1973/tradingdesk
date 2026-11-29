// Watchlist entries typed or imported: sections, TradingView NSE:/BSE: codes, app symbols, names to search.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseEntry, parseWatchlistText, pickStock } from "../public/lib/watchlist-import.js";

test("entries: sections, NSE/BSE codes, indices, app symbols, other markets, names", () => {
  assert.deepEqual(parseEntry("###Stocks"), { section: "STOCKS" });
  assert.deepEqual(parseEntry("NSE:hscl"), { symbol: "YAHOO:HSCL.NS" });
  assert.deepEqual(parseEntry("NSE:M&M"), { symbol: "YAHOO:M&M.NS" });
  assert.deepEqual(parseEntry("BSE:500325"), { symbol: "YAHOO:500325.BO" });
  assert.deepEqual(parseEntry("NSE:NIFTY"), { symbol: "YAHOO:^NSEI" });
  assert.deepEqual(parseEntry("NSE:NIFTY1!"), { skip: "NSE:NIFTY1!" });
  assert.deepEqual(parseEntry("tcs.ns"), { symbol: "YAHOO:TCS.NS" });
  assert.deepEqual(parseEntry("BINANCE:BTCUSDT"), { resolve: "BINANCE:BTCUSDT" });
  assert.deepEqual(parseEntry("Eicher Motors"), { query: "Eicher Motors" });
  assert.equal(parseEntry("  "), null);
});

test("a TradingView export (one comma-separated line) and a one-per-line file read the same", () => {
  const tv = "###INDEX,NSE:NIFTY,###STOCKS,NSE:HSCL,NSE:UPL\n";
  const lines = "###INDEX\r\nNSE:NIFTY\r\n###STOCKS\r\nNSE:HSCL\r\nNSE:UPL\r\n";
  const want = [{ section: "INDEX" }, { symbol: "YAHOO:^NSEI" }, { section: "STOCKS" }, { symbol: "YAHOO:HSCL.NS" }, { symbol: "YAHOO:UPL.NS" }];
  assert.deepEqual(parseWatchlistText(tv), want);
  assert.deepEqual(parseWatchlistText("﻿" + lines), want);
});

test("picking the stock a search means, or asking", () => {
  const eicher = [{ symbol: "YAHOO:EICHERMOT.NS" }, { symbol: "YAHOO:EICHERMOT.BO" }];
  assert.deepEqual(pickStock("eichermot", eicher), { symbol: "YAHOO:EICHERMOT.NS" }, "exact code, NSE first");
  assert.deepEqual(pickStock("Eicher Motors", eicher), { symbol: "YAHOO:EICHERMOT.NS" }, "one company");
  const rel = [{ symbol: "YAHOO:RELIANCE.NS" }, { symbol: "YAHOO:RCOM.NS" }, { symbol: "YAHOO:RELCHEMQ.NS" }];
  assert.deepEqual(pickStock("RELIANCE", rel), { symbol: "YAHOO:RELIANCE.NS" });
  assert.ok(pickStock("relia", rel).choices, "several companies: ask");
  assert.deepEqual(pickStock("zzzz", []), { none: true });
});
