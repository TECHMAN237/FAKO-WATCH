import { AudioPlayer, createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { AlertTriangle, Clock3, ShieldAlert } from 'lucide-react-native';
import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { AccessibilityInfo, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { SOUNDS } from '@/assets';
import { CriticalAlertParams, criticalAlertTexts } from '@/services/alerts/criticalAlert';
import { useAuth } from '@/store/AuthProvider';
import { ActivityLevel } from '@/types/models';
import { formatDateTime } from '@/utils/date';

const RED = '#B00000'; // white text on this red: contrast ≈ 7.4:1
const WHITE = '#FFFFFF';
const BLACK = '#000000';
const YELLOW = '#FFD400';

function toLevel(value: string | undefined): ActivityLevel {
  const n = Number(value);
  return n === 1 || n === 2 || n === 3 || n === 4 || n === 5 ? n : 4;
}

/**
 * Full-screen emergency alert. Plays the looping siren while open; STOP silences it and closes.
 * Opened by a critical push (foreground or tap) or by "Test alarm" in Settings (demo mode).
 */
export default function CriticalAlertScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<CriticalAlertParams>();
  const { user } = useAuth();
  const language = user?.language ?? 'en';
  const level = toLevel(params.level);
  const demo = params.demo === '1';
  const texts = useMemo(() => criticalAlertTexts(level, language, demo, params.message), [level, language, demo, params.message]);
  const shownAt = useMemo(() => params.sentAt ?? new Date().toISOString(), [params.sentAt]);
  const playerRef = useRef<AudioPlayer | null>(null);

  const stopSound = useCallback(() => {
    const player = playerRef.current;
    playerRef.current = null;
    if (!player) return;
    try {
      player.pause();
      player.remove();
    } catch {
      // already released
    }
  }, []);

  // Siren: starts when the screen opens, always stops when it closes (STOP, back button, unmount).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await setAudioModeAsync({ playsInSilentMode: true, interruptionMode: 'doNotMix', shouldPlayInBackground: false });
      } catch {
        // keep going with the default audio mode
      }
      if (cancelled) return;
      try {
        const player = createAudioPlayer(SOUNDS.emergency);
        player.loop = true;
        player.play();
        playerRef.current = player;
      } catch (error) {
        console.warn('[alert] siren could not start', error);
      }
    })();
    return () => {
      cancelled = true;
      stopSound();
    };
  }, [stopSound]);

  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${demo ? texts.demoBannerA11y + ' ' : ''}${texts.headline}. ${texts.message}`);
  }, [demo, texts]);

  const stop = () => {
    stopSound();
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/(home)');
  };

  return (
    <View style={styles.root} accessibilityViewIsModal>
      <StatusBar style="light" />
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        {demo ? (
          <View style={styles.demoBanner} accessible accessibilityRole="text" accessibilityLabel={texts.demoBannerA11y}>
            <ShieldAlert size={22} color={BLACK} />
            <Text style={styles.demoText}>{texts.demoBanner}</Text>
          </View>
        ) : null}

        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.iconWrap} importantForAccessibility="no-hide-descendants">
            <AlertTriangle size={64} color={WHITE} strokeWidth={2.5} />
          </View>
          <Text style={styles.headline} accessibilityRole="header" accessibilityLiveRegion="assertive">
            {texts.headline}
          </Text>
          <Text style={styles.classification}>{texts.classification}</Text>

          <Text style={styles.message}>{texts.message}</Text>

          <View style={styles.timeRow} accessible accessibilityLabel={`${texts.timeLabel}: ${formatDateTime(shownAt)}`}>
            <Clock3 size={20} color={WHITE} />
            <Text style={styles.time}>
              {texts.timeLabel}: {formatDateTime(shownAt)}
            </Text>
          </View>

          <View style={styles.adviceBox}>
            <Text style={styles.adviceTitle} accessibilityRole="header">
              {texts.whatToDoTitle}
            </Text>
            <Text style={styles.advice}>{texts.advice}</Text>
          </View>

          <Text style={styles.disclaimer}>{texts.disclaimer}</Text>
        </ScrollView>

        <Pressable
          onPress={stop}
          accessibilityRole="button"
          accessibilityLabel={texts.stopA11y}
          hitSlop={8}
          style={({ pressed }) => [styles.stopButton, pressed && styles.stopPressed]}
        >
          <Text style={styles.stopText}>{texts.stop}</Text>
        </Pressable>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: RED },
  safe: { flex: 1 },
  demoBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: YELLOW,
    borderBottomWidth: 4,
    borderBottomColor: BLACK,
    paddingVertical: 12,
    paddingHorizontal: 16,
    minHeight: 48,
  },
  demoText: { color: BLACK, fontSize: 20, fontWeight: '900', letterSpacing: 1, marginLeft: 8 },
  content: { paddingHorizontal: 24, paddingTop: 24, paddingBottom: 24 },
  iconWrap: { alignItems: 'center', marginBottom: 12 },
  headline: { color: WHITE, fontSize: 36, lineHeight: 42, fontWeight: '900', textAlign: 'center' },
  classification: { color: WHITE, fontSize: 20, fontWeight: '700', textAlign: 'center', marginTop: 6 },
  message: { color: WHITE, fontSize: 24, lineHeight: 32, fontWeight: '700', marginTop: 24 },
  timeRow: { flexDirection: 'row', alignItems: 'center', marginTop: 16 },
  time: { color: WHITE, fontSize: 18, fontWeight: '600', marginLeft: 8 },
  adviceBox: { marginTop: 24, borderWidth: 3, borderColor: WHITE, borderRadius: 12, padding: 16 },
  adviceTitle: { color: WHITE, fontSize: 22, fontWeight: '900', textTransform: 'uppercase' },
  advice: { color: WHITE, fontSize: 22, lineHeight: 30, fontWeight: '600', marginTop: 8 },
  disclaimer: { color: WHITE, fontSize: 14, lineHeight: 20, marginTop: 20 },
  stopButton: {
    marginHorizontal: 24,
    marginBottom: 16,
    marginTop: 8,
    minHeight: 76,
    borderRadius: 16,
    backgroundColor: WHITE,
    borderWidth: 4,
    borderColor: BLACK,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopPressed: { opacity: 0.85 },
  stopText: { color: RED, fontSize: 32, fontWeight: '900', letterSpacing: 2 },
});
