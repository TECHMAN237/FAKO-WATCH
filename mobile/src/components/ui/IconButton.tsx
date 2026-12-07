import React from 'react';
import { Pressable, StyleSheet, ViewStyle } from 'react-native';
import { colors } from '@/theme';

interface IconButtonProps {
  icon: React.ReactNode;
  onPress: () => void;
  accessibilityLabel: string;
  variant?: 'plain' | 'filled' | 'light';
  size?: number;
  style?: ViewStyle;
}

export function IconButton({ icon, onPress, accessibilityLabel, variant = 'plain', size = 40, style }: IconButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => [
        styles.base,
        { width: size, height: size, borderRadius: size / 2 },
        variant === 'filled' && styles.filled,
        variant === 'light' && styles.light,
        pressed && styles.pressed,
        style,
      ]}
    >
      {icon}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: { alignItems: 'center', justifyContent: 'center' },
  filled: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  light: { backgroundColor: 'rgba(255,255,255,0.85)' },
  pressed: { opacity: 0.7 },
});
