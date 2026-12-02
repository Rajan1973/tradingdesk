// Ask AI: questions about Indian stocks and indices, answered by an AI model reached through a local
// OpenAI-compatible router (FreeLLMAPI by default, which picks a free model on "auto").
//   Key:        kept in data/ai.json on this computer; never sent to the browser.
//   Guardrails: 1) a market-topic check before any call (off-topic questions cost nothing),
//               2) fixed rules sent with every call (anything else gets OUT_OF_SCOPE),
//               3) answers checked: theme searches keep only real NSE / BSE listings.
//   Daily cap:  calls per day (IST), counted in data/ai-usage.json.
//   Saved:      answers kept in data/ai-answers.json until you delete them.

import * as store from "./store.js";
import { resolveName, nseNames, norm } from "./catalysts.js";
import { announcements } from "./nse-events.js";
import { pdfText } from "./pdf-text.js";
import { getQuotes, indiaScreener } from "./providers.js";
import { news, googleNews } from "./market-info.js";
import fs from "node:fs";
import path from "node:path";
import { call as tijori, DEFAULT_DIR as TIJORI_DIR } from "./tijori.js";

const DEFAULTS = { url: "http://localhost:31415/v1", key: "", model: "auto", dailyCap: 100, tijoriDir: TIJORI_DIR };
const MAX_SAVED = 200; // shortcut: oldest answers drop off past 200; raise if you keep more
const REFUSAL = "Only questions about Indian stocks and market indices are answered here.";

export const settings = () => ({ ...DEFAULTS, ...store.read("ai", {}) });
const today = () => new Date(Date.now() + 19800e3).toISOString().slice(0, 10);
function usedToday() {
  const u = store.read("ai-usage", {});
  return u.date === today() ? u.count || 0 : 0;
}

export function publicSettings() {
  const s = settings();
  return { url: s.url, model: s.model, dailyCap: s.dailyCap, hasKey: !!s.key, usedToday: usedToday(), tijoriDir: s.tijoriDir };
}

export function saveSettings(p = {}) {
  const s = settings();
  if (typeof p.url === "string" && p.url.trim()) {
    const u = p.url.trim().replace(/\/+$/, "");
    if (!/^https?:\/\/[^\s/]+/i.test(u)) throw Object.assign(new Error("The address should look like http://localhost:31415/v1"), { status: 400 });
    s.url = u;
  }
  if (typeof p.key === "string" && p.key.trim()) s.key = p.key.trim();
  if (p.clearKey) s.key = "";
  if (typeof p.model === "string") s.model = p.model.trim() || "auto";
  if (typeof p.tijoriDir === "string" && p.tijoriDir.trim()) {
    const d = p.tijoriDir.trim();
    if (!fs.existsSync(path.join(d, "src", "index.js"))) throw Object.assign(new Error("That folder doesn't hold the Tijori connector (src\\index.js not found)."), { status: 400 });
    s.tijoriDir = d;
  }
  if (p.dailyCap != null && Number(p.dailyCap) >= 1) s.dailyCap = Math.min(5000, Math.round(Number(p.dailyCap)));
  store.write("ai", s);
  return publicSettings();
}

// ---------- the router ----------
async function router(path, init = {}) {
  const s = settings();
  if (!s.key) throw Object.assign(new Error("Add your FreeLLMAPI key in Ask AI settings first."), { status: 400 });
  let res;
  try {
    res = await fetch(`${s.url}${path}`, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.key}` }, signal: AbortSignal.timeout(init.method === "POST" ? 90e3 : 15e3) });
  } catch (e) {
    if (e.name === "TimeoutError") throw Object.assign(new Error(`The AI didn't answer within 90 seconds (model "${s.model}"). Try again, or pick another model in Ask AI settings.`), { status: 504 });
    throw Object.assign(new Error(`Couldn't reach the AI at ${s.url}. Is FreeLLMAPI running? (${e.message})`), { status: 502 });
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`The AI router said: ${body.error?.message || `HTTP ${res.status}`}`), { status: 502 });
  return { body, via: res.headers.get("x-routed-via") || body.model || "" };
}

