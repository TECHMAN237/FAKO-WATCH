import React, { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { colors, radius, spacing, typography } from '@/theme';

interface ReportProgressProps {
  step: 1 | 2 | 3;
  total?: number;
}

export function ReportProgress({ step, total = 3 }: ReportProgressProps) {
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.value = withTiming(step / total, { duration: 450 });
  }, [step, total, progress]);
  const fill = useAnimatedStyle(() => ({ width: `${progress.value * 100}%` }));

  return (
    <View style={styles.row} accessibilityRole="progressbar" accessibilityValue={{ now: step, min: 1, max: total }}>
      <View style={styles.track}>
        <Animated.View style={[styles.fill, fill]} />
      </View>
      <Text style={styles.label}>
        Step {step} of {total}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', marginBottom: spacing.xl },
  track: { flex: 1, height: 6, borderRadius: radius.pill, backgroundColor: '#EEE6DC', overflow: 'hidden' },
  fill: { height: '100%', backgroundColor: colors.primary, borderRadius: radius.pill },
  label: { ...typography.caption, color: colors.text, marginLeft: spacing.md },
});
