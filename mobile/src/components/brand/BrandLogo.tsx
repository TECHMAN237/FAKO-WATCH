import React from 'react';
import { StyleSheet, Text, View, ViewStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { colors } from '@/theme';

interface LogoMarkProps {
  size?: number;
  color?: string;
}

/** The Fako Watch mark: a stylised twin-peak crater in volcanic orange. */
export function LogoMark({ size = 40, color = colors.primary }: LogoMarkProps) {
  return (
    <Svg width={size} height={size * 0.72} viewBox="0 0 100 72" fill="none">
      <Path d="M6 68 L38 12 L50 32 L62 12 L94 68 L78 68 L62 40 L50 60 L38 40 L22 68 Z" fill={color} />
      <Path d="M44 68 L50 58 L56 68 Z" fill={color} opacity={0.55} />
    </Svg>
  );
}

interface BrandLockupProps {
  size?: 'sm' | 'md' | 'lg';
  light?: boolean;
  style?: ViewStyle;
  orientation?: 'horizontal' | 'vertical';
}

/** Logo + wordmark, used in headers and auth screens. */
export function BrandLockup({ size = 'md', light = false, style, orientation = 'horizontal' }: BrandLockupProps) {
  const markSize = size === 'sm' ? 26 : size === 'md' ? 34 : 64;
  const fontSize = size === 'sm' ? 17 : size === 'md' ? 20 : 30;
  const textColor = light ? colors.white : colors.text;
  const vertical = orientation === 'vertical';
  return (
    <View style={[vertical ? styles.vertical : styles.horizontal, style]}>
      <LogoMark size={markSize} />
      <Text style={[styles.wordmark, { fontSize, color: textColor, marginLeft: vertical ? 0 : 8, marginTop: vertical ? 8 : 0 }]}>
        Fako Watch
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  horizontal: { flexDirection: 'row', alignItems: 'center' },
  vertical: { alignItems: 'center' },
  wordmark: { fontWeight: '800', letterSpacing: -0.3 },
});
