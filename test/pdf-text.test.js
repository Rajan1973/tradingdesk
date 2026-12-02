// The PDF text reader: compressed content, a simple font whose CMap claims two-byte codes, a Type0
// font with two-byte codes, and text drawn inside a form XObject (as signed filings do).
import { test } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { pdfText } from "../lib/pdf-text.js";

function pdf(objs) {
  let out = "%PDF-1.7\n";
  const parts = [Buffer.from(out, "latin1")];
  for (const [n, dict, stream] of objs) {
    if (stream == null) parts.push(Buffer.from(`${n} 0 obj\n${dict}\nendobj\n`, "latin1"));
    else {
      const data = zlib.deflateSync(Buffer.from(stream, "latin1"));
      parts.push(Buffer.from(`${n} 0 obj\n${dict.replace(">>", `/Filter/FlateDecode/Length ${data.length}>>`)}\nstream\n`, "latin1"), data, Buffer.from("\nendstream\nendobj\n", "latin1"));
    }
  }
  return Buffer.concat(parts);
}

const cmap = (space, pairs) => `/CIDInit /ProcSet findresource begin 12 dict begin begincmap 1 begincodespacerange ${space} endcodespacerange ${pairs.length} beginbfchar ${pairs.map(([c, u]) => `<${c}> <${u}>`).join(" ")} endbfchar endcmap end end`;

test("reads simple and Type0 fonts, page order and form XObjects", () => {
  const buf = pdf([
    [1, "<</Type/Catalog/Pages 2 0 R>>"],
    [2, "<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>"],
    [3, "<</Type/Page/Parent 2 0 R/Contents 5 0 R/Resources<</Font<</F1 7 0 R/C2 8 0 R>>>>>>"],
    [4, "<</Type/Page/Parent 2 0 R/Contents 6 0 R/Resources<</XObject<</Fm0 10 0 R>>>>>>"],
    [5, "<<>>", "BT /F1 12 Tf 72 700 Td (Guidance: EBITDA margin ) Tj [(of 24)-20(%)] TJ 0 -14 Td /C2 12 Tf <00010002> Tj ET"],
    [6, "<<>>", "q /Fm0 Do Q"],
    // A simple font whose ToUnicode says two-byte codes: still read one byte at a time.
    [7, "<</Type/Font/Subtype/TrueType/Encoding/WinAnsiEncoding/ToUnicode 9 0 R>>"],
    [8, "<</Type/Font/Subtype/Type0/Encoding/Identity-H/ToUnicode 11 0 R>>"],
    [9, "<<>>", cmap("<0000> <FFFF>", [["0047", "0047"]])],
    [10, "<</Type/XObject/Subtype/Form/Resources<</Font<</F1 7 0 R>>>>>>", "BT /F1 10 Tf 50 600 Td (Page two inside a form) Tj ET"],
    [11, "<<>>", cmap("<0000> <FFFF>", [["0001", "0048"], ["0002", "0069"]])],
  ]);
  const text = pdfText(buf);
  assert.match(text, /Guidance: EBITDA margin of 24%/);
  assert.match(text, /\nHi/, "Type0 two-byte codes through its CMap, on a new line");
  assert.ok(text.indexOf("Page two inside a form") > text.indexOf("Hi"), "page 2 after page 1");
});

test("a PDF with no text gives an empty string", () => {
  assert.equal(pdfText(pdf([[1, "<</Type/Catalog/Pages 2 0 R>>"], [2, "<</Type/Pages/Kids[3 0 R]>>"], [3, "<</Type/Page/Contents 4 0 R>>"], [4, "<<>>", "q 1 0 0 1 0 0 cm Q"]])), "");
});
