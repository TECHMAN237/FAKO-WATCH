import { Image } from 'expo-image';
import React from 'react';
import { StyleSheet, View, ViewStyle } from 'react-native';

const LOGO = require('../../../assets/fakowatch-icon.png');
const LOGO_ASPECT = 476 / 242;

interface LogoMarkProps {
  size?: number;
  color?: string;
}

/** Fako Watch logo mark. */
export function LogoMark({ size = 40, color }: LogoMarkProps) {
  return (
    <Image
      source={LOGO}
      style={{ height: size, width: Math.round(size * LOGO_ASPECT) }}
      contentFit="contain"
      tintColor={color}
      accessibilityLabel="Fako Watch logo"
    />
  );
}

interface BrandLockupProps {
  height?: number;
  style?: ViewStyle;
}

/** Official Fako Watch logo image. */
export function BrandLockup({ height = 36, style }: BrandLockupProps) {
  return (
    <View style={[styles.lockup, style]}>
      <Image
        source={LOGO}
        style={{ height, width: Math.round(height * LOGO_ASPECT) }}
        contentFit="contain"
        accessibilityLabel="Fako Watch"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  lockup: { flexShrink: 0, justifyContent: 'center' },
});