export async function models() {
  const { body } = await router("/models");
  return (body.data || []).map((m) => m.id).filter(Boolean).sort();
}

async function chat(system, user) {
  const s = settings();
  const n = usedToday();
  if (n >= s.dailyCap) throw Object.assign(new Error(`Today's limit of ${s.dailyCap} AI calls is used up. Raise it in Ask AI settings, or wait until tomorrow.`), { status: 429 });
  const { body, via } = await router("/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: s.model || "auto", temperature: 0.2, messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
  });
  // Counted once answered: a missing key or a router that isn't running costs nothing.
  store.write("ai-usage", { date: today(), count: usedToday() + 1 });
  return { text: String(body.choices?.[0]?.message?.content || "").trim(), model: via };
}

// ---------- guardrails ----------
const MARKET = /\b(stocks?|shares?|equit(y|ies)|index|indices|nifty\w*|sensex|bankex|midcap|smallcap|largecap|sectors?|industry|industries|compan(y|ies)|listed|listing|nse|bse|ipo|results?|quarter\w*|q[1-4]|h[12]|fy\d{2}|concall|con-call|earnings?|revenue|sales|profit|margins?|ebitda|order ?(book|wins?|inflow)|orders?|capex|guidance|dividend|bonus|split|buy ?back|promoters?|valuations?|p\/?e|futures?|options?|f&o|derivatives?|makers?|manufactur\w*|suppl(y|ier|iers|ies)|produc\w*|exporters?|plays?|themes?|psu|psus|conglomerate|business(es)?|segment|market ?cap)\b/i;
const OFF_LIMITS = /\b(bitcoin|btc|crypto\w*|ethereum|eth|forex|usd\s*\/?\s*inr|mutual funds?|sip|nav)\b/i;

// Layer 1: is this a market question at all? A listed NSE code or a market word passes.
export async function onTopic(q) {
  const text = String(q || "");
  if (text.trim().length < 4) return false;
  const { syms } = await nseNames();
  const hasCode = (text.match(/\b[A-Z][A-Z0-9&]{2,}\b/g) || []).some((w) => syms.has(w));
  if (OFF_LIMITS.test(text) && !hasCode && !/\b(stocks?|shares?|compan(y|ies)|listed)\b/i.test(text)) return false;
  return hasCode || MARKET.test(text);
}

// Layer 2: the rules sent with every question.
const RULES = `You answer questions only about the Indian stock market: companies listed on NSE or BSE, and Indian market indices (Nifty, Sensex, sector indices) including their futures and options. Allowed: what listed companies do, which listed companies are in a business, product or theme, sectors, results, management commentary, order books, capacity and corporate actions.
If the question is about anything else (crypto, forex, commodities, mutual funds, personal or general topics, coding, writing), reply with exactly OUT_OF_SCOPE and nothing else.
Never invent companies or numbers. Say when you are unsure or when your information may be out of date.`;

// Pull the first JSON object out of a reply (models sometimes wrap it in ``` fences or prose).
export function jsonFrom(text) {
  const t = String(text || "");
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    return JSON.parse(t.slice(a, b + 1));
  } catch {
    return null;
  }
}

