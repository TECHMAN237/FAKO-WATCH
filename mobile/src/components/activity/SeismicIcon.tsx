import React from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { colors } from '@/theme';

interface SeismicIconProps {
  size?: number;
  color?: string;
  /** Wraps the icon in a soft orange circle. */
  framed?: boolean;
  frameColor?: string;
}

/** A seismogram-style trace icon used for activity notifications. */
export function SeismicIcon({ size = 22, color = colors.primary, framed = false, frameColor = colors.primarySoft }: SeismicIconProps) {
  const icon = (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M2 12h3l2-5 3 10 3-14 3 14 2-6 2 1h2"
        stroke={color}
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
  if (!framed) return icon;
  const frame = size * 2;
  return <View style={[styles.frame, { width: frame, height: frame, borderRadius: frame / 2, backgroundColor: frameColor }]}>{icon}</View>;
}

const styles = StyleSheet.create({
  frame: { alignItems: 'center', justifyContent: 'center' },
});
