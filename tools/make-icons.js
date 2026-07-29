/* QuickList app icon — ONE definition, four files.
   Run from the quicklist folder:  node tools/make-icons.js

   Writes icon.svg, icon-maskable.svg, icon-192.png and icon-512.png. Every one
   of them is derived from the `ROWS` table below, so the vector and the raster
   can never drift apart — which is exactly what used to happen when the SVG was
   hand-edited and the rasteriser's coordinates were mirrored by hand.

   The mark: a white tile holding four list rows (bullet + bar) in red, amber,
   blue and green. The bars fan open towards the right — each is rotated a
   little around its own left cap — and their right ends are cut by a leaning
   curve, so the stack reads as paper curling off the page. A soft drop shadow
   under each row is what makes the white gaps look like depth rather than
   padding.

   Rendering, PNG side: shapes are flattened to polylines ONCE and rasterised
   from their signed distance (negative inside). Distance buys two things a
   coverage-only rasteriser cannot give for free — clean anti-aliasing at any
   size, and blurred shadows (a Gaussian blur of a shape is very close to the
   normal CDF of its distance), with no native dependency to install.
   ------------------------------------------------------------------------- */
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

/* ================= geometry (1024-unit tile, shared by every output) ======= */
const TILE = 1024;
const BAR_H = 124, HALF = BAR_H / 2;   // bar height, and its cap radius
const CAP_X = 409;                     // x of the left cap centre = the fan pivot
const DOT = { cx: 240, r: 60 };        // bullet column
/* Handles for the cubic that closes the folded end. They are deliberately
   SHORT: long handles turn the whole end into one soft S, while short ones
   leave the top and bottom edges quickly, hold a straight bevel across the
   middle and turn back in — corner, bevel, corner, which is what the mark is. */
const FOLD = { k1: 22, k2: 18 };

/* Per row: vertical centre, colour, fan angle (deg, clockwise on screen),
   `tx` = how far the top edge runs past the pivot, `lean` = how far the bottom
   edge stops short of it. The angles fan symmetrically about the middle so the
   gaps stay even on the left and open up on the right; `tx` shortens down the
   stack so the right silhouette curves inward. */
const ROWS = [
  { cy: 237, col: '#F2574E', ang: -2.6, tx: 437, lean: 100 },
  { cy: 420, col: '#F7A62C', ang: -0.87, tx: 435, lean: 100 },
  { cy: 603, col: '#3D82F0', ang: 0.87, tx: 421, lean: 100 },
  { cy: 786, col: '#33C495', ang: 2.6, tx: 385, lean: 100 },
];
const SHADOW = { dx: 3, dy: 10, sigma: 9, opacity: 0.18, col: [0x0B, 0x12, 0x20] };
const TILE_TOP = [0xFF, 0xFF, 0xFF], TILE_BOT = [0xF4, 0xF6, 0xF9];

/* The artwork's own bounding box, measured (not guessed) from the flattened
   geometry further down — the maskable variants centre and scale on it. */
const MASK_SCALE = 0.80;   // keeps every part inside the maskable safe circle

/* ============================ colour helpers ============================== */
const hex2rgb = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const rgb2hex = c => '#' + c.map(v => Math.round(v).toString(16).padStart(2, '0').toUpperCase()).join('');
const darken = (h, t) => rgb2hex(hex2rgb(h).map(v => v * (1 - t)));
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const SHADE = 0.09;        // the fold end is this much deeper than the flat part

/* ====================== shapes, in each row's local frame =================
   Origin = the left cap centre, x along the bar, y down. The contour is walked
   clockwise on screen: top edge out, the folded end down, bottom edge back, and
   the left cap around. Both the SVG `d` string and the polyline the rasteriser
   uses come from this one description. */