// Theme search: the AI proposes listed companies and words to look for; each company is checked
// against NSE's list (or Yahoo) and its recent NSE filings are searched for those words as proof.
async function themeSearch(question) {
  const { text, model } = await chat(
    RULES,
    `${question}

List the Indian listed companies (NSE or BSE) that fit this. Reply with JSON only, in this shape:
{"stocks":[{"name":"company name","nse":"NSE code or empty","why":"one short line on how it fits"}],"keywords":["2 to 5 short words or phrases to look for in the companies' stock-exchange filings"],"note":"one short caveat"}
At most 25 companies, the clearest fits first. If this is not about the Indian stock market, reply OUT_OF_SCOPE.`,
  );
  if (/^OUT_OF_SCOPE/i.test(text)) return { refused: true, model };
  const j = jsonFrom(text);
  if (!j || !Array.isArray(j.stocks)) throw Object.assign(new Error("The AI's answer wasn't in the expected format; try asking again."), { status: 502 });
  const keywords = (Array.isArray(j.keywords) ? j.keywords : []).map((k) => String(k).trim()).filter((k) => k.length >= 3).slice(0, 6);
  const { syms } = await nseNames();
  const since = new Date(Date.now() - 3 * 366 * 86400e3).toISOString().slice(0, 10);
  const found = [], dropped = [];
  const queue = j.stocks.slice(0, 25).filter((x) => x && (x.name || x.nse));
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let x; (x = queue.shift()); ) {
        const code = String(x.nse || "").toUpperCase().replace(/\.(NS|BO)$/, "").replace(/^NSE:/, "").trim();
        const symbol = syms.has(code) ? `YAHOO:${code}.NS` : await resolveName(String(x.name || code)).catch(() => null);
        if (!symbol) {
          dropped.push(String(x.name || code));
          continue;
        }
        const nse = /\.NS$/.test(symbol) ? symbol.replace(/^YAHOO:/, "").replace(/\.NS$/, "") : "";
        const filings = nse && keywords.length ? await announcements(nse).catch(() => []) : [];
        const proof = filings.filter((f) => f.date >= since && keywords.some((k) => f.full.toLowerCase().includes(k.toLowerCase()))).slice(0, 2);
        found.push({ symbol, name: String(x.name || nse), why: String(x.why || ""), proof: proof.map(({ date, title, url }) => ({ date, title, url })) });
      }
    }),
  );
  const order = new Map(j.stocks.map((x, i) => [String(x.name || x.nse), i]));
  found.sort((a, b) => (b.proof.length > 0) - (a.proof.length > 0) || (order.get(a.name) ?? 99) - (order.get(b.name) ?? 99));
  // One row per company.
  const seen = new Set();
  return { stocks: found.filter((s) => !seen.has(s.symbol) && seen.add(s.symbol)), keywords, dropped, note: String(j.note || ""), model };
}

async function freeQuestion(question) {
  const { text, model } = await chat(RULES, `${question}\n\nAnswer in under 250 words, in plain language.`);
  if (/^OUT_OF_SCOPE/i.test(text)) return { refused: true, model };
  return { text, model };
}

// ---------- concall summary ----------
// The latest earnings-call transcript the company filed on NSE, read from its PDF and summarised
// from that text only, so the answer is as recent as the filing rather than the model's training.
const MAX_CHARS = 90000; // shortcut: longer transcripts are cut at ~90k characters (about 25k words); split into parts if models start refusing
const UA = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36", Referer: "https://www.nseindia.com/" };

export async function latestTranscript(code) {
  const list = await announcements(code);
  return list.find((f) => f.url && /\.pdf$/i.test(f.url) && /transcript/i.test(f.full)) || null;
}

async function transcriptText(url) {
  if (!/^https:\/\/(nsearchives|archives)\.nseindia\.(com|in)\//.test(url)) throw Object.assign(new Error("That transcript isn't on NSE's archive."), { status: 400 });
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(60e3) });
  if (!res.ok) throw Object.assign(new Error(`NSE returned HTTP ${res.status} for the transcript.`), { status: 502 });
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 30e6) throw Object.assign(new Error("The transcript PDF is too large to read."), { status: 400 });
  return pdfText(buf);
}

async function stockCode(input) {
  const { syms } = await nseNames();
  const t = String(input).trim().toUpperCase().replace(/\.NS$|^NSE:|^YAHOO:/g, "");
  if (syms.has(t)) return t;
  const sym = await resolveName(String(input).trim()).catch(() => null);
  return sym && /\.NS$/.test(sym) ? sym.replace(/^YAHOO:/, "").replace(/\.NS$/, "") : null;
}

