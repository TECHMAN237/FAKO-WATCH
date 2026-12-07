// validate_report: checks applied to every eyewitness report, whatever the channel (PRD FLT-03, mission §3).
// Pure function. The caller loads the context (zones, the reporter's recent reports) and stores the result.
// Every check is written as { ok, text } and the dashboard shows the list as it is.

import { haversineKm, round } from './geo.ts';
import { Shaking, SHAKING_TO_MMI } from './intensity.ts';

export interface ZoneRef { id: string; name: string; lat: number; lon: number; radiusKm: number }
export interface Check { ok: boolean; text: string }

export interface ValidationRules {
  duplicateWindowS: number;   // one report per reporter per window, across channels
  maxPerDay: number;          // per phone, 24 h
  maxSmsUssdPerHour: number;  // SMS + USSD per phone, 1 h
  futureToleranceS: number;   // feltAt at most this far in the future
  maxAgeS: number;            // feltAt at most this old at receipt
  clockSkewS: number;         // phone clock correction threshold
  gpsZoneMaxKm: number;       // GPS this far outside the chosen zone → mismatch
  regionCenter: { lat: number; lon: number };
  regionRadiusKm: number;
  gpsMismatchWeight: number;
}

export const DEFAULT_RULES: ValidationRules = {
  duplicateWindowS: 600, maxPerDay: 5, maxSmsUssdPerHour: 3, futureToleranceS: 300, maxAgeS: 72 * 3600,
  clockSkewS: 300, gpsZoneMaxKm: 5, regionCenter: { lat: 4.2, lon: 9.17 }, regionRadiusKm: 60, gpsMismatchWeight: 0.5,
};

export interface ReportDraft {
  channel: 'app' | 'web' | 'sms' | 'ussd';
  zoneId: string | null;
  lat: number | null; lon: number | null;
  feltAt: number;      // ms, as sent
  sentAt: number | null;
  receivedAt: number;
  shaking: Shaking;
  visibleSigns: string[];
}
export interface ReporterState { verified: boolean; trust: number; trustedObserver: boolean }
export interface RecentActivity {
  /** feltAt (ms) of this reporter's previous accepted reports, newest first. */
  previousFeltAt: number[];
  reportsLast24h: number;
  smsUssdLastHour: number;
}

export interface ValidationResult {
  status: 'pending' | 'review' | 'duplicate' | 'rejected';
  flags: string[];
  weight: number;
  checks: Check[];
  zoneId: string | null;
  lat: number | null; lon: number | null;
  locationSource: 'gps' | 'zone' | 'unknown';
  feltAt: number;
  mmi: number;
}

export function nearestZone(lat: number, lon: number, zones: ZoneRef[]): { zone: ZoneRef; km: number } | null {
  let best: { zone: ZoneRef; km: number } | null = null;
  for (const z of zones) {
    if (z.id === 'other') continue;
    const km = haversineKm(lat, lon, z.lat, z.lon);
    if (!best || km < best.km) best = { zone: z, km };
  }
  return best;
}

