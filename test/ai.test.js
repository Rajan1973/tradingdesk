// Ask AI: guardrails, daily cap, saved answers and delete, against a fake AI router on localhost.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

process.env.QT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "qt-ai-"));
const ai = await import("../lib/ai.js");

let calls = 0, reply = "Bharat Electronics makes defence electronics.";
const fake = http.createServer((req, res) => {
  if (req.headers.authorization !== "Bearer test-key") return res.writeHead(401).end(JSON.stringify({ error: { message: "Invalid API key" } }));
  if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "gemini-2.5-flash" }, { id: "llama-3.3-70b" }] }));
  calls++;
  res.writeHead(200, { "Content-Type": "application/json", "X-Routed-Via": "google/gemini-2.5-flash" });
  res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
});
await new Promise((r) => fake.listen(0, "127.0.0.1", r));
after(() => fake.close());
const url = `http://127.0.0.1:${fake.address().port}/v1`;

test("the key is never handed back, and the router lists its models", async () => {
  const s = ai.saveSettings({ url, key: "test-key", dailyCap: 2 });
  assert.equal(s.hasKey, true);
  assert.ok(!("key" in s));
  assert.equal(s.model, "auto");
  assert.deepEqual(await ai.models(), ["gemini-2.5-flash", "llama-3.3-70b"]);
});

test("guardrails: off-topic questions are refused without an AI call", async () => {
  for (const q of ["write me a poem about rain", "what is the bitcoin price", "hi"]) {
    const r = await ai.ask({ mode: "question", question: q });
    assert.equal(r.refused, true, q);
  }
  assert.equal(calls, 0);
  assert.equal(await ai.onTopic("Which listed companies make solar pumps?"), true);
  assert.equal(await ai.onTopic("HVDC transformer suppliers"), true);
});

test("an answer is saved, asked again for free, and the AI's OUT_OF_SCOPE is a refusal", async () => {
  const a = await ai.ask({ mode: "question", question: "What does the company Bharat Electronics make?" });
  assert.equal(a.result.model, "google/gemini-2.5-flash");
  assert.equal(calls, 1);
  const again = await ai.ask({ mode: "question", question: "what does the company  bharat electronics make?" });
  assert.equal(again.saved, true);
  assert.equal(calls, 1, "a saved answer costs no call");
  reply = "OUT_OF_SCOPE";
  const r = await ai.ask({ mode: "question", question: "Tell me about the sales of my car business" });
  assert.equal(r.refused, true);
  assert.equal(ai.publicSettings().usedToday, 2);
});

test("the daily cap stops further calls; deleting answers works one at a time or all", async () => {
  await assert.rejects(ai.ask({ mode: "question", question: "What does Tata Power's business do?" }), /limit of 2/);
  assert.equal(calls, 2);
  const [first] = ai.answers();
  assert.equal(ai.deleteAnswers(first.id).left, 0);
  ai.saveSettings({ dailyCap: 10 });
  reply = "fine";
  await ai.ask({ mode: "question", question: "What does Tata Power's business do?" });
  await ai.ask({ mode: "question", question: "Which sector index has Nifty IT stocks?" });
  assert.equal(ai.answers().length, 2);
  assert.equal(ai.deleteAnswers().left, 0);
});

test("JSON is pulled out of a wrapped reply", () => {
  assert.deepEqual(ai.jsonFrom('Here you go:\n```json\n{"stocks":[{"name":"X"}]}\n```'), { stocks: [{ name: "X" }] });
  assert.equal(ai.jsonFrom("no json here"), null);
});

test("a call that never reaches the AI doesn't count toward the daily limit", async () => {
  const before = ai.publicSettings().usedToday;
  ai.saveSettings({ clearKey: true });
  await assert.rejects(ai.ask({ mode: "question", question: "What does Infosys the company do?" }), /key/);
  assert.equal(ai.publicSettings().usedToday, before);
});
