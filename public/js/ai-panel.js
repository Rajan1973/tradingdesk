// Ask AI (bottom panel): find listed stocks by theme, or ask a stock / index question, through the
// AI router set up in its settings (lib/ai.js). Answers are saved until you delete them.

import { api, esc } from "./api.js";

const MODES = { theme: "Find stocks by theme", concall: "Concall summary", market: "Market today", question: "Ask a question" };
const HINTS = { theme: "e.g. solar pump makers, HVDC transformer suppliers", concall: "Stock name or NSE code, e.g. Lupin or HINDUNILVR", market: "Leave empty for a full wrap, or ask e.g. why did IT fall today?", question: "e.g. What does Bharat Electronics make?" };

// The AI's light Markdown (**bold**, # headings, - and 1. lists) as safe HTML.
export function md(text) {
  const inline = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  let html = "", list = null;
  const close = () => list && ((html += `</${list}>`), (list = null));
  for (const line of String(text || "").split(/\r?\n/)) {
    const t = line.trim();
    let m;
    if (!t) close();
    else if ((m = /^#{1,6}\s+(.*)$/.exec(t))) (close(), (html += `<h4>${inline(m[1].replace(/\*\*/g, ""))}</h4>`));
    else if ((m = /^[-*•]\s+(.*)$/.exec(t))) (list !== "ul" && (close(), (html += "<ul>"), (list = "ul")), (html += `<li>${inline(m[1])}</li>`));
    else if ((m = /^\d+[.)]\s+(.*)$/.exec(t))) (list !== "ol" && (close(), (html += "<ol>"), (list = "ol")), (html += `<li>${inline(m[1])}</li>`));
    else (close(), (html += `<p>${inline(t)}</p>`));
  }
  close();
  return html;
}
const PRESETS = ["auto", "auto:fast", "auto:smart", "auto:reliable", "auto:balanced"];
const name = (s) => s.replace(/^YAHOO:/, "").replace(/\.(NS|BO)$/, "");
const when = (iso) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });

let mode = "theme", draft = "", showing = null, source = "ai";
// Where facts come from, per mode. The AI only writes from what the source gives it.
const SOURCES = { question: { ai: "AI only", news: "+ Google News", tijori: "+ Tijori" }, theme: { ai: "AI + NSE filings", tijori: "Tijori screener" } };

