// Synthetic arrivals and intensities from the velocity model (PRD DEMO-01). Used by unit tests and the demo
// scripts. Everything produced here must be stored with provenance "simulator" and never labelled as real.

import { gaussian, hypocentralKm, mulberry32 } from './geo.ts';
import { mmiToShakingIndex } from './intensity.ts';

export interface SynthEvent { lat: number; lon: number; depthKm: number; originMs: number; /** PGV (cm/s) at 10 km hypocentral distance. */ pgvAt10Km: number }
export interface SynthSite { lat: number; lon: number; elevationM: number }

export function synthPicks(ev: SynthEvent, site: SynthSite, opts: { vp?: number; vs?: number; sigmaS?: number; seed?: number; withS?: boolean } = {}) {
  const vp = opts.vp ?? 6.0, vs = opts.vs ?? 3.47;
  const rng = mulberry32(opts.seed ?? 1);
  const noise = () => (opts.sigmaS ? gaussian(rng) * opts.sigmaS : 0);
  const r = hypocentralKm(ev.lat, ev.lon, ev.depthKm, site.lat, site.lon, site.elevationM);
  const pArrival = ev.originMs + (r / vp + noise()) * 1000;
  const sArrival = opts.withS === false ? null : ev.originMs + (r / vs + noise()) * 1000;
  // Amplitude falls as 1/R (body waves) for the demo; PGV in cm/s.
  const pgv = ev.pgvAt10Km * (10 / Math.max(r, 1));
  return { distanceKm: r, pArrival: Math.round(pArrival), sArrival: sArrival === null ? null : Math.round(sArrival), pgvCmS: Math.round(pgv * 1000) / 1000 };
}

/** Seismoscope peak displacement (mm) for the demo, decreasing with distance. */
export function synthDisplacementMm(ev: SynthEvent, site: SynthSite): number {
  const r = hypocentralKm(ev.lat, ev.lon, ev.depthKm, site.lat, site.lon, site.elevationM);
  return Math.round(ev.pgvAt10Km * 0.8 * (10 / Math.max(r, 1)) ** 1.5 * 100) / 100;
}

/** Expected eyewitness answer index (0–4) at a site for the demo, from the same attenuation as fusion. */
export function synthShakingIndex(expectedMmi: number): number { return mmiToShakingIndex(expectedMmi); }