async function concall(input, fresh, list) {
  const code = await stockCode(input);
  if (!code) throw Object.assign(new Error(`No NSE stock matches "${input}". Try its NSE code, like LUPIN.`), { status: 400 });
  const f = await latestTranscript(code);
  if (!f) throw Object.assign(new Error(`No concall transcript found in ${code}'s NSE filings.`), { status: 404 });
  const key = `concall|${code}|${f.date}`;
  const old = list.find((a) => a.key === key);
  if (old && !fresh) return { ...old, saved: true };
  const text = await transcriptText(f.url);
  if (text.length < 3000) throw Object.assign(new Error(`The ${code} transcript of ${f.date} has no readable text (it may be scanned pages).`), { status: 422 });
  const { text: summary, model } = await chat(
    RULES,
    `Below is the earnings-call transcript ${code} filed on NSE on ${f.date}. Summarise ONLY what this transcript says; do not add anything from your own knowledge. Use these headings, with short bullet points and the numbers management gave:
Headline numbers; Guidance and outlook; Margins; Demand and segments; Order book, launches or pipeline; Capex, debt and cash; Risks and concerns; What analysts pushed on.
Write "Not discussed" under a heading the call didn't cover. Under 450 words.

TRANSCRIPT:
${text.slice(0, MAX_CHARS)}`,
  );
  if (/^OUT_OF_SCOPE/i.test(summary)) throw Object.assign(new Error("The AI declined to summarise this transcript; try Ask again."), { status: 502 });
  return { key, mode: "concall", question: `${code} concall (${f.date})`, result: { text: summary, model, source: { date: f.date, url: f.url, title: f.title, chars: text.length, cut: text.length > MAX_CHARS } } };
}

// ---------- extra sources: Google News or Tijori ----------
const STOP = new Set("a an the of in on for to and or is are was were what which who whom whose how why when does do did can could should would will give me tell about list show explain any all its it this that these those stock stocks share shares company companies listed india indian nse bse latest recent news update updates please".split(" "));
const words = (q) => String(q).replace(/[^\w&.\- ]/g, " ").split(/\s+/).filter(Boolean);
const keywordsOf = (q) => words(q).filter((w) => !STOP.has(w.toLowerCase())).slice(0, 8).join(" ");

// The listed company a question names: an NSE code, or the longest run of words matching a company name.
export async function companyIn(q) {
  const { map, syms, full } = await nseNames();
  const w = words(q);
  const code = w.find((x) => x.length >= 3 && x === x.toUpperCase() && syms.has(x));
  if (code) return { code, name: full.get(code) || code };
  for (let n = Math.min(5, w.length); n >= 1; n--)
    for (let i = 0; i + n <= w.length; i++) {
      const key = norm(w.slice(i, i + n).join(" "));
      if (key.length < 4 || STOP.has(key)) continue;
      const sym = map.get(key);
      if (sym) return { code: sym, name: full.get(sym) || sym };
    }
  return null;
}

const tijoriDir = () => settings().tijoriDir;

async function questionWithNews(question) {
  const q = keywordsOf(question) || question;
  const items = (await googleNews(q, 30).catch(() => [])).sort((a, b) => (b.time || 0) - (a.time || 0)).slice(0, 15);
  if (!items.length) throw Object.assign(new Error(`Google News had nothing from the last 30 days for "${q}". Try other words, or another source.`), { status: 404 });
  const { text, model } = await chat(RULES, `${question}

Answer from the news headlines below (last 30 days, newest first) and say which headline each point comes from. If they don't answer the question, say so plainly instead of guessing. Under 250 words.

HEADLINES:
${items.map((i) => `- ${new Date(i.time).toISOString().slice(0, 10)} ${i.title} (${i.source})`).join("\n")}`);
  if (/^OUT_OF_SCOPE/i.test(text)) return { refused: true, model };
  return { text, model, source: { kind: "news", query: q, headlines: items.slice(0, 8).map(({ title, url, source, time }) => ({ title, url, source, date: new Date(time).toISOString().slice(0, 10) })) } };
}

// Long Tijori replies trimmed to what an answer needs.
const latestOnly = (x) => JSON.stringify(x, (k, v) => (k === "history" && Array.isArray(v) ? v.slice(-3) : k === "explanation" ? undefined : v));

