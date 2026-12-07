import React from 'react';
import { Pressable, StyleSheet, Text, ViewStyle } from 'react-native';
import { colors, radius, spacing } from '@/theme';

interface ChipProps {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  icon?: React.ReactNode;
  size?: 'sm' | 'md';
  style?: ViewStyle;
}

export function Chip({ label, selected = false, onPress, icon, size = 'md', style }: ChipProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      disabled={!onPress}
      style={({ pressed }) => [
        styles.base,
        size === 'sm' && styles.sm,
        selected ? styles.selected : styles.idle,
        pressed && styles.pressed,
        style,
      ]}
    >
      {icon}
      <Text style={[styles.label, size === 'sm' && styles.labelSm, selected ? styles.labelSelected : styles.labelIdle, icon ? styles.labelWithIcon : null]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: 11,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  sm: { paddingHorizontal: 14, paddingVertical: 8 },
  idle: { backgroundColor: colors.card, borderColor: colors.border },
  selected: { backgroundColor: colors.primary, borderColor: colors.primary },
  pressed: { opacity: 0.85 },
  label: { fontSize: 14, fontWeight: '600' },
  labelSm: { fontSize: 13 },
  labelIdle: { color: colors.text },
  labelSelected: { color: colors.white },
  labelWithIcon: { marginLeft: 6 },
});
