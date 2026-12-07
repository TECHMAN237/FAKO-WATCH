import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from '@/theme';
import { useAuth } from '@/store/AuthProvider';

interface AvatarProps {
  uri?: string;
  name?: string;
  size?: number;
}

export function initialsOf(name?: string): string {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/).slice(0, 2);
  return parts.map((p) => p[0]?.toUpperCase() ?? '').join('') || '?';
}

/** Circular avatar with initials fallback. */
export function Avatar({ uri, name, size = 40 }: AvatarProps) {
  const style = { width: size, height: size, borderRadius: size / 2 };
  if (uri) {
    return <Image source={{ uri }} style={[styles.image, style]} contentFit="cover" transition={150} accessibilityLabel={name ?? 'Profile photo'} />;
  }
  return (
    <View style={[styles.fallback, style]}>
      <Text style={[styles.initials, { fontSize: size * 0.38 }]}>{initialsOf(name)}</Text>
    </View>
  );
}

/** Small circular profile photo in the Home header. Navigates to My Profile. */
export function ProfileAvatarButton() {
  const router = useRouter();
  const { user } = useAuth();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Open my profile"
      hitSlop={8}
      onPress={() => router.push('/(tabs)/(home)/profile')}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}
    >
      <Avatar uri={user?.photoUri} name={user?.fullName} size={38} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { borderRadius: 999, borderWidth: 2, borderColor: colors.card, backgroundColor: colors.card },
  pressed: { opacity: 0.8 },
  image: { backgroundColor: colors.border },
  fallback: { backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  initials: { color: colors.white, fontWeight: '800' },
});