async function questionWithTijori(question) {
  const co = await companyIn(question);
  if (!co) throw Object.assign(new Error("Tijori answers are about one company: name it in the question (e.g. Tata Power or TATAPOWER)."), { status: 400 });
  const dir = tijoriDir();
  const hits = await tijori(dir, "search_company", { query: co.name.replace(/\s+(Ltd|Limited)\.?$/i, "") });
  const hit = (Array.isArray(hits) ? hits : [])[0];
  if (!hit) throw Object.assign(new Error(`Tijori has no company matching ${co.name}.`), { status: 404 });
  const get = (tool) => tijori(dir, tool, { slug: hit.slug }).catch((e) => ({ error: e.message }));
  const [overview, mix, ops, share] = await Promise.all([get("get_company_overview"), get("get_revenue_mix"), get("get_operational_metrics"), get("get_market_share")]);
  if (overview?.error && /login/i.test(overview.error)) throw Object.assign(new Error(overview.error), { status: 502 });
  const data = `OVERVIEW: ${latestOnly(overview)}\nREVENUE MIX: ${latestOnly(mix)}\nOPERATING METRICS: ${latestOnly(ops)}\nMARKET SHARE: ${latestOnly(share)}`.slice(0, 60000);
  const { text, model } = await chat(RULES, `${question}

Answer about ${hit.name} (${co.code}) using ONLY the Tijori Finance data below; quote the numbers and their dates. If the data doesn't cover the question, say so. Under 250 words.

TIJORI DATA:
${data}`);
  if (/^OUT_OF_SCOPE/i.test(text)) return { refused: true, model };
  return { text, model, source: { kind: "tijori", company: hit.name, code: co.code, url: `https://www.tijorifinance.com/company/${hit.slug}/` } };
}

// Theme via Tijori's screener: the AI only names products; Tijori says who makes them and how much of revenue it is.
async function themeWithTijori(question) {
  const { text, model } = await chat(RULES, `${question}

Tijori Finance's screener finds companies by product with queries like "makes Pumps" or "makes Solar Pumps". Give up to 6 product names, as Tijori would title them (Title Case, plural, e.g. "Solar Pumps", "Power Transformers", "Transformers"), that this theme is about. Reply with JSON only: {"products":["..."]}. If this is not about the Indian stock market, reply OUT_OF_SCOPE.`);
  if (/^OUT_OF_SCOPE/i.test(text)) return { refused: true, model };
  const names = (jsonFrom(text)?.products || []).map((x) => String(x).trim()).filter(Boolean).slice(0, 6);
  if (!names.length) throw Object.assign(new Error("The AI's answer wasn't in the expected format; try asking again."), { status: 502 });
  // Tijori's names must match exactly, so try each with and without a trailing "s".
  const tries = [...new Set(names.flatMap((n) => [n, /s$/i.test(n) ? n.slice(0, -1) : `${n}s`]))];
  const dir = tijoriDir(), byCode = new Map(), matched = [];
  const all = await Promise.all(tries.map((product) => tijori(dir, "screen_companies", { alternate: `makes ${product}`, limit: 60 })));
  for (const [i, r] of all.entries()) {
    const product = tries[i];
    if (r?.results?.length) matched.push(product);
    for (const x of r?.results || []) {
      const code = x["nse symbol"], pct = parseFloat(x["additional info"]) || 0;
      const key = code || x.name, old = byCode.get(key);
      // The AI lists the closest products first ("Solar Pumps" before "Pumps"), so that order ranks first.
      const rank = Math.floor(i / 2);
      if (!old || rank < old.rank || (rank === old.rank && pct > old.pct)) byCode.set(key, { code, scrip: x.scripcode, name: x.name, slug: x.slug, info: x["additional info"] || `makes ${product}`, pct, rank, segment: x.segment });
    }
  }
  const stocks = [...byCode.values()].sort((a, b) => a.rank - b.rank || b.pct - a.pct).slice(0, 40).map((x) => ({
    symbol: x.code ? `YAHOO:${x.code}.NS` : `YAHOO:${x.scrip}.BO`,
    name: x.name,
    why: `${x.info}${x.segment ? ` · ${x.segment}` : ""}`,
    proof: [{ date: "Tijori", title: x.info, url: `https://www.tijorifinance.com/company/${x.slug}/`, tijori: true }],
  }));
  return { stocks, keywords: matched, tried: tries, dropped: [], note: matched.length ? "" : `Tijori had no product named ${tries.join(", ")}. Try other words, or the AI-only source.`, model, source: { kind: "tijori" } };
}