export function validateReport(r: ReportDraft, who: ReporterState, recent: RecentActivity, zones: ZoneRef[], rules: ValidationRules = DEFAULT_RULES): ValidationResult {
  const checks: Check[] = [];
  const flags: string[] = [];
  let weight = who.trustedObserver ? 1 : who.trust;
  let rejected = false, duplicate = false, review = false;

  // Identity
  if (who.verified) checks.push({ ok: true, text: r.channel === 'sms' || r.channel === 'ussd' ? 'Sender number given by the network.' : 'Reporter phone verified.' });
  else { checks.push({ ok: false, text: 'Reporter not verified: logged only.' }); flags.push('unverified'); rejected = true; }

  // Clock correction (COR-04)
  let feltAt = r.feltAt;
  if (r.sentAt !== null && (r.channel === 'app' || r.channel === 'web')) {
    const skew = r.sentAt - r.receivedAt;
    if (Math.abs(skew) > rules.clockSkewS * 1000) {
      feltAt = r.feltAt - skew;
      flags.push('clock_corrected');
      checks.push({ ok: true, text: `Phone clock ${Math.round(Math.abs(skew) / 60000)} min ${skew > 0 ? 'fast' : 'slow'}: felt time corrected.` });
    }
  }

  // Geocode: zone → coordinates; GPS checked against the chosen zone.
  const zone = r.zoneId ? zones.find((z) => z.id === r.zoneId) ?? null : null;
  let zoneId = zone?.id ?? null;
  let lat: number | null = null, lon: number | null = null;
  let locationSource: ValidationResult['locationSource'] = 'unknown';
  if (r.lat !== null && r.lon !== null) {
    lat = r.lat; lon = r.lon; locationSource = 'gps';
    const near = nearestZone(r.lat, r.lon, zones);
    if (zone && zone.id !== 'other') {
      const km = haversineKm(r.lat, r.lon, zone.lat, zone.lon);
      if (km > zone.radiusKm + rules.gpsZoneMaxKm && near && near.zone.id !== zone.id) {
        zoneId = near.zone.id; weight *= rules.gpsMismatchWeight; flags.push('gps_zone_mismatch'); review = true;
        checks.push({ ok: false, text: `GPS is ${round(km, 1)} km from ${zone.name}: zone taken from GPS (${near.zone.name}).` });
      } else checks.push({ ok: true, text: `GPS matches ${zone.name} (${round(km, 1)} km from its centre).` });
    } else if (near) {
      zoneId = near.zone.id;
      checks.push({ ok: true, text: `Zone from GPS: ${near.zone.name}.` });
    }
  } else if (zone && zone.id !== 'other') {
    lat = zone.lat; lon = zone.lon; locationSource = 'zone';
    checks.push({ ok: true, text: `Zone ${zone.name} geocoded to ${zone.lat.toFixed(3)}, ${zone.lon.toFixed(3)} (approximate centre).` });
  } else {
    flags.push('no_location'); rejected = true;
    checks.push({ ok: false, text: 'No zone and no GPS: place unknown, logged only.' });
  }

  // Region
  if (lat !== null && lon !== null) {
    const km = haversineKm(lat, lon, rules.regionCenter.lat, rules.regionCenter.lon);
    if (km > rules.regionRadiusKm) {
      flags.push('out_of_region'); rejected = true;
      checks.push({ ok: false, text: `Out of region: ${Math.round(km)} km from the centre (limit ${rules.regionRadiusKm} km).` });
    } else checks.push({ ok: true, text: `Inside the region (${Math.round(km)} km from the centre).` });
  }

  // Time plausibility
  if (feltAt > r.receivedAt + rules.futureToleranceS * 1000) {
    flags.push('late'); rejected = true;
    checks.push({ ok: false, text: 'Felt time is in the future.' });
  } else if (r.receivedAt - feltAt > rules.maxAgeS * 1000) {
    flags.push('late'); rejected = true;
    checks.push({ ok: false, text: `Felt more than ${Math.round(rules.maxAgeS / 3600)} h before it was received.` });
  } else checks.push({ ok: true, text: 'Felt time is plausible.' });

  // Rate limit (FLT-03)
  const overDay = recent.reportsLast24h >= rules.maxPerDay;
  const overHour = (r.channel === 'sms' || r.channel === 'ussd') && recent.smsUssdLastHour >= rules.maxSmsUssdPerHour;
  if (overDay || overHour) {
    flags.push('rate_limited'); rejected = true;
    checks.push({ ok: false, text: overHour ? `Rate limit: more than ${rules.maxSmsUssdPerHour} SMS/USSD reports in 1 h.` : `Rate limit: more than ${rules.maxPerDay} reports in 24 h.` });
  } else checks.push({ ok: true, text: `Rate limit OK (${recent.reportsLast24h + 1} of ${rules.maxPerDay} today).` });

  // Duplicate (one report per reporter per window, across channels)
  const dup = recent.previousFeltAt.find((t) => Math.abs(t - feltAt) <= rules.duplicateWindowS * 1000);
  if (dup !== undefined) {
    duplicate = true; flags.push('duplicate'); weight = 0;
    checks.push({ ok: false, text: `Duplicate: same reporter ${Math.round(Math.abs(dup - feltAt) / 60000)} min apart (window ${Math.round(rules.duplicateWindowS / 60)} min). Counted once.` });
  } else checks.push({ ok: true, text: 'First report from this reporter in the window.' });

  // Visible volcanic signs always go to an analyst.
  if (r.visibleSigns.length > 0) {
    review = true;
    checks.push({ ok: false, text: `Visible signs reported (${r.visibleSigns.join(', ').replace(/_/g, ' ')}): analyst review.` });
  }

  const status: ValidationResult['status'] = rejected ? 'rejected' : duplicate ? 'duplicate' : review ? 'review' : 'pending';
  return {
    status, flags, weight: rejected || duplicate ? 0 : round(Math.max(0, Math.min(1, weight)), 3), checks,
    zoneId, lat, lon, locationSource, feltAt, mmi: SHAKING_TO_MMI[r.shaking],
  };
}

/** Reputation (FLT-03): starts at 0.5, +0.05 per instrument match, −0.1 when an analyst rejects a crowd-only report, kept in [0.1, 1]. */
export function updateTrust(current: number, event: 'match' | 'analyst_reject', trustedObserver = false): number {
  if (trustedObserver) return 1;
  const next = event === 'match' ? current + 0.05 : current - 0.1;
  return round(Math.min(1, Math.max(0.1, next)), 3);
}
