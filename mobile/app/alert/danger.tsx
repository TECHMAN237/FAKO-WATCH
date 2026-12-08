import { AudioPlayer, createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { AlertTriangle, ChevronDown, ChevronUp, ShieldAlert, ShieldCheck, VolumeX } from 'lucide-react-native';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, BackHandler, Pressable, ScrollView, StyleSheet, Text, Vibration, View } from 'react-native';
import Animated, { Easing, cancelAnimation, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { SOUNDS } from '@/assets';
import { ALARM_MAX_MS, DangerAlertPayload, dangerTexts } from '@/services/alerts/dangerAlert';
import { ackDangerAlert, getDangerAlert, onDangerCancel, setShownDangerAlert } from '@/services/alerts/dangerAlertRuntime';
import { useAuth } from '@/store/AuthProvider';
import { formatDateTime } from '@/utils/date';

const RED = '#B00000'; // white text on this red: contrast ≈ 7.4:1
const DARK_RED = '#7A0000';
const WHITE = '#FFFFFF';
const BLACK = '#000000';
const YELLOW = '#FFD400';
const VIBRATION_PATTERN = [0, 1000, 600];

/**
 * DangerAlertScreen: full-screen red alarm for a danger alert sent from the admin Alerts page.
 * Loud looping siren (max 60 s) + vibration; Stop alarm, I'm safe, View details. All text comes from the stored
 * payload, so it works offline once received. Opened by dangerAlertRuntime (push, tap or fallback poll).
 */
export default function DangerAlertScreen() {
  const router = useRouter();
  const { alertId } = useLocalSearchParams<{ alertId: string }>();
  const { user } = useAuth();
  const language = user?.language === 'fr' ? 'fr' : 'en';
  const [payload, setPayload] = useState<DangerAlertPayload | null | undefined>(undefined);
  const [ringing, setRinging] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const playerRef = useRef<AudioPlayer | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let alive = true;
    if (!alertId) {
      setPayload(null);
      return;
    }
    void getDangerAlert(alertId).then((p) => {
      if (alive) setPayload(p);
    });
    return () => {
      alive = false;
    };
  }, [alertId]);

  const texts = useMemo(() => (payload ? dangerTexts(payload, language) : null), [payload, language]);

  const stopAlarm = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    Vibration.cancel();
    const player = playerRef.current;
    playerRef.current = null;
    if (player) {
      try {
        player.pause();
        player.remove();
      } catch {
        // already released
      }
    }
    setRinging(false);
  }, []);

  const close = useCallback(() => {
    stopAlarm();
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/(home)');
  }, [router, stopAlarm]);

  // Alarm: starts when the alert is shown, stops after ALARM_MAX_MS, on Stop / I'm safe / all clear / unmount.
  useEffect(() => {
    if (!payload) return;
    let cancelled = false;
    setShownDangerAlert(payload.alertId);
    void ackDangerAlert(payload.alertId, 'opened');
    (async () => {
      try {
        await setAudioModeAsync({ playsInSilentMode: true, interruptionMode: 'doNotMix', shouldPlayInBackground: false });
      } catch {
        // keep the default audio mode
      }
      if (cancelled) return;
      try {
        const player = createAudioPlayer(SOUNDS.emergency);
        player.loop = true;
        player.volume = 1;
        player.play();
        playerRef.current = player;
      } catch (error) {
        console.warn('[danger] alarm could not start', error);
      }
      Vibration.vibrate(VIBRATION_PATTERN, true);
      setRinging(true);
      timerRef.current = setTimeout(stopAlarm, ALARM_MAX_MS);
    })();
    return () => {
      cancelled = true;
      stopAlarm();
      setShownDangerAlert(null);
    };
  }, [payload, stopAlarm]);

  // "All clear" for this alert: stop and show the green screen instead.
  useEffect(() => {
    if (!payload) return;
    return onDangerCancel((id) => {
      if (id !== payload.alertId) return;
      stopAlarm();
      router.replace({ pathname: '/alert/all-clear', params: { alertId: id } });
    });
  }, [payload, router, stopAlarm]);

  // Hardware back does not dismiss a ringing alarm; once stopped, back closes the screen.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => ringing);
    return () => sub.remove();
  }, [ringing]);

  useEffect(() => {
    if (!texts || !payload) return;
    AccessibilityInfo.announceForAccessibility(`${payload.isExercise ? texts.exerciseA11y + ' ' : ''}${texts.headline}. ${texts.message}`);
  }, [payload, texts]);

  // Pulsing warning icon.
  const pulse = useSharedValue(1);
  useEffect(() => {
    pulse.value = withRepeat(withTiming(1.18, { duration: 650, easing: Easing.inOut(Easing.ease) }), -1, true);
    return () => cancelAnimation(pulse);
  }, [pulse]);
  const pulseStyle = useAnimatedStyle(() => ({ transform: [{ scale: pulse.value }] }));

  if (payload === undefined) {
    return (
      <View style={[styles.root, styles.center]}>
        <ActivityIndicator color={WHITE} size="large" />
      </View>
    );
  }
  if (!payload || !texts) {
    // Unknown id (storage cleared): nothing to show, go back.
    return (
      <View style={[styles.root, styles.center]}>
        <Pressable onPress={close} accessibilityRole="button" style={styles.secondaryButton}>
          <Text style={styles.secondaryText}>{language === 'fr' ? 'Fermer' : 'Close'}</Text>
        </Pressable>
      </View>
    );
  }

  const stopPressed = () => {
    stopAlarm();
    void ackDangerAlert(payload.alertId, 'stopped');
  };
  const safePressed = () => {
    void ackDangerAlert(payload.alertId, 'acknowledged_safe');
    close();
  };

  return (
    <View style={styles.root} accessibilityViewIsModal>
      <StatusBar style="light" />
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        {payload.isExercise ? (
          <View style={styles.exerciseBanner} accessible accessibilityRole="text" accessibilityLabel={texts.exerciseA11y}>
            <ShieldAlert size={22} color={BLACK} />
            <Text style={styles.exerciseText}>{texts.exerciseBanner}</Text>
          </View>
        ) : null}

        <ScrollView contentContainerStyle={styles.content}>
          <Animated.View style={[styles.iconWrap, pulseStyle]} importantForAccessibility="no-hide-descendants">
            <AlertTriangle size={96} color={WHITE} strokeWidth={2.5} />
          </Animated.View>
          <Text style={styles.headline} accessibilityRole="header" accessibilityLiveRegion="assertive">
            {texts.headline}
          </Text>
          {texts.title ? <Text style={styles.title}>{texts.title}</Text> : null}
          <Text style={styles.message}>{texts.message}</Text>

          {texts.tips.length ? (
            <View style={styles.tipsBox}>
              <Text style={styles.tipsTitle} accessibilityRole="header">
                {texts.tipsTitle}
              </Text>
              {texts.tips.map((tip, i) => (
                <Text key={i} style={styles.tip}>
                  • {tip}
                </Text>
              ))}
            </View>
          ) : null}

          <Pressable
            onPress={() => setShowDetails((v) => !v)}
            accessibilityRole="button"
            accessibilityState={{ expanded: showDetails }}
            style={({ pressed }) => [styles.detailsToggle, pressed && styles.pressed]}
          >
            <Text style={styles.detailsToggleText}>{showDetails ? texts.hideDetails : texts.details}</Text>
            {showDetails ? <ChevronUp size={20} color={WHITE} /> : <ChevronDown size={20} color={WHITE} />}
          </Pressable>
          {showDetails ? (
            <View style={styles.details}>
              <Text style={styles.detailLine}>
                {texts.receivedLabel}: {formatDateTime(payload.receivedAt ?? new Date().toISOString())}
              </Text>
              <Text style={styles.detailLine}>
                {texts.expiresLabel}: {formatDateTime(payload.expiresAt)}
              </Text>
              {payload.eventId ? (
                <Text style={styles.detailLine}>
                  {texts.eventLabel}: {payload.eventId.slice(0, 8)}
                </Text>
              ) : null}
              <Text style={styles.detailLine}>
                {texts.alertLabel}: {payload.alertId.slice(0, 8)}
              </Text>
              <Text style={styles.disclaimer}>{texts.disclaimer}</Text>
            </View>
          ) : null}
        </ScrollView>

        <View style={styles.buttons}>
          <Pressable
            onPress={stopPressed}
            disabled={!ringing}
            accessibilityRole="button"
            accessibilityLabel={ringing ? texts.stopAlarm : texts.stopped}
            accessibilityState={{ disabled: !ringing }}
            hitSlop={8}
            style={({ pressed }) => [styles.stopButton, !ringing && styles.stopDone, pressed && styles.pressed]}
          >
            <VolumeX size={30} color={ringing ? RED : DARK_RED} />
            <Text style={[styles.stopText, !ringing && styles.stopTextDone]}>{ringing ? texts.stopAlarm : texts.stopped}</Text>
          </Pressable>
          <Pressable
            onPress={safePressed}
            accessibilityRole="button"
            accessibilityLabel={texts.safe}
            hitSlop={8}
            style={({ pressed }) => [styles.safeButton, pressed && styles.pressed]}
          >
            <ShieldCheck size={28} color={WHITE} />
            <Text style={styles.safeText}>{texts.safe}</Text>
          </Pressable>
          {!ringing ? (
            <Pressable onPress={close} accessibilityRole="button" hitSlop={8} style={styles.closeLink}>
              <Text style={styles.closeText}>{texts.close}</Text>
            </Pressable>
          ) : null}
        </View>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: RED },
  center: { alignItems: 'center', justifyContent: 'center' },
  safe: { flex: 1 },
  exerciseBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: YELLOW,
    borderBottomWidth: 4,
    borderBottomColor: BLACK,
    paddingVertical: 12,
    paddingHorizontal: 16,
    minHeight: 52,
  },
  exerciseText: { color: BLACK, fontSize: 20, fontWeight: '900', letterSpacing: 1, marginLeft: 8 },
  content: { paddingHorizontal: 24, paddingTop: 20, paddingBottom: 16 },
  iconWrap: { alignItems: 'center', marginBottom: 8 },
  headline: { color: WHITE, fontSize: 34, lineHeight: 40, fontWeight: '900', textAlign: 'center' },
  title: { color: WHITE, fontSize: 22, lineHeight: 28, fontWeight: '800', textAlign: 'center', marginTop: 10 },
  message: { color: WHITE, fontSize: 22, lineHeight: 30, fontWeight: '700', marginTop: 18 },
  tipsBox: { marginTop: 20, borderWidth: 3, borderColor: WHITE, borderRadius: 12, padding: 16 },
  tipsTitle: { color: WHITE, fontSize: 20, fontWeight: '900', textTransform: 'uppercase', marginBottom: 6 },
  tip: { color: WHITE, fontSize: 19, lineHeight: 27, fontWeight: '600', marginTop: 4 },
  detailsToggle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', marginTop: 18, minHeight: 44 },
  detailsToggleText: { color: WHITE, fontSize: 17, fontWeight: '700', textDecorationLine: 'underline', marginRight: 6 },
  details: { marginTop: 8, padding: 14, borderRadius: 12, backgroundColor: DARK_RED },
  detailLine: { color: WHITE, fontSize: 16, lineHeight: 24 },
  disclaimer: { color: WHITE, fontSize: 13, lineHeight: 19, marginTop: 10, opacity: 0.9 },
  buttons: { paddingHorizontal: 24, paddingBottom: 12, paddingTop: 4 },
  stopButton: {
    flexDirection: 'row',
    minHeight: 72,
    borderRadius: 16,
    backgroundColor: WHITE,
    borderWidth: 4,
    borderColor: BLACK,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopDone: { backgroundColor: '#F2D6D6' },
  stopText: { color: RED, fontSize: 28, fontWeight: '900', letterSpacing: 1, marginLeft: 10 },
  stopTextDone: { color: DARK_RED },
  safeButton: {
    flexDirection: 'row',
    minHeight: 64,
    borderRadius: 16,
    backgroundColor: '#1E7A3E',
    borderWidth: 3,
    borderColor: WHITE,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 12,
  },
  safeText: { color: WHITE, fontSize: 24, fontWeight: '900', marginLeft: 10 },
  closeLink: { alignItems: 'center', justifyContent: 'center', minHeight: 44, marginTop: 6 },
  closeText: { color: WHITE, fontSize: 17, fontWeight: '700', textDecorationLine: 'underline' },
  secondaryButton: { minHeight: 56, paddingHorizontal: 32, borderRadius: 14, borderWidth: 3, borderColor: WHITE, alignItems: 'center', justifyContent: 'center' },
  secondaryText: { color: WHITE, fontSize: 20, fontWeight: '800' },
  pressed: { opacity: 0.85 },
});
