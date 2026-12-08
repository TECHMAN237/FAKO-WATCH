import { useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { CheckCircle2 } from 'lucide-react-native';
import React, { useEffect, useMemo } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { dangerTexts } from '@/services/alerts/dangerAlert';
import { useAuth } from '@/store/AuthProvider';

const GREEN = '#1E7A3E'; // white text on this green: contrast ≈ 5.6:1
const WHITE = '#FFFFFF';

/** "All clear" (danger_alert_cancel): the alarm is over. Shown instead of the red screen, or on its own. */
export default function AllClearScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const language = user?.language === 'fr' ? 'fr' : 'en';
  // Only the fixed texts are needed here; the level/message fields are placeholders.
  const texts = useMemo(
    () => dangerTexts({ level: 1, isExercise: false, title: { en: '', fr: '' }, body: { en: '', fr: '' }, safetyTips: { en: [], fr: [] } }, language),
    [language],
  );

  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${texts.allClearTitle}. ${texts.allClearBody}`);
  }, [texts]);

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/(home)');
  };

  return (
    <View style={styles.root} accessibilityViewIsModal>
      <StatusBar style="light" />
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <View style={styles.content}>
          <CheckCircle2 size={96} color={WHITE} strokeWidth={2.5} />
          <Text style={styles.title} accessibilityRole="header" accessibilityLiveRegion="polite">
            {texts.allClearTitle}
          </Text>
          <Text style={styles.body}>{texts.allClearBody}</Text>
        </View>
        <Pressable onPress={close} accessibilityRole="button" hitSlop={8} style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
          <Text style={styles.buttonText}>{texts.allClearOk}</Text>
        </Pressable>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: GREEN },
  safe: { flex: 1, justifyContent: 'space-between' },
  content: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
  title: { color: WHITE, fontSize: 40, fontWeight: '900', marginTop: 20, textAlign: 'center' },
  body: { color: WHITE, fontSize: 22, lineHeight: 30, fontWeight: '600', marginTop: 14, textAlign: 'center' },
  button: { marginHorizontal: 24, marginBottom: 16, minHeight: 68, borderRadius: 16, backgroundColor: WHITE, alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: GREEN, fontSize: 26, fontWeight: '900' },
  pressed: { opacity: 0.85 },
});
