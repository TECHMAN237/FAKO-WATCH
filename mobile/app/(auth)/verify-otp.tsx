import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Redirect, useRouter } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { IMAGES } from '@/assets';
import { OtpInput } from '@/components/auth/OtpInput';
import { LogoMark } from '@/components/brand/BrandLogo';
import { IconButton } from '@/components/ui/IconButton';
import { PrimaryButton } from '@/components/ui/PrimaryButton';
import { AuthError } from '@/services/auth';
import { DEMO_SIGN_IN_CODE_LENGTH } from '@/services/auth/SupabaseAuthService';
import { useAuth } from '@/store/AuthProvider';
import { colors, radius, spacing, typography } from '@/theme';
import { formatE164ForDisplay } from '@/utils/phone';

/** Demo sign-in: any number with the shared 8-digit code (12345678). */
const CODE_LENGTH = DEMO_SIGN_IN_CODE_LENGTH;

/** Code verification — 8-digit demo code, change number. */
export default function VerifyOtpScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { pendingVerification, confirmCode, resendCode, clearPendingVerification, devHint } = useAuth();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(pendingVerification?.resendAfterSeconds ?? 45);

  useEffect(() => {
    if (secondsLeft <= 0) return;
    const t = setInterval(() => setSecondsLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, [secondsLeft]);

  if (!pendingVerification) return <Redirect href="/(auth)/login" />;

  const verify = async (value = code) => {
    if (value.length !== CODE_LENGTH || verifying) return;
    setVerifying(true);
    setError(null);
    try {
      await confirmCode(value);
      // Root navigator switches to (tabs) once status becomes signed_in.
    } catch (e) {
      setError(e instanceof AuthError ? e.message : 'Verification failed. Try again.');
      setCode('');
    } finally {
      setVerifying(false);
    }
  };

  const onChange = (next: string) => {
    setCode(next);
    if (error) setError(null);
    if (next.length === CODE_LENGTH) void verify(next);
  };

  const resend = async () => {
    if (secondsLeft > 0 || resending) return;
    setResending(true);
    setError(null);
    try {
      const handle = await resendCode();
      setSecondsLeft(handle.resendAfterSeconds);
      setCode('');
    } catch (e) {
      setError(e instanceof AuthError ? e.message : 'Could not resend the code.');
    } finally {
      setResending(false);
    }
  };

  const changeNumber = () => {
    clearPendingVerification();
    if (router.canGoBack()) router.back();
    else router.replace('/(auth)/login');
  };

  const mm = String(Math.floor(secondsLeft / 60)).padStart(2, '0');
  const ss = String(secondsLeft % 60).padStart(2, '0');

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.header, { paddingTop: insets.top + spacing.sm }]}>
        <IconButton accessibilityLabel="Back" onPress={changeNumber} icon={<ChevronLeft size={26} color={colors.text} />} />
      </View>
      <View style={styles.content}>
        <View style={styles.brand}>
          <LogoMark size={56} />
        </View>
        <Text style={styles.title}>Verify your number</Text>
        <Text style={styles.subtitle}>
          Enter the {CODE_LENGTH}-digit code for{'\n'}
          <Text style={styles.phone}>{formatE164ForDisplay(pendingVerification.phoneNumber)}</Text>
        </Text>

        <View style={styles.otp}>
          <OtpInput length={CODE_LENGTH} value={code} onChange={onChange} error={Boolean(error)} />
        </View>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {devHint ? <Text style={styles.devHint}>{devHint}</Text> : null}

        <PrimaryButton label="Verify" onPress={() => void verify()} loading={verifying} disabled={code.length !== CODE_LENGTH} style={styles.button} />

        <View style={styles.resendRow}>
          {secondsLeft > 0 ? (
            <Text style={styles.resendText}>
              Resend code in {mm}:{ss}
            </Text>
          ) : (
            <Pressable onPress={() => void resend()} disabled={resending} accessibilityRole="button" hitSlop={8}>
              <Text style={styles.resendLink}>{resending ? 'Sending…' : 'Resend code'}</Text>
            </Pressable>
          )}
          <Text style={styles.dotSep}>·</Text>
          <Pressable onPress={changeNumber} accessibilityRole="button" hitSlop={8}>
            <Text style={styles.resendLink}>Change number</Text>
          </Pressable>
        </View>
      </View>

      <View style={styles.photoWrap} pointerEvents="none">
        <Image source={IMAGES.mountainTrail} style={StyleSheet.absoluteFill} contentFit="cover" />
        <LinearGradient colors={[colors.background, 'rgba(250,247,242,0)']} style={styles.photoFade} />
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  header: { paddingHorizontal: spacing.md, zIndex: 2 },
  content: { paddingHorizontal: spacing.xxl, zIndex: 2 },
  brand: { alignItems: 'center', marginTop: spacing.sm },
  title: { ...typography.h1, textAlign: 'center', marginTop: spacing.xl },
  subtitle: { ...typography.bodySecondary, textAlign: 'center', marginTop: spacing.sm, lineHeight: 24 },
  phone: { color: colors.text, fontWeight: '700' },
  otp: { marginTop: spacing.xxl },
  error: { ...typography.caption, color: colors.danger, textAlign: 'center', marginTop: spacing.md },
  devHint: {
    ...typography.caption,
    textAlign: 'center',
    marginTop: spacing.md,
    color: colors.primaryDeep,
    backgroundColor: colors.primarySofter,
    alignSelf: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radius.pill,
    overflow: 'hidden',
  },
  button: { marginTop: spacing.xl },
  resendRow: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', marginTop: spacing.lg },
  resendText: { ...typography.caption, color: colors.textSecondary },
  resendLink: { ...typography.caption, color: colors.primaryDeep, fontWeight: '700' },
  dotSep: { ...typography.caption, marginHorizontal: spacing.sm },
  photoWrap: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '30%' },
  photoFade: { position: 'absolute', left: 0, right: 0, top: 0, height: 90 },
});
