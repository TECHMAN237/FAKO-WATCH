import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { AppHeader } from '@/components/navigation/AppHeader';
import { ZoneSelector } from '@/components/report/ZoneSelector';
import { Chip } from '@/components/ui/Chip';
import { PrimaryButton } from '@/components/ui/PrimaryButton';
import { Screen } from '@/components/ui/Screen';
import { TextField } from '@/components/ui/TextField';
import { zoneName } from '@/data/zones';
import { useAuth } from '@/store/AuthProvider';
import { colors, spacing, typography } from '@/theme';
import { ProfileFormValues, profileSchema } from '@/validation/profile';

/** Edit profile details (name, area, location label, language). Phone number is read-only. */
export default function EditProfileScreen() {
  const router = useRouter();
  const { user, updateProfile } = useAuth();
  const [saving, setSaving] = useState(false);

  const { control, handleSubmit, formState, setValue, watch } = useForm<ProfileFormValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: {
      fullName: user?.fullName ?? '',
      zoneId: user?.zoneId ?? 'buea',
      locationLabel: user?.locationLabel ?? '',
      language: user?.language ?? 'en',
    },
  });
  const zoneId = watch('zoneId');
  const language = watch('language');

  const onSubmit = async (values: ProfileFormValues) => {
    setSaving(true);
    try {
      await updateProfile({
        fullName: values.fullName,
        zoneId: values.zoneId,
        locationLabel: values.locationLabel?.trim() || `${zoneName(values.zoneId)}, Cameroon`,
        language: values.language,
      });
      if (router.canGoBack()) router.back();
      else router.replace('/(tabs)/(home)/profile');
    } catch (e) {
      Alert.alert('Profile not saved', e instanceof Error ? e.message : 'Check your connection and try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={styles.root}>
      <AppHeader title="Edit Profile" showBack backFallbackHref="/(tabs)/(home)/profile" style={styles.header} />
      <Screen withTabBar keyboardAvoiding footer={<PrimaryButton label="Save changes" onPress={handleSubmit(onSubmit)} loading={saving} />}>
        <Controller
          control={control}
          name="fullName"
          render={({ field: { value, onChange, onBlur } }) => (
            <TextField label="Full name" value={value} onChangeText={onChange} onBlur={onBlur} placeholder="Your name" autoCapitalize="words" error={formState.errors.fullName?.message} />
          )}
        />

        <Text style={styles.label}>Your area</Text>
        <ZoneSelector value={zoneId} onChange={(z) => setValue('zoneId', z, { shouldValidate: true })} />
        {formState.errors.zoneId ? <Text style={styles.error}>{formState.errors.zoneId.message}</Text> : null}

        <Controller
          control={control}
          name="locationLabel"
          render={({ field: { value, onChange, onBlur } }) => (
            <TextField label="Location (shown on your profile)" value={value ?? ''} onChangeText={onChange} onBlur={onBlur} placeholder="Buea, Cameroon" error={formState.errors.locationLabel?.message} containerStyle={styles.spaced} />
          )}
        />

        <Text style={styles.label}>Message language</Text>
        <View style={styles.row}>
          <Chip label="English" selected={language === 'en'} onPress={() => setValue('language', 'en')} style={styles.chip} />
          <Chip label="Français" selected={language === 'fr'} onPress={() => setValue('language', 'fr')} style={styles.chip} />
        </View>
        <Text style={styles.hint}>Alerts and weekly reports will be written in this language.</Text>
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  header: { paddingHorizontal: spacing.md },
  label: { ...typography.label, marginTop: spacing.xl, marginBottom: spacing.sm },
  error: { ...typography.caption, color: colors.danger, marginTop: spacing.xs },
  spaced: { marginTop: spacing.xl },
  row: { flexDirection: 'row' },
  chip: { marginRight: spacing.sm },
  hint: { ...typography.caption, marginTop: spacing.sm },
});