function barContour(r) {
  const bx = r.tx - r.lean;
  return {
    d: `M0 ${-HALF}L${r.tx} ${-HALF}C${r.tx + FOLD.k1} ${-HALF} ${bx + FOLD.k2} ${HALF} ${bx} ${HALF}L0 ${HALF}A${HALF} ${HALF} 0 0 1 0 ${-HALF}Z`,
    points: (() => {
      const p = [[0, -HALF], [r.tx, -HALF]];
      // fold: cubic from (tx,-HALF) to (bx,HALF), horizontal at both ends
      const c = [[r.tx, -HALF], [r.tx + FOLD.k1, -HALF], [bx + FOLD.k2, HALF], [bx, HALF]];
      for (let i = 1; i <= 40; i++) {
        const t = i / 40, u = 1 - t;
        p.push([
          u * u * u * c[0][0] + 3 * u * u * t * c[1][0] + 3 * u * t * t * c[2][0] + t * t * t * c[3][0],
          u * u * u * c[0][1] + 3 * u * u * t * c[1][1] + 3 * u * t * t * c[2][1] + t * t * t * c[3][1],
        ]);
      }
      p.push([0, HALF]);
      // left cap: half circle from (0,HALF) round through (-HALF,0) to (0,-HALF)
      for (let i = 1; i < 48; i++) {
        const a = Math.PI / 2 + (i / 48) * Math.PI;
        p.push([HALF * Math.cos(a), HALF * Math.sin(a)]);
      }
      return p;
    })(),
  };
}

/* Rotation is the row's fan angle; translation puts the pivot on the tile. */
function rowTransform(r) {
  const a = r.ang * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return {
    // local → tile
    fwd: (x, y) => [CAP_X + x * c - y * s, r.cy + x * s + y * c],
    // tile → local (the rasteriser's direction)
    inv: (x, y) => { const dx = x - CAP_X, dy = y - r.cy; return [dx * c + dy * s, -dx * s + dy * c]; },
  };
}

const SHAPES = ROWS.map(r => {
  const bar = barContour(r), t = rowTransform(r);
  const tilePts = bar.points.map(([x, y]) => t.fwd(x, y));
  // the bullet's own extremes, so the box is tight rather than padded all round
  tilePts.push([DOT.cx - DOT.r, r.cy - DOT.r], [DOT.cx + DOT.r, r.cy + DOT.r]);
  return {
    row: r, d: bar.d, local: bar.points, inv: t.inv,
    gradX: [-HALF, r.tx + 12],                        // gradient axis, local x
    box: bbox(tilePts),
  };
});
function bbox(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
}
const ART = (() => {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const s of SHAPES) {
    b.x0 = Math.min(b.x0, s.box.x0); b.y0 = Math.min(b.y0, s.box.y0);
    b.x1 = Math.max(b.x1, s.box.x1); b.y1 = Math.max(b.y1, s.box.y1);
  }
  return { ...b, cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2 };
})();

