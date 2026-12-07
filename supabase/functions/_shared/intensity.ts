// Intensity on one scale: Modified Mercalli Intensity (MMI), PRD COR-04.
// All coefficients are borrowed defaults to be checked by a geophysicist (PRD §11).

export type Shaking = 'none' | 'light' | 'moderate' | 'strong' | 'severe';

/** Eyewitness answer → MMI (PRD COR-04). MMI VIII+ comes only from instruments or an analyst. */
export const SHAKING_TO_MMI: Record<Shaking, number> = { none: 1, light: 3, moderate: 4, strong: 6, severe: 7 };
export const SHAKING_INDEX: Record<Shaking, number> = { none: 0, light: 1, moderate: 2, strong: 3, severe: 4 };
export const SHAKING_BY_INDEX: Shaking[] = ['none', 'light', 'moderate', 'strong', 'severe'];

/** Worden et al. (2012): MMI from peak ground velocity (cm/s). */
export function mmiFromPgv(pgvCmS: number): number {
  const l = Math.log10(Math.max(pgvCmS, 1e-6));
  return clampMmi(l <= 0.53 ? 3.78 + 1.47 * l : 2.89 + 3.16 * l);
}

/** Worden et al. (2012): MMI from peak ground acceleration (cm/s²). */
export function mmiFromPga(pgaCmS2: number): number {
  const l = Math.log10(Math.max(pgaCmS2, 1e-6));
  return clampMmi(l <= 1.57 ? 1.78 + 1.55 * l : -1.6 + 3.7 * l);
}

/** Placeholder table for seismoscope peak displacement (PRD COR-04). */
export function mmiFromDisplacementMm(mm: number): number {
  if (mm < 0.5) return 3;
  if (mm < 2) return 4;
  if (mm < 5) return 5;
  if (mm < 10) return 6;
  return 7;
}

/**
 * Distance attenuation used for the expected intensity at a place (PRD COR-03):
 *   MMI(R) = MMI_ref − log2(R / R_ref) + siteCorrection
 * i.e. one MMI unit less for each doubling of the hypocentral distance R, starting from a
 * reference instrument (MMI_ref measured at hypocentral distance R_ref).
 */
export function attenuate(refMmi: number, refDistanceKm: number, distanceKm: number, siteCorrection = 0): number {
  const r0 = Math.max(refDistanceKm, 0.5);
  const r = Math.max(distanceKm, 0.5);
  return clampMmi(refMmi - Math.log2(r / r0) + siteCorrection);
}

/** MMI → the closest eyewitness answer (used as the "expected level" of a report). */
export function mmiToShakingIndex(mmi: number): number {
  if (mmi < 2) return 0;
  if (mmi < 3.5) return 1;
  if (mmi < 5) return 2;
  if (mmi < 6.5) return 3;
  return 4;
}

export function clampMmi(x: number): number {
  return Math.min(12, Math.max(1, x));
}

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
export function roman(mmi: number): string {
  return ROMAN[Math.min(12, Math.max(1, Math.round(mmi)))];
}
