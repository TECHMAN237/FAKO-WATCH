// Demo network and zones. The FKO sensors are a SYNTHETIC network for the demo (provenance "simulator");
// coordinates are plausible places around Mount Cameroon, not real instruments.
// The XB stations are real (Wiens & Nyblade 2005, doi:10.7914/SN/XB_2005) and are used for replay.
// Zone centres are approximate and must be checked against a map (PRD §11).

export interface NetSensor { code: string; type: 'station' | 'seismoscope'; name: string; lat: number; lon: number; elevationM: number; provenance: string }

export const FKO_SENSORS: NetSensor[] = [
  { code: 'FKO-ST01', type: 'station', name: 'Buea', lat: 4.1560, lon: 9.2350, elevationM: 950, provenance: 'simulator' },
  { code: 'FKO-ST02', type: 'station', name: 'Ekona', lat: 4.2300, lon: 9.3250, elevationM: 420, provenance: 'simulator' },
  { code: 'FKO-ST03', type: 'station', name: 'Idenau', lat: 4.2400, lon: 9.0250, elevationM: 60, provenance: 'simulator' },
  { code: 'FKO-ST04', type: 'station', name: 'Limbe', lat: 4.0300, lon: 9.1950, elevationM: 40, provenance: 'simulator' },
  { code: 'FKO-ST05', type: 'station', name: 'North flank', lat: 4.3200, lon: 9.1800, elevationM: 1200, provenance: 'simulator' },
  { code: 'FKO-SC01', type: 'seismoscope', name: 'Bokwango', lat: 4.1750, lon: 9.2280, elevationM: 1100, provenance: 'simulator' },
  { code: 'FKO-SC02', type: 'seismoscope', name: 'Mapanja', lat: 4.1180, lon: 9.1200, elevationM: 600, provenance: 'simulator' },
  { code: 'FKO-SC03', type: 'seismoscope', name: 'Muea', lat: 4.1350, lon: 9.3000, elevationM: 380, provenance: 'simulator' },
];

export interface NetZone { id: string; name: string; lat: number; lon: number; elevationM: number; band: 'high' | 'middle' | 'low' | 'unknown'; siteCorrection: number; radiusKm: number; ussdIndex: number; aliases: string[] }

export const ZONES: NetZone[] = [
  { id: 'buea', name: 'Buea', lat: 4.1530, lon: 9.2410, elevationM: 870, band: 'high', siteCorrection: 0, radiusKm: 3, ussdIndex: 1, aliases: ['BUEA TOWN', 'GREAT SOPPO', 'SOPPO'] },
  { id: 'molyko', name: 'Molyko', lat: 4.1480, lon: 9.2880, elevationM: 520, band: 'middle', siteCorrection: 0, radiusKm: 2, ussdIndex: 2, aliases: ['UB', 'CHECKPOINT'] },
  { id: 'muea', name: 'Muea', lat: 4.1250, lon: 9.3020, elevationM: 380, band: 'middle', siteCorrection: 0, radiusKm: 2.5, ussdIndex: 3, aliases: [] },
  { id: 'bokwango', name: 'Bokwango', lat: 4.1760, lon: 9.2300, elevationM: 1100, band: 'high', siteCorrection: 0, radiusKm: 2, ussdIndex: 4, aliases: ['BOKWAI'] },
  { id: 'limbe', name: 'Limbe', lat: 4.0170, lon: 9.2100, elevationM: 20, band: 'low', siteCorrection: 0, radiusKm: 4, ussdIndex: 5, aliases: ['VICTORIA'] },
  { id: 'tiko', name: 'Tiko', lat: 4.0750, lon: 9.3600, elevationM: 10, band: 'low', siteCorrection: 0, radiusKm: 3, ussdIndex: 6, aliases: [] },
  { id: 'mutengene', name: 'Mutengene', lat: 4.0910, lon: 9.3110, elevationM: 150, band: 'low', siteCorrection: 0, radiusKm: 2.5, ussdIndex: 7, aliases: [] },
  { id: 'ekona', name: 'Ekona', lat: 4.2240, lon: 9.3300, elevationM: 450, band: 'middle', siteCorrection: 0, radiusKm: 2.5, ussdIndex: 8, aliases: [] },
  { id: 'other', name: 'Other', lat: 4.2000, lon: 9.1700, elevationM: 0, band: 'unknown', siteCorrection: 0, radiusKm: 60, ussdIndex: 9, aliases: ['AUTRE'] },
];
