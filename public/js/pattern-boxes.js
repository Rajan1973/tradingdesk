// Candlestick patterns as faint boxes around their candles, each with a small tag holding its short
// code (BE, H, SS, MS, ES): under the box for bullish patterns, over it for bearish ones. Hovering a
// box or tag shows the full name and meaning (chart.js asks hitTest()).

const BULL = [38, 166, 154], BEAR = [239, 83, 80];
const rgba = ([r, g, b], a) => `rgba(${r}, ${g}, ${b}, ${a})`;
const TAG_H = 16, GAP = 3;

export class PatternBoxes {
  constructor(pane, boxes) {
    this.pane = pane;
    this.boxes = boxes; // { from, to, high, low, abbr, name, bull, desc }
    this.drawn = []; // last drawn rectangles, for hitTest
    this._view = {
      zOrder: () => "top",
      renderer: () => ({ draw: (target) => target.useMediaCoordinateSpace(({ context, mediaSize }) => this.draw(context, mediaSize)) }),
    };
  }
  attached({ series, requestUpdate }) {
    this.series = series;
    requestUpdate?.();
  }
  detached() {
    this.series = null;
  }
  updateAllViews() {}
  paneViews() {
    return [this._view];
  }

  draw(ctx, size) {
    this.drawn = [];
    if (!this.series) return;
    const half = Math.max(2, (this.pane.chart.timeScale().options().barSpacing || 6) / 2 - 0.5);
    ctx.font = `600 10px ${this.pane.chart.options().layout.fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const b of this.boxes) {
      const x1 = this.pane.timeToX(b.from), x2 = this.pane.timeToX(b.to);
      const yt = this.series.priceToCoordinate(b.high), yb = this.series.priceToCoordinate(b.low);
      if (x1 == null || x2 == null || yt == null || yb == null || x2 < -20 || x1 > size.width + 20) continue;
      const c = b.bull ? BULL : BEAR;
      const box = { x: Math.round(x1 - half) + 0.5, y: Math.round(yt - 2) + 0.5, w: Math.round(x2 - x1 + 2 * half), h: Math.round(yb - yt + 4) };
      ctx.fillStyle = rgba(c, 0.12);
      ctx.fillRect(box.x, box.y, box.w, box.h);
      ctx.strokeStyle = rgba(c, 0.55);
      ctx.lineWidth = 1;
      ctx.strokeRect(box.x, box.y, box.w, box.h);
      const tw = ctx.measureText(b.abbr).width + 10;
      const tag = { x: box.x + box.w / 2 - tw / 2, y: b.bull ? box.y + box.h + GAP : box.y - GAP - TAG_H, w: tw, h: TAG_H };
      ctx.fillStyle = rgba(c, 0.28);
      ctx.beginPath();
      ctx.roundRect?.(tag.x, tag.y, tag.w, tag.h, 3) ?? ctx.rect(tag.x, tag.y, tag.w, tag.h);
      ctx.fill();
      ctx.fillStyle = rgba(c.map((v) => Math.round(v * 0.75)), 1);
      ctx.fillText(b.abbr, tag.x + tag.w / 2, tag.y + TAG_H / 2 + 0.5);
      this.drawn.push({ b, box, tag });
    }
  }

  // The pattern under a point (its box or its tag), newest first when they overlap.
  hitTest(x, y) {
    const inside = (r) => x >= r.x - 1 && x <= r.x + r.w + 1 && y >= r.y - 1 && y <= r.y + r.h + 1;
    for (let k = this.drawn.length - 1; k >= 0; k--) if (inside(this.drawn[k].tag) || inside(this.drawn[k].box)) return this.drawn[k].b;
    return null;
  }
}
