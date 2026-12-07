import { Platform, TextStyle, ViewStyle } from 'react-native';

export const colors = {
  primary: '#F15A0A',
  primaryDeep: '#D94308',
  primaryDark: '#B23A0A',
  primarySoft: '#FDE9DD',
  primarySofter: '#FEF3EC',
  background: '#FAF7F2',
  card: '#FFFFFF',
  text: '#171717',
  textSecondary: '#77716B',
  textMuted: '#A39C94',
  border: '#EAE4DC',
  borderStrong: '#DCD4CA',
  success: '#2E9E5B',
  successSoft: '#E6F5EC',
  warning: '#E0A106',
  danger: '#C8372D',
  dangerSoft: '#FBE9E7',
  overlay: 'rgba(0,0,0,0.45)',
  white: '#FFFFFF',
  black: '#000000',
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
  huge: 40,
} as const;

export const radius = {
  sm: 10,
  md: 14,
  lg: 18,
  xl: 24,
  pill: 999,
} as const;

const fontFamily = Platform.select({ ios: 'System', android: 'sans-serif', default: 'System' });

export const typography = {
  display: { fontFamily, fontSize: 32, fontWeight: '800', lineHeight: 38, color: colors.text } as TextStyle,
  h1: { fontFamily, fontSize: 26, fontWeight: '800', lineHeight: 32, color: colors.text } as TextStyle,
  h2: { fontFamily, fontSize: 22, fontWeight: '700', lineHeight: 28, color: colors.text } as TextStyle,
  h3: { fontFamily, fontSize: 18, fontWeight: '700', lineHeight: 24, color: colors.text } as TextStyle,
  title: { fontFamily, fontSize: 16, fontWeight: '700', lineHeight: 22, color: colors.text } as TextStyle,
  body: { fontFamily, fontSize: 15, fontWeight: '400', lineHeight: 22, color: colors.text } as TextStyle,
  bodySecondary: { fontFamily, fontSize: 15, fontWeight: '400', lineHeight: 22, color: colors.textSecondary } as TextStyle,
  label: { fontFamily, fontSize: 13, fontWeight: '600', lineHeight: 18, color: colors.text } as TextStyle,
  caption: { fontFamily, fontSize: 12, fontWeight: '500', lineHeight: 16, color: colors.textSecondary } as TextStyle,
  button: { fontFamily, fontSize: 16, fontWeight: '700', lineHeight: 20 } as TextStyle,
} as const;

export const shadows = {
  card: Platform.select<ViewStyle>({
    ios: { shadowColor: '#2B1A0E', shadowOpacity: 0.06, shadowRadius: 12, shadowOffset: { width: 0, height: 4 } },
    android: { elevation: 2 },
    default: {},
  }) as ViewStyle,
  floating: Platform.select<ViewStyle>({
    ios: { shadowColor: '#2B1A0E', shadowOpacity: 0.14, shadowRadius: 22, shadowOffset: { width: 0, height: 10 } },
    android: { elevation: 10 },
    default: {},
  }) as ViewStyle,
  button: Platform.select<ViewStyle>({
    ios: { shadowColor: colors.primaryDeep, shadowOpacity: 0.25, shadowRadius: 12, shadowOffset: { width: 0, height: 6 } },
    android: { elevation: 4 },
    default: {},
  }) as ViewStyle,
} as const;

/** Vertical room reserved at the bottom of tab screens so content clears the floating tab bar. */
export const TAB_BAR_HEIGHT = 64;
export const TAB_BAR_BOTTOM_MARGIN = 12;
export const TAB_BAR_CLEARANCE = TAB_BAR_HEIGHT + TAB_BAR_BOTTOM_MARGIN + 16;

export const theme = { colors, spacing, radius, typography, shadows };
export type Theme = typeof theme;