// ---------- market today ----------
// Today's real numbers (indices, Nifty 500 breadth, sectors, top movers, headlines) handed to the AI,
// which writes the wrap from those facts only. The model alone has no idea what happened today.
const INDICES = { "^NSEI": "Nifty 50", "^BSESN": "Sensex", "^NSEBANK": "Nifty Bank", "^NSMIDCP": "Nifty Midcap", "^INDIAVIX": "India VIX", "^CNXIT": "Nifty IT", "^CNXAUTO": "Nifty Auto", "^CNXFMCG": "Nifty FMCG", "^CNXPHARMA": "Nifty Pharma", "^CNXMETAL": "Nifty Metal", "^CNXREALTY": "Nifty Realty", "^CNXENERGY": "Nifty Energy", "^CNXPSUBANK": "Nifty PSU Bank" };
const pct = (x) => `${x >= 0 ? "+" : ""}${(+x).toFixed(2)}%`;

export async function marketFacts() {
  const [q, rows, n] = await Promise.all([
    getQuotes(Object.keys(INDICES).map((k) => `YAHOO:${k}`)).catch(() => ({})),
    indiaScreener().catch(() => []),
    news("YAHOO:^NSEI").catch(() => ({ items: [] })),
  ]);
  const idx = Object.entries(INDICES).map(([k, name]) => q[`YAHOO:${k}`] && `${name}: ${(+q[`YAHOO:${k}`].price).toFixed(2)} (${pct(q[`YAHOO:${k}`].changePct)})`).filter(Boolean);
  const live = rows.filter((r) => r.live && r.price);
  if (!idx.length && !live.length) throw Object.assign(new Error("Couldn't load today's market data (Yahoo may be down). Try again in a minute."), { status: 502 });
  const up = live.filter((r) => r.changePct > 0).length, down = live.filter((r) => r.changePct < 0).length;
  const bySector = {};
  for (const r of live) (bySector[r.sector || "Other"] ||= []).push(r.changePct);
  const sectors = Object.entries(bySector).filter(([, v]) => v.length >= 5).map(([k, v]) => [k, v.reduce((a, b) => a + b, 0) / v.length, v.length]).sort((a, b) => b[1] - a[1]);
  const sorted = [...live].sort((a, b) => b.changePct - a.changePct);
  const line = (r) => `${r.ticker} ${pct(r.changePct)} at ${r.price}`;
  const highs = live.filter((r) => r.week52High && r.high >= r.week52High).map((r) => r.ticker);
  const lows = live.filter((r) => r.week52Low && r.low <= r.week52Low).map((r) => r.ticker);
  const day = (n.items || []).filter((i) => Date.now() - i.time < 36 * 3600e3).slice(0, 12);
  return {
    date: today(),
    text: `INDICES (latest price, change on the day):\n${idx.join("\n")}

NIFTY 500 BREADTH: ${up} advanced, ${down} declined, ${live.length - up - down} unchanged (of ${live.length}).
SECTORS (average change of Nifty 500 members, best to worst):\n${sectors.map(([k, v, c]) => `${k}: ${pct(v)} (${c} stocks)`).join("\n")}
TOP GAINERS: ${sorted.slice(0, 10).map(line).join("; ")}
TOP LOSERS: ${sorted.slice(-10).reverse().map(line).join("; ")}
NEW 52-WEEK HIGHS: ${highs.slice(0, 20).join(", ") || "none"}${highs.length > 20 ? ` and ${highs.length - 20} more` : ""}
NEW 52-WEEK LOWS: ${lows.slice(0, 20).join(", ") || "none"}${lows.length > 20 ? ` and ${lows.length - 20} more` : ""}
HEADLINES (last 36 hours):\n${day.map((i) => `- ${i.title} (${i.source})`).join("\n") || "none"}`,
    headlines: day.map((i) => ({ title: i.title, url: i.url, source: i.source })),
  };
}

