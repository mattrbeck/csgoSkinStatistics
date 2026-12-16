/* score.js - how close is a render to Valve's icon of the same item?

   Three numbers, each blind to something the others see:
     overlap  silhouette intersection-over-union: pose and geometry, nothing else
     colour   mean absolute sRGB difference over 8x8 blocks both images cover, 0-100:
              lighting, material and pattern placement together
     tone     our median luminance over theirs, on the shared silhouette: exposure alone */
const BLOCK = 8;

export function compare(ref, mine) {
  const W = ref.width, H = ref.height, a = ref.data, b = mine.data;
  let inter = 0, uni = 0;
  const la = [], lb = [];
  for (let i = 0; i < W * H; i++) {
    const p = a[i * 4 + 3] > 127, q = b[i * 4 + 3] > 127;
    if (p && q) {
      inter++;
      if ((i & 3) === 0) {
        la.push(0.2126 * a[i * 4] + 0.7152 * a[i * 4 + 1] + 0.0722 * a[i * 4 + 2]);
        lb.push(0.2126 * b[i * 4] + 0.7152 * b[i * 4 + 1] + 0.0722 * b[i * 4 + 2]);
      }
    }
    if (p || q) uni++;
  }
  let err = 0, cells = 0;
  for (let by = 0; by < H; by += BLOCK) for (let bx = 0; bx < W; bx += BLOCK) {
    const sa = [0, 0, 0], sb = [0, 0, 0]; let n = 0;
    for (let y = by; y < by + BLOCK; y++) for (let x = bx; x < bx + BLOCK; x++) {
      const i = (y * W + x) * 4;
      if (a[i + 3] > 127 && b[i + 3] > 127) { n++; for (let c = 0; c < 3; c++) { sa[c] += a[i + c]; sb[c] += b[i + c]; } }
    }
    if (n >= BLOCK * BLOCK / 2) { err += (Math.abs(sa[0] - sb[0]) + Math.abs(sa[1] - sb[1]) + Math.abs(sa[2] - sb[2])) / (3 * n); cells++; }
  }
  const med = v => { if (!v.length) return 0; const s = Float32Array.from(v).sort(); return s[s.length >> 1]; };
  const ma = med(la), mb = med(lb);
  return { overlap: uni ? inter / uni : 0, colour: cells ? err / cells / 255 * 100 : 100, tone: ma ? mb / ma : 0 };
}
