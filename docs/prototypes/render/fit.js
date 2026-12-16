/* fit.js - fit the icon camera's free parameters against Valve's own icon.

   The camera's angles, offset and field of view come from items_game.txt and are exact.
   What the file does not say is the bounding sphere the game aimed at - it is the sphere of
   the whole display model, which the pack's paint-only mesh does not reproduce. So the fit
   is over that sphere: a centre offset `dc` (inches, Source space) and a radius `r`. */

export function nelderMead(f, x0, step, { iters = 220, tol = 1e-5 } = {}) {
  const n = x0.length;
  let simplex = [x0.slice()];
  for (let i = 0; i < n; i++) { const x = x0.slice(); x[i] += step[i]; simplex.push(x); }
  let vals = simplex.map(f);
  for (let it = 0; it < iters; it++) {
    const order = vals.map((v, i) => i).sort((a, b) => vals[a] - vals[b]);
    simplex = order.map(i => simplex[i]); vals = order.map(i => vals[i]);
    if (Math.abs(vals[n] - vals[0]) < tol && it > 20) break;
    const c = new Array(n).fill(0);
    for (let i = 0; i < n; i++) for (let k = 0; k < n; k++) c[k] += simplex[i][k] / n;
    const at = t => c.map((ck, k) => ck + t * (simplex[n][k] - ck));
    const xr = at(-1), fr = f(xr);
    if (fr < vals[0]) { const xe = at(-2), fe = f(xe); if (fe < fr) { simplex[n] = xe; vals[n] = fe; } else { simplex[n] = xr; vals[n] = fr; } }
    else if (fr < vals[n - 1]) { simplex[n] = xr; vals[n] = fr; }
    else {
      const xc = at(fr < vals[n] ? -0.5 : 0.5), fc = f(xc);
      if (fc < Math.min(fr, vals[n])) { simplex[n] = xc; vals[n] = fc; }
      else { for (let i = 1; i <= n; i++) { simplex[i] = simplex[i].map((v, k) => simplex[0][k] + 0.5 * (v - simplex[0][k])); vals[i] = f(simplex[i]); } }
    }
  }
  let b = 0; for (let i = 1; i <= n; i++) if (vals[i] < vals[b]) b = i;
  return { x: simplex[b], f: vals[b] };
}

/* silhouette agreement between a render and the reference icon's alpha */
export function iou(a, b) {
  let inter = 0, uni = 0;
  for (let i = 3; i < a.length; i += 4) { const p = a[i] > 127, q = b[i] > 127; if (p && q) inter++; if (p || q) uni++; }
  return uni ? inter / uni : 0;
}

/* Fit the placement of the item currently loaded in `R`: three shifts and three rotations.
   `starts` is a list of initial rotations to try, for weapons whose pose is unknown. */
export function fitIconCamera(R, ref, { starts = [[0, 0, 0]], extra = {}, from = null } = {}) {
  const toFit = x => Object.assign({}, extra, { dc: [x[0], x[1], x[2]], rot: [x[3], x[4], x[5]] });
  const cost = x => { R.draw({ mode: 3, fit: toFit(x) }); return 1 - iou(R.read().data, ref.data); };
  let best = null;
  /* `from`: refine a placement that is already close (another body of the same weapon) */
  if (from) {
    best = nelderMead(cost, [...from.dc, ...from.rot], [1.5, 1.5, 1.5, 4, 4, 4]);
    for (const k of [0.4, 0.15]) { const again = nelderMead(cost, best.x, [3 * k, 3 * k, 3 * k, 8 * k, 8 * k, 8 * k]); if (again.f < best.f) best = again; }
  }
  for (const rot of starts) {
    let b = nelderMead(cost, [0, 0, 0, ...rot], [3, 3, 3, 8, 8, 8]);
    for (const k of [0.4, 0.15]) { const again = nelderMead(cost, b.x, [3 * k, 3 * k, 3 * k, 8 * k, 8 * k, 8 * k]); if (again.f < b.f) b = again; }
    if (!best || b.f < best.f) best = b;
  }
  const fit = toFit(best.x);
  fit.dc = fit.dc.map(v => +v.toFixed(3)); fit.rot = fit.rot.map(v => +v.toFixed(2));
  return { fit, iou: +(1 - best.f).toFixed(4) };
}
