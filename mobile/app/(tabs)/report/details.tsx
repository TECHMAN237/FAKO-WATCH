import { useRouter } from 'expo-router';
import { ChevronLeft, ClipboardList, Send } from 'lucide-react-native';
import React, { useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { DateTimeSelector } from '@/components/report/DateTimeSelector';
import { PhotoVideoUploader } from '@/components/report/PhotoVideoUploader';
import { ReportProgress } from '@/components/report/ReportProgress';
import { MultiChoiceGroup, SingleChoiceGroup } from '@/components/ui/OptionGroup';
import { OfflineIndicator } from '@/components/ui/OfflineIndicator';
import { PrimaryButton } from '@/components/ui/PrimaryButton';
import { Screen } from '@/components/ui/Screen';
import { SectionTitle } from '@/components/ui/SectionTitle';
import { TextField } from '@/components/ui/TextField';
import { SHAKING_OPTIONS, SOUND_OPTIONS, VISIBLE_SIGN_OPTIONS } from '@/data/reportOptions';
import { useNetwork } from '@/store/NetworkProvider';
import { useReports } from '@/store/ReportsProvider';
import { colors, spacing, typography } from '@/theme';
import { DESCRIPTION_MAX, detailsStepSchema } from '@/validation/report';

type FieldErrors = Partial<Record<'shaking' | 'description' | 'media' | 'feltAt', string>>;

/** Step 2 — Tell us more. State lives in the ReportsProvider draft, so nothing is lost when navigating. */
export default function ReportDetailsScreen() {
  const router = useRouter();
  const { draft, updateDraft, submitDraft } = useReports();
  const { isOnline } = useNetwork();
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitting, setSubmitting] = useState(false);

  const feltAt = new Date(draft.feltAt);

  const submit = async () => {
    const parsed = detailsStepSchema.safeParse({
      shaking: draft.shaking ?? undefined,
      sounds: draft.sounds,
      visibleSigns: draft.visibleSigns,
      description: draft.description,
      media: draft.media,
      feltAt,
    });
    if (!parsed.success) {
      const next: FieldErrors = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as keyof FieldErrors | undefined;
        if (key && !next[key]) next[key] = issue.message;
      }
      setErrors(next);
      return;
    }
    if (!draft.zoneId) {
      router.replace('/(tabs)/report');
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      const { mode } = await submitDraft();
      router.replace({ pathname: '/(tabs)/report/submitted', params: { mode } });
    } catch (e) {
      Alert.alert('Could not save your report', e instanceof Error ? e.message : 'Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <View style={styles.root}>
      <Screen
        withTabBar
        keyboardAvoiding
        footer={
          <PrimaryButton
            label={isOnline === false ? 'Save & send later' : 'Submit report'}
            onPress={() => void submit()}
            loading={submitting}
            icon={<Send size={18} color={colors.white} />}
          />
        }
      >
        <View style={styles.titleRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Go back"
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/report'))}
            hitSlop={8}
            style={styles.backBtn}
          >
            <ChevronLeft size={24} color={colors.text} />
          </Pressable>
          <Text style={styles.pageTitle} numberOfLines={1}>Report What You Felt</Text>
        </View>
        <OfflineIndicator style={styles.offline} />
        <ReportProgress step={2} />
        <SectionTitle icon={<ClipboardList size={20} color={colors.primary} />} title="Tell us more" subtitle="Describe what you experienced (shaking, sound, duration, visible signs, etc.)" />

        <Text style={styles.question}>How strong was the shaking?</Text>
        <SingleChoiceGroup
          options={SHAKING_OPTIONS}
          value={draft.shaking}
          onChange={(shaking) => {
            setErrors((e) => ({ ...e, shaking: undefined }));
            updateDraft({ shaking });
          }}
        />
        {errors.shaking ? <Text style={styles.error}>{errors.shaking}</Text> : null}

        <Text style={styles.question}>Did you hear any sounds?</Text>
        <MultiChoiceGroup options={SOUND_OPTIONS} value={draft.sounds} onChange={(sounds) => updateDraft({ sounds })} />

        <Text style={styles.question}>Any visible signs?</Text>
        <MultiChoiceGroup options={VISIBLE_SIGN_OPTIONS} value={draft.visibleSigns} onChange={(visibleSigns) => updateDraft({ visibleSigns })} />

        <Text style={styles.question}>In your own words</Text>
        <TextField
          multiline
          value={draft.description}
          onChangeText={(description) => {
            if (description.length <= DESCRIPTION_MAX) {
              setErrors((e) => ({ ...e, description: undefined }));
              updateDraft({ description });
            }
          }}
          placeholder="I felt a strong shaking for about 10 seconds in Molyko. I also heard a loud rumble."
          error={errors.description}
          hint={`${draft.description.length} / ${DESCRIPTION_MAX}`}
          maxLength={DESCRIPTION_MAX}
        />

        <Text style={styles.question}>
          Add evidence <Text style={styles.optional}>(optional)</Text>
        </Text>
        <PhotoVideoUploader value={draft.media} onChange={(media) => updateDraft({ media })} error={errors.media} />

        <Text style={styles.question}>Date and time you felt it</Text>
        <DateTimeSelector
          value={feltAt}
          onChange={(d) => {
            setErrors((e) => ({ ...e, feltAt: undefined }));
            updateDraft({ feltAt: d.toISOString(), feltAtEdited: true });
          }}
          error={errors.feltAt}
        />
        <Text style={styles.hint}>Use the moment you felt it, not the moment you send this report.</Text>
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  header: { paddingHorizontal: spacing.md },
  titleRow: { flexDirection: 'row', alignItems: 'center', marginBottom: spacing.md },
  backBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  pageTitle: { ...typography.h3, flex: 1, marginLeft: spacing.xs },
  offline: { marginBottom: spacing.md },
  question: { ...typography.title, marginTop: spacing.xxl, marginBottom: spacing.md },
  optional: { ...typography.caption, fontWeight: '500' },
  error: { ...typography.caption, color: colors.danger, marginTop: 2 },
  hint: { ...typography.caption, marginTop: spacing.sm },
});
