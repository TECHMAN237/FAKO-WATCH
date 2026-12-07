import React from 'react';
import { StyleSheet, Text, View, ViewStyle } from 'react-native';
import { colors, radius } from '@/theme';

interface BadgeProps {
  label: string;
  tone?: 'orange' | 'green' | 'neutral' | 'red';
  icon?: React.ReactNode;
  style?: ViewStyle;
}

const TONES = {
  orange: { bg: colors.primarySoft, fg: colors.primaryDeep },
  green: { bg: colors.successSoft, fg: colors.success },
  neutral: { bg: '#F1EDE7', fg: colors.textSecondary },
  red: { bg: colors.dangerSoft, fg: colors.danger },
} as const;

export function Badge({ label, tone = 'orange', icon, style }: BadgeProps) {
  const t = TONES[tone];
  return (
    <View style={[styles.base, { backgroundColor: t.bg }, style]}>
      {icon}
      <Text style={[styles.label, { color: t.fg }, icon ? styles.withIcon : null]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  base: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, paddingVertical: 5, borderRadius: radius.pill, alignSelf: 'flex-start' },
  label: { fontSize: 12, fontWeight: '700' },
  withIcon: { marginLeft: 5 },
});