async function marketToday(question) {
  const f = await marketFacts();
  const focus = question ? `\nThe user asked: "${question}". Focus on that, using the data.` : "";
  const { text, model } = await chat(
    RULES,
    `Today is ${f.date}. Write a short post-market analysis of the Indian equity market using ONLY the data below, fetched just now. Do not add numbers, events or reasons that are not in the data; where a headline explains a move you may say so, otherwise don't guess why. Use headings: Market summary; Breadth; Sectors; Stocks in focus; What headlines say; What to watch. Under 350 words.${focus}

DATA:
${f.text}`,
  );
  if (/^OUT_OF_SCOPE/i.test(text)) return { refused: true, model };
  return { text, model, source: { date: f.date, at: new Date().toISOString(), headlines: f.headlines.slice(0, 6) } };
}

// ---------- saved answers ----------
const keyOf = (mode, q) => `${mode}|${String(q).toLowerCase().replace(/\s+/g, " ").trim()}`;
export const answers = () => store.read("ai-answers", []);

export async function ask({ mode = "theme", question = "", fresh = false, source = "ai" } = {}) {
  question = String(question).trim().slice(0, 500);
  if (!["theme", "question", "concall", "market"].includes(mode)) mode = "theme";
  // "today", "post market"... in a free question needs today's data, which the model alone lacks.
  if (mode === "question" && /\b(today|today's|todays|post[- ]?market|market (wrap|close|today)|this session|intraday)\b/i.test(question)) mode = "market";
  const list = answers();
  if (mode === "concall") {
    if (!question) return { refused: true, message: "Enter a stock name or NSE code.", counted: false };
    const e = await concall(question, fresh, list);
    if (e.saved) return e;
    const entry = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ...e, at: new Date().toISOString() };
    store.write("ai-answers", [entry, ...list.filter((a) => a.key !== e.key)].slice(0, MAX_SAVED));
    return entry;
  }
  const marketWords = mode === "market" && (!question || /\b(market|banks?|gainers?|losers?|breadth|rall(y|ied)|fell|rose|vix)\b/i.test(question));
  if (!marketWords && !(await onTopic(question))) return { refused: true, message: REFUSAL, counted: false };
  // Market answers are for one day: the same words tomorrow ask afresh.
  // Extra sources apply to questions (Google News or Tijori) and themes (Tijori).
  if (!(mode === "question" && ["news", "tijori"].includes(source)) && !(mode === "theme" && source === "tijori")) source = "ai";
  const key = mode === "market" ? keyOf(mode, `${today()} ${question}`) : keyOf(source === "ai" ? mode : `${mode}:${source}`, question);
  const old = list.find((a) => a.key === key);
  if (old && !fresh) return { ...old, saved: true };
  const result =
    mode === "theme" ? await (source === "tijori" ? themeWithTijori(question) : themeSearch(question))
    : mode === "market" ? await marketToday(question)
    : source === "news" ? await questionWithNews(question)
    : source === "tijori" ? await questionWithTijori(question)
    : await freeQuestion(question);
  if (result.refused) return { refused: true, message: REFUSAL, counted: true };
  const entry = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), key, mode, source, question: mode === "market" ? question || `Market today (${today()})` : question, result, at: new Date().toISOString() };
  store.write("ai-answers", [entry, ...list.filter((a) => a.key !== key)].slice(0, MAX_SAVED));
  return entry;
}

export function deleteAnswers(id) {
  store.write("ai-answers", id ? answers().filter((a) => a.id !== id) : []);
  return { ok: true, left: answers().length };
}
