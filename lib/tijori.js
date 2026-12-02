// Tijori Finance through the user's local tijori-finance MCP server (unofficial; it reads
// tijorifinance.com with the user's own logged-in session). Started on first use, spoken to over
// stdio JSON-RPC (one JSON message per line), and stopped after 10 idle minutes.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const DEFAULT_DIR = "D:\\Anti Gravity\\test-tijori-mcp\\tijori-finance-mcp";
const IDLE_MS = 10 * 60e3;

let proc = null, buf = "", nextId = 1, idle = null, ready = null;
const waiting = new Map();

function stop() {
  if (proc) proc.kill();
  proc = null;
  ready = null;
}

function send(msg) {
  proc.stdin.write(JSON.stringify(msg) + "\n");
}

function request(method, params, ms) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => (waiting.delete(id), reject(Object.assign(new Error(`Tijori didn't answer within ${ms / 1000}s.`), { status: 504 }))), ms);
    waiting.set(id, { resolve: (v) => (clearTimeout(t), resolve(v)), reject: (e) => (clearTimeout(t), reject(e)) });
    send({ jsonrpc: "2.0", id, method, params });
  });
}

function start(dir) {
  if (ready) return ready;
  const main = path.join(dir, "src", "index.js");
  if (!fs.existsSync(main)) return Promise.reject(Object.assign(new Error(`The Tijori connector isn't at ${dir}. Set its folder in Ask AI settings.`), { status: 400 }));
  proc = spawn(process.execPath, [main], { cwd: dir, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  proc.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      const w = waiting.get(m.id);
      if (!w) continue;
      waiting.delete(m.id);
      m.error ? w.reject(new Error(`Tijori: ${m.error.message}`)) : w.resolve(m.result);
    }
  });
  proc.stderr.on("data", () => {}); // its progress lines; nothing to act on
  proc.on("exit", () => {
    for (const w of waiting.values()) w.reject(Object.assign(new Error("The Tijori connector stopped."), { status: 502 }));
    waiting.clear();
    proc = null;
    ready = null;
  });
  ready = request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "quant-terminal", version: "1" } }, 30e3)
    .then(() => send({ jsonrpc: "2.0", method: "notifications/initialized" }))
    .catch((e) => (stop(), Promise.reject(e)));
  return ready;
}

// Calls one Tijori tool and returns its parsed JSON. Errors (like an expired login) come back as messages.
export async function call(dir, tool, args = {}, ms = 90e3) {
  await start(dir || DEFAULT_DIR);
  clearTimeout(idle);
  idle = setTimeout(stop, IDLE_MS);
  idle.unref?.();
  const r = await request("tools/call", { name: tool, arguments: args }, ms);
  const text = r?.content?.[0]?.text || "";
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  if (r?.isError) {
    const msg = data?.message || String(text);
    throw Object.assign(new Error(/session|sessionid|login|discover/i.test(msg) ? `Tijori login has expired. Run its re-login (node discover.js --reauth) in ${dir || DEFAULT_DIR}, then try again.` : `Tijori: ${msg}`), { status: 502 });
  }
  return data;
}

export { stop };
