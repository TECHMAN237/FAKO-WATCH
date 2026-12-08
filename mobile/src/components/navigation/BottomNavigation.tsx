import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { House, MessageSquare } from 'lucide-react-native';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TAB_BAR_BOTTOM_MARGIN, TAB_BAR_CLEARANCE, TAB_BAR_HEIGHT } from '@/theme';
import { useContent } from '@/store/ContentProvider';

type TabMeta = { label: string; renderIcon: (color: string) => React.ReactNode };

const TAB_META: Record<string, TabMeta> = {
  '(home)': { label: 'Home', renderIcon: (color) => <House size={22} color={color} strokeWidth={2} /> },
  messages: { label: 'Messages', renderIcon: (color) => <MessageSquare size={22} color={color} strokeWidth={2} /> },
  report: { label: 'Report', renderIcon: (color) => <MaterialIcons name="edit-note" size={26} color={color} /> },
};

/** Floating pill tab bar: Home, Messages, Report. */
export function BottomNavigation({ state, emitter, navigateToTab }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const { unreadCount } = useContent();

  return (
    <View pointerEvents="box-none" style={[styles.wrapper, { paddingBottom: insets.bottom + TAB_BAR_BOTTOM_MARGIN }]}>
      <View style={styles.bar}>
        {state.routes.map((route, index) => {
          const meta = TAB_META[route.name];
          if (!meta) return null;
          const focused = state.index === index;
          const color = focused ? '#7A2E12' : '#2B2320';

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
              accessibilityLabel={meta.label}
              onPress={onPress}
              style={({ pressed }) => [styles.item, focused && styles.itemActive, pressed && !focused && styles.itemPressed]}
            >
              <View>
                {meta.renderIcon(color)}
                {route.name === 'messages' && unreadCount > 0 ? (
                  <View style={styles.badge}>
                    <Text style={styles.badgeText}>{unreadCount > 9 ? '9+' : unreadCount}</Text>
                  </View>
                ) : null}
              </View>
              <Text style={[styles.label, focused && styles.labelActive]}>{meta.label}</Text>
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
    paddingHorizontal: 20,
    backgroundColor: 'transparent',
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    height: TAB_BAR_HEIGHT,
    backgroundColor: '#FFFFFF',
    borderRadius: 28,
    borderWidth: 1,
    borderColor: '#EFE6DD',
    paddingHorizontal: 8,
    shadowColor: '#000000',
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  item: {
    flex: 1,
    height: TAB_BAR_HEIGHT - 12,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  itemActive: { backgroundColor: '#FDE6DC' },
  itemPressed: { opacity: 0.75 },
  label: { fontSize: 12, fontWeight: '600', color: '#2B2320' },
  labelActive: { color: '#7A2E12', fontWeight: '600' },
  badge: {
    position: 'absolute',
    top: -5,
    right: -9,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 3,
    backgroundColor: '#F15A0A',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
  },
  badgeText: { color: '#FFFFFF', fontSize: 9, fontWeight: '800' },
});
