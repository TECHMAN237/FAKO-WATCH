// Epicentre location by grid search (COR-02, mission §4 locate_epicenter).
//
// For every grid node (lat, lon, depth) the predicted travel times are
//   tP = R / Vp,  tS = R / Vs,  R = hypocentral distance to the station.
// The origin time that best fits the picks at that node is the mean of (tObs - tPred)
// over all P and S picks (least squares). The node with the smallest RMS residual wins.
// Search: coarse pass over the whole box (5 x step), then a fine pass at `stepDeg` around the best node.
// Uncertainty radius: the location is re-run `runs` times with Gaussian pick noise of `pickSigmaS`;
// the radius is the 90th percentile distance to the best solution, at least `minRadiusKm` (PRD COR-02).

import { gaussian, haversineKm, hypocentralKm, mulberry32, percentile } from './geo.ts';

export interface LocPick {
  lat: number;
  lon: number;
  elevationM: number;
  /** P arrival, seconds (any common reference). */
  p: number;
  /** S arrival, seconds, or null. */
  s: number | null;
}

export interface VelocityModel { vpKmS: number; vsKmS: number }

export interface GridBox {
  minLat: number; maxLat: number; minLon: number; maxLon: number;
  stepDeg: number; maxDepthKm: number; depthStepKm: number;
}

export interface LocateOptions {
  model: VelocityModel;
  grid: GridBox;
  /** Fix the depth (km). Used with exactly 3 stations (PRD COR-02). */
  fixedDepthKm?: number | null;
}

export interface Solution {
  lat: number;
  lon: number;
  depthKm: number;
  /** Origin time, same reference as the picks. */
  originTime: number;
  rmsS: number;
  residuals: { p: number; s: number | null }[];
}

export function evaluateNode(lat: number, lon: number, depthKm: number, picks: LocPick[], model: VelocityModel): Solution {
  let sum = 0, n = 0;
  const tp: number[] = [], ts: number[] = [];
  for (const k of picks) {
    const r = hypocentralKm(lat, lon, depthKm, k.lat, k.lon, k.elevationM);
    tp.push(r / model.vpKmS);
    ts.push(r / model.vsKmS);
  }
  picks.forEach((k, i) => {
    sum += k.p - tp[i]; n++;
    if (k.s !== null) { sum += k.s - ts[i]; n++; }
  });
  const t0 = sum / n;
  let sq = 0;
  const residuals = picks.map((k, i) => {
    const rp = k.p - (t0 + tp[i]);
    const rs = k.s !== null ? k.s - (t0 + ts[i]) : null;
    sq += rp * rp + (rs !== null ? rs * rs : 0);
    return { p: rp, s: rs };
  });
  return { lat, lon, depthKm, originTime: t0, rmsS: Math.sqrt(sq / n), residuals };
}

function depthsFor(opts: LocateOptions, around?: number): number[] {
  if (opts.fixedDepthKm !== null && opts.fixedDepthKm !== undefined) return [opts.fixedDepthKm];
  const out: number[] = [];
  const lo = around === undefined ? 0 : Math.max(0, around - 2 * opts.grid.depthStepKm);
  const hi = around === undefined ? opts.grid.maxDepthKm : Math.min(opts.grid.maxDepthKm, around + 2 * opts.grid.depthStepKm);
  for (let d = lo; d <= hi + 1e-9; d += opts.grid.depthStepKm) out.push(Math.round(d * 1000) / 1000);
  return out;
}

function search(picks: LocPick[], opts: LocateOptions, latMin: number, latMax: number, lonMin: number, lonMax: number, step: number, depths: number[]): Solution {
  let best: Solution | null = null;
  for (let lat = latMin; lat <= latMax + 1e-9; lat += step) {
    for (let lon = lonMin; lon <= lonMax + 1e-9; lon += step) {
      for (const d of depths) {
        const sol = evaluateNode(lat, lon, d, picks, opts.model);
        if (best === null || sol.rmsS < best.rmsS) best = sol;
      }
    }
  }
  return best!;
}

/** Best location for the picks. Needs at least 3 picks. */
export function locate(picks: LocPick[], opts: LocateOptions): Solution {
  if (picks.length < 3) throw new Error('locate needs at least 3 stations');
  const g = opts.grid;
  const coarse = g.stepDeg * 5;
  const c = search(picks, opts, g.minLat, g.maxLat, g.minLon, g.maxLon, coarse, depthsFor(opts));
  const clampLat = (x: number) => Math.min(g.maxLat, Math.max(g.minLat, x));
  const clampLon = (x: number) => Math.min(g.maxLon, Math.max(g.minLon, x));
  const fine = search(
    picks, opts,
    clampLat(c.lat - coarse), clampLat(c.lat + coarse),
    clampLon(c.lon - coarse), clampLon(c.lon + coarse),
    g.stepDeg, depthsFor(opts, c.depthKm),
  );
  return {
    ...fine,
    lat: Math.round(fine.lat * 1e5) / 1e5,
    lon: Math.round(fine.lon * 1e5) / 1e5,
  };
}

/** 90th-percentile scatter of noisy re-locations around the best solution (km), deterministic for a seed. */
export function uncertaintyRadiusKm(
  picks: LocPick[], opts: LocateOptions, best: Solution,
  params: { runs: number; pickSigmaS: number; minRadiusKm: number; seed: number },
): number {
  const rng = mulberry32(params.seed);
  const dists: number[] = [];
  for (let i = 0; i < params.runs; i++) {
    const noisy = picks.map((k) => ({
      ...k,
      p: k.p + gaussian(rng) * params.pickSigmaS,
      s: k.s === null ? null : k.s + gaussian(rng) * params.pickSigmaS,
    }));
    const sol = locate(noisy, opts);
    dists.push(haversineKm(best.lat, best.lon, sol.lat, sol.lon));
  }
  return Math.max(params.minRadiusKm, Math.round(percentile(dists, 90) * 10) / 10);
}
