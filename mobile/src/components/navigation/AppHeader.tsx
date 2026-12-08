import { ChevronLeft } from 'lucide-react-native';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import React from 'react';
import { Pressable, StyleSheet, Text, View, ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { IconButton } from '@/components/ui/IconButton';
import { ProfileAvatarButton } from '@/components/navigation/ProfileAvatarButton';
import { colors } from '@/theme';

const LOGO_ICON = require('../../../assets/fakowatch-icon.png');
const LOGO_ASPECT = 476 / 242;
const SIDE_WIDTH = 72;

interface AppHeaderProps {
  title?: string;
  left?: React.ReactNode;
  right?: React.ReactNode;
  showBack?: boolean;
  onBack?: () => void;
  backFallbackHref?: string;
  showLogo?: boolean;
  showProfile?: boolean;
  transparent?: boolean;
  style?: ViewStyle;
}

/** Shared in-app brand header. */
export function AppHeader({
  left,
  right,
  showBack = false,
  onBack,
  backFallbackHref,
  showLogo = true,
  showProfile = true,
  transparent = false,
  style,
}: AppHeaderProps) {
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const handleBack = () => {
    if (onBack) return onBack();
    if (router.canGoBack()) router.back();
    else if (backFallbackHref) router.replace(backFallbackHref as never);
  };

  const leftContent = left ?? (showBack ? (
    <IconButton
      accessibilityLabel="Go back"
      onPress={handleBack}
      variant={transparent ? 'light' : 'plain'}
      icon={<ChevronLeft size={26} color={colors.text} />}
    />
  ) : showLogo ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Go to Home"
      onPress={() => router.navigate('/(tabs)/(home)')}
      hitSlop={8}
    >
      <Image
        source={LOGO_ICON}
        style={styles.logo}
        contentFit="contain"
        accessibilityLabel="Fako Watch logo"
      />
    </Pressable>
  ) : null);

  return (
    <View style={[styles.container, { paddingTop: insets.top }, transparent && styles.transparent, style]}>
      <View style={styles.row}>
        <View style={[styles.side, styles.sideLeft]}>{leftContent}</View>
        <View style={styles.center}>
          <Text style={styles.title} numberOfLines={1} accessibilityRole="header">
            Fako Watch
          </Text>
        </View>
        <View style={[styles.side, styles.sideRight]}>{right ?? (showProfile ? <ProfileAvatarButton /> : null)}</View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: colors.background,
    paddingHorizontal: 20,
  },
  transparent: { backgroundColor: 'transparent' },
  row: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
  },
  side: {
    width: SIDE_WIDTH,
    minWidth: SIDE_WIDTH,
    justifyContent: 'center',
  },
  sideLeft: { alignItems: 'flex-start' },
  sideRight: { alignItems: 'flex-end' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  logo: { height: 30, width: Math.round(30 * LOGO_ASPECT) },
  title: {
    fontSize: 20,
    fontWeight: '700',
    color: '#1B1A17',
    textAlign: 'center',
  },
});
