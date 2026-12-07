import { ChevronLeft } from 'lucide-react-native';
import { useRouter } from 'expo-router';
import React from 'react';
import { StyleSheet, Text, View, ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, spacing, typography } from '@/theme';
import { IconButton } from '@/components/ui/IconButton';

interface AppHeaderProps {
  title?: string;
  /** Custom left slot replaces the back button. */
  left?: React.ReactNode;
  right?: React.ReactNode;
  showBack?: boolean;
  onBack?: () => void;
  /** Fallback route when there is nothing to go back to. */
  backFallbackHref?: string;
  transparent?: boolean;
  style?: ViewStyle;
}

/** Reusable top bar with safe-area handling. Used on every screen instead of the native header. */
export function AppHeader({ title, left, right, showBack = false, onBack, backFallbackHref, transparent = false, style }: AppHeaderProps) {
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const handleBack = () => {
    if (onBack) return onBack();
    if (router.canGoBack()) router.back();
    else if (backFallbackHref) router.replace(backFallbackHref as never);
  };

  return (
    <View style={[styles.container, { paddingTop: insets.top + spacing.sm }, transparent && styles.transparent, style]}>
      <View style={styles.side}>
        {left ?? (showBack ? (
          <IconButton
            accessibilityLabel="Go back"
            onPress={handleBack}
            variant={transparent ? 'light' : 'plain'}
            icon={<ChevronLeft size={26} color={colors.text} />}
          />
        ) : null)}
      </View>
      {title ? (
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
      ) : (
        <View style={styles.spacer} />
      )}
      <View style={[styles.side, styles.sideRight]}>{right}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
    backgroundColor: colors.background,
  },
  transparent: { backgroundColor: 'transparent' },
  side: { width: 48, alignItems: 'flex-start', justifyContent: 'center' },
  sideRight: { alignItems: 'flex-end' },
  title: { ...typography.h3, flex: 1, textAlign: 'left', marginLeft: 2 },
  spacer: { flex: 1 },
});