export async function renderAskAI(root, app) {
  root.innerHTML = '<div class="pad hint-text">Loading…</div>';
  let s, saved;
  try {
    [s, saved] = await Promise.all([api.get("/api/ai/settings"), api.get("/api/ai/answers")]);
  } catch (e) {
    return (root.innerHTML = `<div class="pad an-err">${esc(e.message)}</div>`);
  }
  root.innerHTML = `<div class="ai">
    <div class="ai-main">
      <form id="aiForm" class="ai-form">
        <select id="aiMode" aria-label="What to do">${Object.entries(MODES).map(([k, v]) => `<option value="${k}" ${k === mode ? "selected" : ""}>${v}</option>`).join("")}</select>
        ${SOURCES[mode] ? `<select id="aiSrc" aria-label="Source" title="Where the answer's facts come from">${Object.entries(SOURCES[mode]).map(([k, v]) => `<option value="${k}" ${k === source ? "selected" : ""}>${v}</option>`).join("")}</select>` : ""}
        <input id="aiQ" class="in" autocomplete="off" placeholder="${HINTS[mode]}" value="${esc(draft)}">
        <button class="btn primary" id="aiGo" type="submit">Ask</button>
      </form>
      <p class="hint-text">${s.hasKey ? `${s.usedToday} of ${s.dailyCap} AI calls used today · model ${esc(s.model)}.` : "Add your FreeLLMAPI key in <b>Settings</b> (right) to start."} Only Indian stock and index questions are answered. Not investment advice.</p>
      <div id="aiOut"></div>
    </div>
    <div class="ai-side">
      <div class="ai-sidehead"><b>Saved answers</b> <span class="muted">(${saved.length})</span>${saved.length ? '<button class="btn small" id="aiDelAll" title="Delete every saved answer">Delete all</button>' : ""}</div>
      <div class="ai-saved">${saved.length ? saved.map((a) => `<div class="ai-si${showing === a.id ? " on" : ""}"><button data-open="${a.id}" title="${esc(MODES[a.mode])}"><span>${esc(a.question)}</span><span class="muted">${when(a.at)}</span></button><button class="ai-x" data-del="${a.id}" title="Delete this answer" aria-label="Delete this answer">✕</button></div>`).join("") : '<p class="hint-text">Answers you get are kept here, so asking again costs nothing.</p>'}</div>
      <details class="ai-set" ${s.hasKey ? "" : "open"}><summary>Settings</summary>
        <label class="field">AI address<input id="aiUrl" class="in" value="${esc(s.url)}"></label>
        <label class="field">Key <span class="muted">(from FreeLLMAPI's Keys page; stays on this computer)</span><input id="aiKey" class="in" type="password" autocomplete="off" placeholder="${s.hasKey ? "Saved. Paste a new one to replace it" : "Paste your key"}"></label>
        <label class="field">Model<select id="aiModel">${[...new Set([...PRESETS, s.model])].map((m) => `<option ${m === s.model ? "selected" : ""}>${esc(m)}</option>`).join("")}</select></label>
        <label class="field">Tijori connector folder <span class="muted">(your tijori-finance MCP)</span><input id="aiTj" class="in" value="${esc(s.tijoriDir || "")}"></label>
        <label class="field">Daily limit (AI calls)<input id="aiCap" class="in" type="number" min="1" max="5000" value="${s.dailyCap}"></label>
        <div class="row-flex"><button class="btn small primary" id="aiSave">Save</button><button class="btn small" id="aiTest" title="Check the connection and list every model the router offers">Test &amp; list models</button>${s.hasKey ? '<button class="btn small" id="aiNoKey">Remove key</button>' : ""}</div>
        <p class="hint-text" id="aiSetMsg">"auto" lets FreeLLMAPI pick any free model that's available; each answer says which one replied.</p>
      </details>
    </div></div>`;
  const $ = (sel) => root.querySelector(sel);
  const out = $("#aiOut");
  const rerender = () => renderAskAI(root, app);
  $("#aiMode").onchange = (e) => ((mode = e.target.value), (draft = $("#aiQ").value), rerender());
  $("#aiQ").oninput = (e) => (draft = e.target.value);
  if (SOURCES[mode] && !SOURCES[mode][source]) source = "ai";
  if ($("#aiSrc")) $("#aiSrc").onchange = (e) => (source = e.target.value);
  $("#aiForm").onsubmit = (e) => {
    e.preventDefault();
    ask(false);
  };
  async function ask(fresh) {
    const question = $("#aiQ").value.trim();
    if (!question && mode !== "market") return;
    draft = question;
    $("#aiGo").disabled = true;
    const t0 = Date.now();
    out.innerHTML = `<p class="hint-text">${mode === "theme" && source === "tijori" ? "Asking the AI for product names, then running Tijori's screener (Tijori can take a minute the first time)…" : mode === "question" && source === "tijori" ? "Loading the company's Tijori data, then asking the AI (Tijori can take a minute the first time)…" : mode === "question" && source === "news" ? "Searching Google News, then asking the AI…" : mode === "theme" ? "Asking the AI, then checking each company's listing and NSE filings…" : mode === "concall" ? "Finding the latest transcript on NSE, reading it, then asking the AI to summarise it…" : mode === "market" ? "Loading today's indices, Nifty 500 moves and headlines, then asking the AI…" : "Asking the AI…"} <span id="aiSecs">0</span>s (gives up after 90s)</p>`;
    const tick = setInterval(() => (out.querySelector("#aiSecs") ? (out.querySelector("#aiSecs").textContent = Math.round((Date.now() - t0) / 1000)) : clearInterval(tick)), 1000);
    try {
      const r = await api.post("/api/ai/ask", { mode, question, fresh, source: SOURCES[mode] ? source : "ai" });
      if (r.refused) out.innerHTML = `<p class="an-err">${esc(r.message)}${r.counted ? "" : " (No AI call was used.)"}</p>`;
      else {
        showing = r.id;
        return rerender().then(() => show(r));
      }
    } catch (e) {
      out.innerHTML = `<p class="an-err">${esc(e.message)}</p>`;
    } finally {
      clearInterval(tick);
      if ($("#aiGo")) $("#aiGo").disabled = false;
    }
  }
  function show(a) {
    const o = root.querySelector("#aiOut");
    const r = a.result || {};
    const head = `<div class="ai-head"><b>${esc(a.question)}</b> <span class="muted">${esc(MODES[a.mode])} · ${a.saved ? "saved" : "asked"} ${when(a.at)}${r.model ? ` · answered by ${esc(r.model)}` : ""}</span> <button class="btn small" id="aiAgain" title="Ask the AI again and replace this saved answer">Ask again</button></div>`;
    const src = r.source || {};
    if (a.mode === "question" && src.kind === "news") {
      o.innerHTML = `${head}<p class="hint-text">From Google News headlines of the last 30 days (searched: ${esc(src.query)}). Headlines can be wrong or one-sided; open them to check.</p><div class="ai-text">${md(r.text)}</div><details class="ai-src" open><summary>Headlines used</summary><ul>${(src.headlines || []).map((h) => `<li>${esc(h.date)} <a href="${esc(h.url)}" target="_blank" rel="noopener">${esc(h.title)}</a> <span class="muted">${esc(h.source)}</span></li>`).join("")}</ul></details>`;
    } else if (a.mode === "question" && src.kind === "tijori") {
      o.innerHTML = `${head}<p class="hint-text">From Tijori Finance data for <b>${esc(src.company)}</b> (${esc(src.code)}): overview, revenue mix, operating metrics and market share (<a href="${esc(src.url)}" target="_blank" rel="noopener">open on Tijori</a>).</p><div class="ai-text">${md(r.text)}</div>`;
    } else if (a.mode === "question") {
      o.innerHTML = `${head}<div class="ai-text">${md(r.text)}</div><p class="hint-text">From the AI's own knowledge, which may be out of date or wrong. For recent results use <b>Concall summary</b>; for today's market use <b>Market today</b>.</p>`;
    } else if (a.mode === "market") {
      const src = r.source || {};
      const news = (src.headlines || []).map((h) => `<li><a href="${esc(h.url)}" target="_blank" rel="noopener">${esc(h.title)}</a> <span class="muted">${esc(h.source)}</span></li>`).join("");
      o.innerHTML = `${head}<p class="hint-text">Written only from market data fetched ${src.at ? new Date(src.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ""} on ${esc(src.date || "")}: index levels, Nifty 500 breadth, sector moves, top movers and headlines. Before the close the numbers are live, not final.</p><div class="ai-text">${md(r.text)}</div>${news ? `<details class="ai-src"><summary>Headlines used</summary><ul>${news}</ul></details>` : ""}`;
    } else if (a.mode === "concall") {
      const src = r.source || {};
      o.innerHTML = `${head}<p class="hint-text">Summarised only from the transcript filed on NSE on <b>${esc(src.date || "")}</b> (<a href="${esc(src.url || "")}" target="_blank" rel="noopener">open the PDF</a>, ${Math.round((src.chars || 0) / 1000)}k characters${src.cut ? ", the end was cut to fit" : ""}). Check key numbers against the PDF.</p><div class="ai-text">${md(r.text)}</div>`;
    } else {
      const rows = (r.stocks || [])
        .map(
          (x) => `<tr data-sym="${esc(x.symbol)}" title="Open ${esc(name(x.symbol))} on the chart"><td class="l"><b>${esc(name(x.symbol))}</b><div class="muted">${esc(x.name)}</div></td><td class="l">${esc(x.why)}</td><td class="l">${
            x.proof.length
              ? x.proof.map((f) => `<div><span class="ai-ok">${f.tijori ? "Tijori" : `Filing ${esc(f.date)}`}</span> ${f.url ? `<a href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.title)}</a>` : esc(f.title)}</div>`).join("")
              : '<span class="muted">Not found in its NSE filings of the last 3 years: the AI\'s view only</span>'
          }</td></tr>`,
        )
        .join("");
      const proven = (r.stocks || []).filter((x) => x.proof.length).length;
      if (src.kind === "tijori") o.innerHTML = `${head}<p class="hint-text">${(r.stocks || []).length} companies from Tijori's screener, by share of revenue from the product (matched: ${esc((r.keywords || []).join(", ") || "none")}${r.tried?.length ? `; tried ${esc(r.tried.join(", "))}` : ""}).${r.note ? ` ${esc(r.note)}` : ""}</p>
        ${rows ? `<table class="t ai-tbl"><thead><tr><th class="l">Stock</th><th class="l">Revenue from it (Tijori)</th><th class="l">Source</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="hint-text">No companies found.</p>'}`;
      else o.innerHTML = `${head}<p class="hint-text">${(r.stocks || []).length} listed companies, ${proven} backed by their own NSE filings (searched for: ${esc((r.keywords || []).join(", ") || "—")}).${r.dropped?.length ? ` Dropped as not found on NSE or BSE: ${esc(r.dropped.join(", "))}.` : ""}${r.note ? ` ${esc(r.note)}` : ""}</p>
        ${rows ? `<table class="t ai-tbl"><thead><tr><th class="l">Stock</th><th class="l">Why it fits (AI)</th><th class="l">Proof</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="hint-text">No listed companies found.</p>'}`;
      o.querySelectorAll("tr[data-sym]").forEach((tr) => (tr.onclick = (e) => !e.target.closest("a") && app.setSymbol(tr.dataset.sym)));
    }
    o.querySelector("#aiAgain").onclick = () => {
      mode = a.mode;
      source = a.source || "ai";
      $("#aiMode").value = mode;
      $("#aiQ").value = a.mode === "concall" ? a.question.split(" ")[0] : a.mode === "market" && /^Market today \(/.test(a.question) ? "" : a.question;
      ask(true);
    };
  }
  root.querySelectorAll("[data-open]").forEach(
    (b) =>
      (b.onclick = async () => {
        showing = b.dataset.open;
        root.querySelectorAll(".ai-si").forEach((x) => x.classList.toggle("on", x.contains(b)));
        show({ ...(await api.get(`/api/ai/answer?id=${encodeURIComponent(b.dataset.open)}`)), saved: true });
      }),
  );
  root.querySelectorAll("[data-del]").forEach(
    (b) =>
      (b.onclick = async () => {
        if (!confirm("Delete this saved answer?")) return;
        await api.del(`/api/ai/answers?id=${encodeURIComponent(b.dataset.del)}`);
        if (showing === b.dataset.del) showing = null;
        rerender();
      }),
  );
  if ($("#aiDelAll"))
    $("#aiDelAll").onclick = async () => {
      if (!confirm(`Delete all ${saved.length} saved answers? This can't be undone.`)) return;
      await api.del("/api/ai/answers");
      showing = null;
      rerender();
    };
  const msg = (t, err) => {
    const m = $("#aiSetMsg");
    m.textContent = t;
    m.classList.toggle("an-err", !!err);
  };
  $("#aiSave").onclick = async () => {
    try {
      await api.put("/api/ai/settings", { url: $("#aiUrl").value, key: $("#aiKey").value, model: $("#aiModel").value, dailyCap: $("#aiCap").value, tijoriDir: $("#aiTj").value });
      app.toast("Ask AI settings saved.");
      rerender();
    } catch (e) {
      msg(e.message, true);
    }
  };
  $("#aiTest").onclick = async () => {
    msg("Checking…");
    try {
      if ($("#aiKey").value.trim() || $("#aiUrl").value !== s.url) await api.put("/api/ai/settings", { url: $("#aiUrl").value, key: $("#aiKey").value });
      const { models } = await api.get("/api/ai/models");
      const sel = $("#aiModel"), cur = sel.value;
      sel.innerHTML = [...new Set([...PRESETS, ...models])].map((m) => `<option ${m === cur ? "selected" : ""}>${esc(m)}</option>`).join("");
      msg(`Connected. ${models.length} models offered; "auto" picks among them. Choose one and Save, or keep auto.`);
    } catch (e) {
      msg(e.message, true);
    }
  };
  if ($("#aiNoKey"))
    $("#aiNoKey").onclick = async () => {
      if (!confirm("Remove the saved AI key from this computer?")) return;
      await api.put("/api/ai/settings", { clearKey: true });
      rerender();
    };
  if (showing) {
    const a = await api.get(`/api/ai/answer?id=${encodeURIComponent(showing)}`).catch(() => null);
    if (a && !a.error) show({ ...a, saved: true });
  }
}
