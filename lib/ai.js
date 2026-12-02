// Ask AI: questions about Indian stocks and indices, answered by an AI model reached through a local
// OpenAI-compatible router (FreeLLMAPI by default, which picks a free model on "auto").
//   Key:        kept in data/ai.json on this computer; never sent to the browser.
//   Guardrails: 1) a market-topic check before any call (off-topic questions cost nothing),
//               2) fixed rules sent with every call (anything else gets OUT_OF_SCOPE),
//               3) answers checked: theme searches keep only real NSE / BSE listings.
//   Daily cap:  calls per day (IST), counted in data/ai-usage.json.
//   Saved:      answers kept in data/ai-answers.json until you delete them.

import * as store from "./store.js";
import { resolveName, nseNames } from "./catalysts.js";
import { announcements } from "./nse-events.js";

const DEFAULTS = { url: "http://localhost:31415/v1", key: "", model: "auto", dailyCap: 100 };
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
  return { url: s.url, model: s.model, dailyCap: s.dailyCap, hasKey: !!s.key, usedToday: usedToday() };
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
    res = await fetch(`${s.url}${path}`, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.key}` }, signal: AbortSignal.timeout(init.method === "POST" ? 180e3 : 15e3) });
  } catch (e) {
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

// ---------- saved answers ----------
const keyOf = (mode, q) => `${mode}|${String(q).toLowerCase().replace(/\s+/g, " ").trim()}`;
export const answers = () => store.read("ai-answers", []);

export async function ask({ mode = "theme", question = "", fresh = false } = {}) {
  question = String(question).trim().slice(0, 500);
  if (!["theme", "question"].includes(mode)) mode = "theme";
  if (!(await onTopic(question))) return { refused: true, message: REFUSAL, counted: false };
  const list = answers();
  const key = keyOf(mode, question);
  const old = list.find((a) => a.key === key);
  if (old && !fresh) return { ...old, saved: true };
  const result = mode === "theme" ? await themeSearch(question) : await freeQuestion(question);
  if (result.refused) return { refused: true, message: REFUSAL, counted: true };
  const entry = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), key, mode, question, result, at: new Date().toISOString() };
  store.write("ai-answers", [entry, ...list.filter((a) => a.key !== key)].slice(0, MAX_SAVED));
  return entry;
}

export function deleteAnswers(id) {
  store.write("ai-answers", id ? answers().filter((a) => a.id !== id) : []);
  return { ok: true, left: answers().length };
}
