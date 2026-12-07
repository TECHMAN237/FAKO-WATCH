import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { Bell, House, PencilLine } from 'lucide-react-native';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, radius, shadows, spacing, TAB_BAR_BOTTOM_MARGIN, TAB_BAR_HEIGHT } from '@/theme';
import { useContent } from '@/store/ContentProvider';

type IconComponent = typeof House;

const TAB_META: Record<string, { label: string; Icon: IconComponent }> = {
  '(home)': { label: 'Home', Icon: House },
  report: { label: 'Report', Icon: PencilLine },
  notifications: { label: 'Notifications', Icon: Bell },
};

/**
 * Floating pill-shaped bottom navigation (three items: Home, Report, Notifications).
 * The active item sits inside a soft orange rounded pill with deep-orange icon and label.
 */
export function BottomNavigation({ state, emitter, navigateToTab }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const { unreadCount } = useContent();

  return (
    <View pointerEvents="box-none" style={[styles.wrapper, { paddingBottom: Math.max(insets.bottom, 8) + TAB_BAR_BOTTOM_MARGIN }]}>
      <View style={[styles.bar, shadows.floating]}>
        {state.routes.map((route, index) => {
          const meta = TAB_META[route.name];
          if (!meta) return null;
          const focused = state.index === index;
          const { Icon, label } = meta;

          const onPress = () => {
            const event = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
            if (!focused && !event.defaultPrevented) {
              navigateToTab(route.key);
            }
          };

          return (
            <Pressable
              key={route.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: focused }}
              accessibilityLabel={label}
              onPress={onPress}
              style={({ pressed }) => [styles.item, focused && styles.itemActive, pressed && !focused && styles.itemPressed]}
            >
              <View>
                <Icon size={22} color={focused ? colors.primaryDark : colors.text} strokeWidth={focused ? 2.4 : 2} />
                {route.name === 'notifications' && unreadCount > 0 ? (
                  <View style={styles.badge}>
                    <Text style={styles.badgeText}>{unreadCount > 9 ? '9+' : unreadCount}</Text>
                  </View>
                ) : null}
              </View>
              <Text style={[styles.label, focused && styles.labelActive]}>{label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: spacing.lg,
    backgroundColor: 'transparent',
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    height: TAB_BAR_HEIGHT,
    backgroundColor: colors.card,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 6,
  },
  item: {
    flex: 1,
    height: TAB_BAR_HEIGHT - 12,
    borderRadius: radius.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  itemActive: { backgroundColor: colors.primarySoft },
  itemPressed: { backgroundColor: '#F6F1EB' },
  label: { fontSize: 11.5, fontWeight: '600', color: colors.text, marginTop: 4 },
  labelActive: { color: colors.primaryDark, fontWeight: '700' },
  badge: {
    position: 'absolute',
    top: -5,
    right: -9,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 3,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: colors.card,
  },
  badgeText: { color: colors.white, fontSize: 9, fontWeight: '800' },
});
