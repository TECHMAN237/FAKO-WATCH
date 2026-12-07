import React from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, ScrollViewProps, StyleSheet, View, ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, spacing, TAB_BAR_CLEARANCE } from '@/theme';

interface ScreenProps extends ScrollViewProps {
  children: React.ReactNode;
  /** Adds bottom padding so content clears the floating tab bar. */
  withTabBar?: boolean;
  /** Use a plain View instead of a ScrollView. */
  scroll?: boolean;
  /** Apply top safe-area padding (use when there is no navigation header). */
  topInset?: boolean;
  contentStyle?: ViewStyle;
  /** Sticky footer rendered outside the scroll area. */
  footer?: React.ReactNode;
  keyboardAvoiding?: boolean;
}

export function Screen({
  children,
  withTabBar = false,
  scroll = true,
  topInset = false,
  contentStyle,
  footer,
  keyboardAvoiding = false,
  ...rest
}: ScreenProps) {
  const insets = useSafeAreaInsets();
  const bottomPad = withTabBar ? TAB_BAR_CLEARANCE + insets.bottom : Math.max(insets.bottom, spacing.lg);
  const topPad = topInset ? insets.top + spacing.sm : 0;

  const body = scroll ? (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={[styles.content, { paddingBottom: bottomPad, paddingTop: topPad }, contentStyle]}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      {...rest}
    >
      {children}
    </ScrollView>
  ) : (
    <View style={[styles.content, styles.scroll, { paddingBottom: bottomPad, paddingTop: topPad }, contentStyle]}>{children}</View>
  );

  const inner = (
    <View style={styles.root}>
      {body}
      {footer ? (
        <View style={[styles.footer, { paddingBottom: withTabBar ? TAB_BAR_CLEARANCE + insets.bottom : insets.bottom + spacing.md }]}>{footer}</View>
      ) : null}
    </View>
  );

  if (!keyboardAvoiding) return inner;
  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {inner}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  scroll: { flex: 1 },
  content: { paddingHorizontal: spacing.xl },
  footer: { paddingHorizontal: spacing.xl, paddingTop: spacing.md, backgroundColor: colors.background },
});
