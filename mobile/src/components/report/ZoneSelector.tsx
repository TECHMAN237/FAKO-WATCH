import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Chip } from '@/components/ui/Chip';
import { ZONES } from '@/data/zones';
import { ZoneId } from '@/types/models';

interface ZoneSelectorProps {
  value: ZoneId | null;
  onChange: (zone: ZoneId) => void;
}

export function ZoneSelector({ value, onChange }: ZoneSelectorProps) {
  return (
    <View style={styles.wrap} accessibilityRole="radiogroup">
      {ZONES.map((zone) => (
        <Chip key={zone.id} label={zone.name} selected={value === zone.id} onPress={() => onChange(zone.id)} style={styles.chip} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -4 },
  chip: { margin: 4 },
});
