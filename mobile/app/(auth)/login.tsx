import { zodResolver } from '@hookform/resolvers/zod';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';
import { ArrowRight, Check, ChevronDown } from 'lucide-react-native';
import React, { useMemo, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { z } from 'zod';
import { IMAGES } from '@/assets';
import { LogoMark } from '@/components/brand/BrandLogo';
import { PrimaryButton } from '@/components/ui/PrimaryButton';
import { TextField } from '@/components/ui/TextField';
import { AuthError } from '@/services/auth';
import { useAuth } from '@/store/AuthProvider';
import { colors, radius, spacing, typography } from '@/theme';
import { COUNTRIES, Country, DEFAULT_COUNTRY, digitsOnly, isValidNationalNumber, toE164 } from '@/utils/phone';

const schema = z.object({
  national: z.string().min(1, 'Enter your phone number.'),
});
type FormValues = z.infer<typeof schema>;

/** Welcome Back — phone number entry (phone-only authentication). */
export default function LoginScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { sendCode, signInNotice } = useAuth();
  const [country, setCountry] = useState<Country>(DEFAULT_COUNTRY);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const resolver = useMemo(
    () =>
      zodResolver(
        schema.refine((v) => isValidNationalNumber(country, v.national), {
          message: `Enter a valid ${country.name} number (${country.nationalLengths.join(' or ')} digits).`,
          path: ['national'],
        }),
      ),
    [country],
  );

  const { control, handleSubmit, formState } = useForm<FormValues>({
    resolver,
    defaultValues: { national: '' },
    mode: 'onSubmit',
  });

  const onSubmit = async (values: FormValues) => {
    setServerError(null);
    setSubmitting(true);
    try {
      await sendCode(toE164(country, values.national));
      router.push('/(auth)/verify-otp');
    } catch (e) {
      setServerError(e instanceof AuthError ? e.message : 'Could not send the code. Check your connection and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.content, { paddingTop: insets.top + spacing.huge }]}>
        <View style={styles.brand}>
          <LogoMark size={64} />
          <Text style={styles.brandName}>Fako Watch</Text>
        </View>
        <Text style={styles.title}>Welcome Back</Text>
        <Text style={styles.subtitle}>Enter your phone number to access your account.</Text>

        <Controller
          control={control}
          name="national"
          render={({ field: { value, onChange, onBlur } }) => (
            <TextField
              value={value}
              onChangeText={(t) => onChange(digitsOnly(t))}
              onBlur={onBlur}
              keyboardType="phone-pad"
              textContentType="telephoneNumber"
              autoComplete="tel"
              placeholder="6 80 12 34 56"
              error={formState.errors.national?.message ?? serverError ?? undefined}
              containerStyle={styles.field}
              leading={
                <Pressable accessibilityRole="button" accessibilityLabel="Change country" onPress={() => setPickerOpen(true)} style={styles.country}>
                  <Text style={styles.flag}>{country.flag}</Text>
                  <Text style={styles.dial}>{country.dialCode}</Text>
                  <ChevronDown size={14} color={colors.textMuted} />
                </Pressable>
              }
              returnKeyType="done"
              onSubmitEditing={() => void handleSubmit(onSubmit)()}
            />
          )}
        />

        {signInNotice ? <Text style={styles.notice}>{signInNotice}</Text> : null}
        <PrimaryButton label="Continue" onPress={handleSubmit(onSubmit)} loading={submitting} icon={<ArrowRight size={18} color={colors.white} />} style={styles.button} />
        <Text style={styles.legal}>We will send you a one-time SMS code. Standard rates may apply.</Text>
        <Text style={styles.legal}>Testing? Demo numbers 6 00 00 00 01 to 05 use the code 123456.</Text>
      </View>

      <View style={styles.photoWrap} pointerEvents="none">
        <Image source={IMAGES.mountainSlopes} style={StyleSheet.absoluteFill} contentFit="cover" />
        <LinearGradient colors={[colors.background, 'rgba(250,247,242,0)']} style={styles.photoFade} />
      </View>

      <Modal visible={pickerOpen} transparent animationType="slide" onRequestClose={() => setPickerOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setPickerOpen(false)} />
        <View style={[styles.sheet, { paddingBottom: insets.bottom + spacing.lg }]}>
          <Text style={styles.sheetTitle}>Select your country</Text>
          <FlatList
            data={COUNTRIES}
            keyExtractor={(c) => c.code}
            style={styles.list}
            renderItem={({ item }) => {
              const selected = item.code === country.code;
              return (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setCountry(item);
                    setPickerOpen(false);
                  }}
                  style={({ pressed }) => [styles.countryRow, pressed && styles.pressed]}
                >
                  <Text style={styles.flagLarge}>{item.flag}</Text>
                  <Text style={styles.countryName}>{item.name}</Text>
                  <Text style={styles.countryDial}>{item.dialCode}</Text>
                  {selected ? <Check size={18} color={colors.primary} /> : null}
                </Pressable>
              );
            }}
          />
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  content: { paddingHorizontal: spacing.xxl, zIndex: 2 },
  brand: { alignItems: 'center' },
  brandName: { ...typography.h2, marginTop: spacing.sm },
  title: { ...typography.h1, textAlign: 'center', marginTop: spacing.xxxl },
  subtitle: { ...typography.bodySecondary, textAlign: 'center', marginTop: spacing.sm },
  field: { marginTop: spacing.xxl },
  country: { flexDirection: 'row', alignItems: 'center', paddingRight: spacing.sm, borderRightWidth: 1, borderRightColor: colors.border, marginRight: 2 },
  flag: { fontSize: 18, marginRight: 6 },
  dial: { ...typography.body, fontWeight: '700', marginRight: 4 },
  button: { marginTop: spacing.xl },
  legal: { ...typography.caption, textAlign: 'center', marginTop: spacing.md },
  notice: { ...typography.caption, textAlign: 'center', marginTop: spacing.md, color: colors.primaryDeep, fontWeight: '700' },
  photoWrap: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '34%' },
  photoFade: { position: 'absolute', left: 0, right: 0, top: 0, height: 90 },
  backdrop: { flex: 1, backgroundColor: colors.overlay },
  sheet: { backgroundColor: colors.card, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, padding: spacing.xl, maxHeight: '70%' },
  sheetTitle: { ...typography.h3, marginBottom: spacing.md },
  list: { flexGrow: 0 },
  countryRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 13, borderBottomWidth: 1, borderBottomColor: colors.border },
  pressed: { opacity: 0.7 },
  flagLarge: { fontSize: 22, marginRight: spacing.md },
  countryName: { ...typography.body, flex: 1 },
  countryDial: { ...typography.bodySecondary, marginRight: spacing.md },
});