/* ================================== SVG =================================== */
function svg({ maskable }) {
  const defs = [
    `<linearGradient id="qTile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${rgb2hex(TILE_TOP)}"/><stop offset="1" stop-color="${rgb2hex(TILE_BOT)}"/></linearGradient>`,
    ...SHAPES.map((s, i) =>
      `<linearGradient id="qR${i}" gradientUnits="userSpaceOnUse" x1="${s.gradX[0]}" y1="0" x2="${s.gradX[1]}" y2="0">` +
      `<stop offset="0" stop-color="${s.row.col}"/><stop offset="1" stop-color="${darken(s.row.col, SHADE)}"/></linearGradient>`),
    `<filter id="qLift" x="-30%" y="-30%" width="180%" height="190%">` +
    `<feDropShadow dx="${SHADOW.dx}" dy="${SHADOW.dy}" stdDeviation="${SHADOW.sigma}" flood-color="${rgb2hex(SHADOW.col)}" flood-opacity="${SHADOW.opacity}"/></filter>`,
  ].join('\n    ');

  // Bottom row first: each row's shadow has to fall ON the row beneath it.
  const rows = SHAPES.slice().reverse().map(s => {
    const i = SHAPES.indexOf(s);
    return `<g filter="url(#qLift)">` +
      `<circle cx="${DOT.cx}" cy="${s.row.cy}" r="${DOT.r}" fill="${s.row.col}"/>` +
      `<path transform="translate(${CAP_X} ${s.row.cy}) rotate(${s.row.ang})" d="${s.d}" fill="url(#qR${i})"/></g>`;
  }).join('\n    ');

  const art = maskable
    ? `translate(${TILE / 2} ${TILE / 2}) scale(${MASK_SCALE}) translate(${-ART.cx} ${-ART.cy})`
    : `translate(${(TILE / 2 - ART.cx).toFixed(1)} ${(TILE / 2 - ART.cy).toFixed(1)})`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${TILE} ${TILE}" role="img" aria-label="QuickList">
  <!-- Generated by tools/make-icons.js — edit the geometry there, not here. -->
  <defs>
    ${defs}
  </defs>
  ${maskable
      ? `<!-- Full-bleed: the OS applies its own mask, so the tile must reach every edge. -->\n  <rect width="${TILE}" height="${TILE}" fill="url(#qTile)"/>`
      : `<rect width="${TILE}" height="${TILE}" rx="230" fill="url(#qTile)"/>`}
  <g transform="${art}">
    ${rows}
  </g>
</svg>
`;
}

/* ===================== the bare mark, for the intro ======================
   `node tools/make-icons.js --mark` prints the inline <svg> that index.html
   uses for the launch intro: no tile, cropped to the artwork, and one <g> per
   row so CSS can stagger them in. Re-run it and paste if the geometry above
   ever changes — index.html is hand-maintained, so this is the one place the
   mark could drift from the icon. */
function markSvg() {
  const w = (ART.x1 - ART.x0).toFixed(1), h = (ART.y1 - ART.y0).toFixed(1);
  const rows = SHAPES.slice().reverse().map(s => {
    const i = SHAPES.indexOf(s);
    return `      <g class="ir ir${i + 1}" filter="url(#qmLift)">` +
      `<circle cx="${DOT.cx}" cy="${s.row.cy}" r="${DOT.r}" fill="${s.row.col}"/>` +
      `<path transform="translate(${CAP_X} ${s.row.cy}) rotate(${s.row.ang})" d="${s.d}" fill="url(#qm${i})"/></g>`;
  }).join('\n');
  return `    <svg class="intro-glyph" viewBox="${ART.x0.toFixed(1)} ${ART.y0.toFixed(1)} ${w} ${h}" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
${SHAPES.map((s, i) => `        <linearGradient id="qm${i}" gradientUnits="userSpaceOnUse" x1="${s.gradX[0]}" y1="0" x2="${s.gradX[1]}" y2="0"><stop offset="0" stop-color="${s.row.col}"/><stop offset="1" stop-color="${darken(s.row.col, SHADE)}"/></linearGradient>`).join('\n')}
        <filter id="qmLift" x="-30%" y="-30%" width="180%" height="190%"><feDropShadow dx="${SHADOW.dx}" dy="${SHADOW.dy}" stdDeviation="${SHADOW.sigma}" flood-color="${rgb2hex(SHADOW.col)}" flood-opacity="${SHADOW.opacity}"/></filter>
      </defs>
${rows}
    </svg>`;
}

/* ================================== PNG =================================== */
const crcTable = (() => {
  const t = [];
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
const crc32 = buf => { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
};
function png(size, draw) {
  const W = size, H = size, stride = W * 4 + 1;
  const raw = Buffer.alloc(stride * H);
  for (let y = 0; y < H; y++) {
    raw[y * stride] = 0; // no filter
    for (let x = 0; x < W; x++) {
      const c = draw(x, y), o = y * stride + 1 + x * 4;
      raw[o] = Math.round(c[0]); raw[o + 1] = Math.round(c[1]); raw[o + 2] = Math.round(c[2]); raw[o + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 6; // RGBA 8-bit
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* Signed distance to a closed polyline (Inigo Quilez's sdPolygon): nearest
   segment for the magnitude, a crossing count for the sign. Negative inside. */
function sdPoly(px, py, pts) {
  let d = Infinity, s = 1;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const ax = pts[j][0], ay = pts[j][1], bx = pts[i][0], by = pts[i][1];
    const ex = bx - ax, ey = by - ay, wx = px - ax, wy = py - ay;
    let t = (wx * ex + wy * ey) / (ex * ex + ey * ey);
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const qx = wx - ex * t, qy = wy - ey * t;
    const dd = qx * qx + qy * qy; if (dd < d) d = dd;
    const c1 = py >= ay, c2 = py < by, c3 = ex * wy > ey * wx;
    if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) s = -s;
  }
  return s * Math.sqrt(d);
}
/* A Gaussian blur of a shape ≈ the normal CDF of its signed distance. The
   logistic curve is within ~1% of that CDF and costs one exp(). */
const blurAlpha = (d, sigma) => 1 / (1 + Math.exp(1.702 * d / sigma));

function icon(size) {
  const unit = TILE / size;                       // tile units per device pixel
  const cover = d => { const v = 0.5 - d / unit; return v < 0 ? 0 : v > 1 ? 1 : v; };
  // Every PNG is full-bleed and uses the maskable framing: they are tagged
  // "any maskable" in the manifest and tools/gen_icons.py resizes icon-512.png
  // into the Android launcher set, which the OS masks itself.
  const toArt = (x, y) => [(x - TILE / 2) / MASK_SCALE + ART.cx, (y - TILE / 2) / MASK_SCALE + ART.cy];
  const margin = SHADOW.sigma * 3 + Math.max(SHADOW.dx, SHADOW.dy);

  return png(size, (x, y) => {
    const tx = (x + 0.5) * unit, ty = (y + 0.5) * unit;
    let col = lerp(TILE_TOP, TILE_BOT, ty / TILE);
    const [ax, ay] = toArt(tx, ty);
    const aaScale = MASK_SCALE;                   // distances below are artwork units

    for (let i = SHAPES.length - 1; i >= 0; i--) {  // bottom row first, as in the SVG
      const s = SHAPES[i], b = s.box;
      if (ax < b.x0 - margin || ax > b.x1 + margin || ay < b.y0 - margin || ay > b.y1 + margin) continue;
      const dist = (px, py) => {
        const [lx, ly] = s.inv(px, py);
        const bar = sdPoly(lx, ly, s.local);
        const dot = Math.hypot(px - DOT.cx, py - s.row.cy) - DOT.r;
        return { d: Math.min(bar, dot), lx, bar, dot };
      };
      // shadow: the same silhouette, offset and blurred, painted behind
      const sh = dist(ax - SHADOW.dx, ay - SHADOW.dy).d;
      const sa = SHADOW.opacity * blurAlpha(sh, SHADOW.sigma);
      if (sa > 0.002) col = lerp(col, SHADOW.col, sa);

      const here = dist(ax, ay);
      const cv = cover(here.d * aaScale);
      if (cv > 0) {
        // The bullet is a flat fill; only the bar carries the fold gradient.
        let paint = hex2rgb(s.row.col);
        if (here.bar <= here.dot) {
          const t = (here.lx - s.gradX[0]) / (s.gradX[1] - s.gradX[0]);
          paint = lerp(paint, hex2rgb(darken(s.row.col, SHADE)), t < 0 ? 0 : t > 1 ? 1 : t);
        }
        col = lerp(col, paint, cv);
      }
    }
    return col;
  });
}

/* ================================= write ================================== */
if (process.argv.includes('--mark')) { console.log(markSvg()); return; }
const dir = path.join(__dirname, '..');
fs.writeFileSync(path.join(dir, 'icon.svg'), svg({ maskable: false }));
fs.writeFileSync(path.join(dir, 'icon-maskable.svg'), svg({ maskable: true }));
fs.writeFileSync(path.join(dir, 'icon-192.png'), icon(192));
fs.writeFileSync(path.join(dir, 'icon-512.png'), icon(512));
console.log('artwork bbox', JSON.stringify(ART));
console.log('Wrote icon.svg, icon-maskable.svg, icon-192.png, icon-512.png');
