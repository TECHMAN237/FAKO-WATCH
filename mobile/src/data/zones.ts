import { Zone, ZoneId } from '@/types/models';

export const ZONES: Zone[] = [
  { id: 'buea', name: 'Buea' },
  { id: 'molyko', name: 'Molyko' },
  { id: 'muea', name: 'Muea' },
  { id: 'bokwango', name: 'Bokwango' },
  { id: 'limbe', name: 'Limbe' },
  { id: 'tiko', name: 'Tiko' },
  { id: 'mutengene', name: 'Mutengene' },
  { id: 'ekona', name: 'Ekona' },
  { id: 'other', name: 'Other' },
];

const zoneById = new Map(ZONES.map((z) => [z.id, z] as const));

export function zoneName(id: ZoneId): string {
  return zoneById.get(id)?.name ?? 'Unknown';
}

export function zoneNames(ids: ZoneId[]): string {
  return ids.map(zoneName).join(', ');
}
