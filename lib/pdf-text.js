// Plain text from a text PDF (concall transcripts and other exchange filings), with Node's own zlib and
// no PDF library. Handles compressed object streams, Type0 / Identity-H fonts through their ToUnicode
// maps, and simple fonts as Latin-1. Pages are read in order. Scanned PDFs (pictures of pages) have no
// text to read and come back empty.
// shortcut: no LZW / ASCII85 filters or encrypted PDFs; add them if a filing turns up that needs them.

import zlib from "node:zlib";

function inflate(buf) {
  try {
    return zlib.inflateSync(buf);
  } catch {
    try {
      return zlib.inflateSync(buf, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
    } catch {
      return null;
    }
  }
}

// Every object: { dict: "<< ... >>" text, data: decoded stream bytes or null }.
function objects(buf) {
  const s = buf.toString("latin1");
  const objs = new Map();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  while ((m = re.exec(s))) {
    const start = m.index + m[0].length;
    const end = s.indexOf("endobj", start);
    if (end < 0) break;
    const body = s.slice(start, end);
    const si = body.indexOf("stream");
    let dict = body, data = null;
    if (si >= 0 && /^\s*<</.test(body)) {
      dict = body.slice(0, si);
      let st = start + si + 6;
      if (s[st] === "\r") st++;
      if (s[st] === "\n") st++;
      const raw = buf.subarray(st, start + body.lastIndexOf("endstream"));
      data = /FlateDecode/.test(dict) ? inflate(raw) : /\/Filter/.test(dict) ? null : raw;
    }
    objs.set(+m[1], { dict, data });
    re.lastIndex = end;
  }
  // Objects packed inside compressed object streams.
  for (const o of [...objs.values()]) {
    if (!/\/Type\s*\/ObjStm/.test(o.dict) || !o.data) continue;
    const n = +(/\/N\s+(\d+)/.exec(o.dict)?.[1] || 0), first = +(/\/First\s+(\d+)/.exec(o.dict)?.[1] || 0);
    const t = o.data.toString("latin1");
    const nums = t.slice(0, first).trim().split(/\s+/).map(Number);
    for (let k = 0; k < n; k++) {
      const from = first + nums[2 * k + 1], to = k + 1 < n ? first + nums[2 * k + 3] : t.length;
      if (!objs.has(nums[2 * k])) objs.set(nums[2 * k], { dict: t.slice(from, to), data: null });
    }
  }
  return objs;
}

const refOf = (text, key) => {
  const m = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`).exec(text);
  return m ? +m[1] : null;
};
// The text of a "<< ... >>" dictionary that starts at `at`, nested brackets included.
function dictAt(text, at) {
  let depth = 0;
  for (let i = at; i < text.length - 1; i++) {
    if (text[i] === "<" && text[i + 1] === "<") (depth++, i++);
    else if (text[i] === ">" && text[i + 1] === ">") {
      depth--;
      i++;
      if (!depth) return text.slice(at, i + 1);
    }
  }
  return "";
}
function subDict(objs, text, key) {
  const m = new RegExp(`/${key}\\s*(<<|(\\d+)\\s+\\d+\\s+R)`).exec(text);
  if (!m) return "";
  return m[2] ? objs.get(+m[2])?.dict || "" : dictAt(text, m.index + m[0].length - 2);
}

// A ToUnicode CMap: code (as a hex string) -> text, and the code width in bytes.
function cmapOf(data) {
  const t = data.toString("latin1"), map = new Map();
  const width = (/begincodespacerange\s*<([0-9a-f]+)>/i.exec(t)?.[1].length || 4) / 2;
  const uni = (h) => {
    let out = "";
    for (let i = 0; i + 4 <= h.length; i += 4) out += String.fromCharCode(parseInt(h.slice(i, i + 4), 16));
    return out;
  };
  for (const block of t.match(/beginbfchar[\s\S]*?endbfchar/g) || [])
    for (const [, c, u] of block.matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]*)>/gi)) map.set(c.toLowerCase(), uni(u));
  for (const block of t.match(/beginbfrange[\s\S]*?endbfrange/g) || [])
    for (const [, a, b, rest] of block.matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>\s*(\[[^\]]*\]|<[0-9a-f]*>)/gi)) {
      const lo = parseInt(a, 16), hi = parseInt(b, 16), w = a.length;
      const list = rest.startsWith("[") ? [...rest.matchAll(/<([0-9a-f]*)>/gi)].map((x) => x[1]) : null;
      for (let c = lo; c <= hi && c - lo < 65536; c++) {
        const key = c.toString(16).padStart(w, "0");
        if (list) map.set(key, uni(list[c - lo] || ""));
        else {
          const base = rest.slice(1, -1);
          const v = (parseInt(base.slice(-4), 16) + c - lo).toString(16).padStart(4, "0");
          map.set(key, uni(base.slice(0, -4) + v));
        }
      }
    }
  return { map, width };
}

// Font resource names on a page (/F1, /C2_0...) -> their CMap, or null for a simple font.
function fontsOf(objs, resources, cache) {
  const fonts = {};
  const fd = subDict(objs, resources, "Font");
  for (const [, name, num] of fd.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g)) {
    if (!cache.has(+num)) {
      const font = objs.get(+num)?.dict || "";
      const tu = refOf(font, "ToUnicode");
      const data = tu != null ? objs.get(tu)?.data : null;
      const cm = data ? cmapOf(data) : null;
      // Simple (non-Type0) fonts always use one-byte codes, whatever their CMap's code space says.
      cache.set(+num, cm && { ...cm, width: /\/Subtype\s*\/Type0/.test(font) ? cm.width : 1, simple: !/\/Subtype\s*\/Type0/.test(font) });
    }
    fonts[name] = cache.get(+num);
  }
  return fonts;
}

function literal(t, i) {
  // t[i] === "(": returns [bytes as latin1 string, index after ")"]
  let depth = 1, out = "";
  for (i++; i < t.length; i++) {
    const c = t[i];
    if (c === "\\") {
      const n = t[++i];
      if (/[0-7]/.test(n)) {
        let o = n;
        while (o.length < 3 && /[0-7]/.test(t[i + 1])) o += t[++i];
        out += String.fromCharCode(parseInt(o, 8) & 255);
      } else out += { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" }[n] ?? (n === "\r" || n === "\n" ? "" : n);
    } else if (c === "(") (depth++, (out += c));
    else if (c === ")") {
      if (!--depth) return [out, i + 1];
      out += c;
    } else out += c;
  }
  return [out, i];
}

function decode(bytes, font) {
  if (!font) return bytes;
  let out = "";
  for (let i = 0; i < bytes.length; i += font.width) {
    let key = "";
    for (let k = 0; k < font.width; k++) key += (bytes.charCodeAt(i + k) || 0).toString(16).padStart(2, "0");
    out += font.map.get(key) ?? (font.simple ? font.map.get(key.padStart(4, "0")) ?? bytes[i] : "");
  }
  return out;
}

// One content stream's text, with a new line whenever the text moves down. `form(name)` gives the
// text of a form XObject the stream draws with "Do" (signed PDFs often wrap whole pages in one).
function pageText(content, fonts, form = () => "") {
  const t = content.toString("latin1");
  let out = "", font = null, stack = [], lastY = null;
  const show = (str) => (out += decode(str, font));
  const newline = () => out && !out.endsWith("\n") && (out += "\n");
  for (let i = 0; i < t.length; ) {
    const c = t[i];
    if (c === "(") {
      const [s, j] = literal(t, i);
      stack.push({ s });
      i = j;
    } else if (c === "<" && t[i + 1] !== "<") {
      const j = t.indexOf(">", i);
      const h = t.slice(i + 1, j).replace(/\s/g, "");
      let s = "";
      for (let k = 0; k < h.length; k += 2) s += String.fromCharCode(parseInt((h.slice(k, k + 2) + "0").slice(0, 2), 16));
      stack.push({ s });
      i = j + 1;
    } else if (c === "[") (stack.push("["), i++);
    else if (c === "]") {
      const items = [];
      while (stack.length && stack.at(-1) !== "[") items.unshift(stack.pop());
      stack.pop();
      stack.push({ arr: items });
      i++;
    } else if (/\s/.test(c)) i++;
    else if (c === "%") i = t.indexOf("\n", i) < 0 ? t.length : t.indexOf("\n", i);
    else {
      const m = /^[^\s()<>[\]{}/%]+|^\/[^\s()<>[\]{}/%]*|^[{}<>]+/.exec(t.slice(i, i + 64));
      const tok = m ? m[0] : t[i];
      i += tok.length;
      if (tok.startsWith("/") || /^[-+.\d]/.test(tok)) {
        stack.push(tok);
        continue;
      }
      const args = stack;
      stack = [];
      if (tok === "Tf") font = fonts[String(args.at(-2) || "").slice(1)] ?? null;
      else if (tok === "Tj" || tok === "'" || tok === '"') {
        if (tok !== "Tj") newline();
        if (args.at(-1)?.s != null) show(args.at(-1).s);
      } else if (tok === "TJ") {
        for (const x of args.at(-1)?.arr || []) {
          if (x?.s != null) show(x.s);
          else if (Number(x) < -180 && !out.endsWith(" ")) out += " ";
        }
      } else if (tok === "Td" || tok === "TD") {
        if (Math.abs(Number(args.at(-1))) > 0.5) newline();
      } else if (tok === "Tm") {
        const y = Number(args.at(-1));
        if (lastY != null && Math.abs(y - lastY) > 0.5) newline();
        lastY = y;
      } else if (tok === "T*") newline();
      else if (tok === "Do") {
        const sub = form(String(args.at(-1) || "").slice(1));
        if (sub) (newline(), (out += sub), newline());
      }
      else if (tok === "ET" && !out.endsWith(" ") && !out.endsWith("\n")) out += " ";
    }
  }
  return out;
}

export function pdfText(buf) {
  const objs = objects(buf);
  const catalog = [...objs.values()].find((o) => /\/Type\s*\/Catalog/.test(o.dict));
  const pages = [];
  const walk = (num, inherited, depth = 0) => {
    const o = objs.get(num);
    if (!o || depth > 50) return;
    const res = subDict(objs, o.dict, "Resources") || inherited;
    if (/\/Type\s*\/Pages/.test(o.dict)) {
      const kids = /\/Kids\s*\[([^\]]*)\]/.exec(o.dict)?.[1] || "";
      for (const [, k] of kids.matchAll(/(\d+)\s+\d+\s+R/g)) walk(+k, res, depth + 1);
    } else pages.push({ o, res });
  };
  if (catalog) walk(refOf(catalog.dict, "Pages"), "");
  const cache = new Map();
  // Text drawn by a resource dictionary's form XObjects, nested up to a few levels.
  const formsOf = (res, depth) => (name) => {
    if (depth > 4) return "";
    const xd = subDict(objs, res, "XObject");
    const at = xd.indexOf(`/${name}`);
    const num = at >= 0 ? /^\s+(\d+)\s+\d+\s+R/.exec(xd.slice(at + name.length + 1))?.[1] : null;
    const x = num && objs.get(+num);
    if (!x?.data || !/\/Subtype\s*\/Form/.test(x.dict)) return "";
    const xres = subDict(objs, x.dict, "Resources") || res;
    return pageText(x.data, fontsOf(objs, xres, cache), formsOf(xres, depth + 1));
  };
  const texts = pages.map(({ o, res }) => {
    const c = /\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(o.dict)?.[1] || "";
    const parts = [...c.matchAll(/(\d+)\s+\d+\s+R/g)].map(([, n]) => objs.get(+n)?.data).filter(Boolean);
    return pageText(Buffer.concat(parts.map((p) => Buffer.concat([p, Buffer.from("\n")]))), fontsOf(objs, res, cache), formsOf(res, 0));
  });
  return texts
    .join("\n\n")
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
