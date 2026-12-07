import DateTimePicker, { DateTimePickerAndroid, DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { CalendarDays, ChevronDown, Clock3 } from 'lucide-react-native';
import React, { useState } from 'react';
import { Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { PrimaryButton } from '@/components/ui/PrimaryButton';
import { colors, radius, spacing, typography } from '@/theme';
import { formatDate, formatTime, mergeDateAndTime } from '@/utils/date';

interface DateTimeSelectorProps {
  value: Date;
  onChange: (next: Date) => void;
  error?: string;
  maximumDate?: Date;
}

/**
 * Separate date and time pickers for "when did you feel it?".
 * Android uses the native dialogs; iOS shows a bottom sheet with an inline picker.
 */
export function DateTimeSelector({ value, onChange, error, maximumDate = new Date() }: DateTimeSelectorProps) {
  const [iosMode, setIosMode] = useState<'date' | 'time' | null>(null);
  const [iosTemp, setIosTemp] = useState<Date>(value);

  const open = (mode: 'date' | 'time') => {
    if (Platform.OS === 'android') {
      DateTimePickerAndroid.open({
        value,
        mode,
        maximumDate: mode === 'date' ? maximumDate : undefined,
        is24Hour: true,
        onChange: (event: DateTimePickerEvent, selected?: Date) => {
          if (event.type !== 'set' || !selected) return;
          onChange(mode === 'date' ? mergeDateAndTime(selected, value) : mergeDateAndTime(value, selected));
        },
      });
      return;
    }
    setIosTemp(value);
    setIosMode(mode);
  };

  const confirmIos = () => {
    if (!iosMode) return;
    onChange(iosMode === 'date' ? mergeDateAndTime(iosTemp, value) : mergeDateAndTime(value, iosTemp));
    setIosMode(null);
  };

  return (
    <View>
      <View style={styles.row}>
        <Pressable accessibilityRole="button" accessibilityLabel="Choose date" onPress={() => open('date')} style={({ pressed }) => [styles.field, pressed && styles.pressed]}>
          <CalendarDays size={18} color={colors.primary} />
          <Text style={styles.fieldText}>{formatDate(value)}</Text>
          <ChevronDown size={16} color={colors.textMuted} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Choose time" onPress={() => open('time')} style={({ pressed }) => [styles.field, styles.fieldTime, pressed && styles.pressed]}>
          <Clock3 size={18} color={colors.primary} />
          <Text style={styles.fieldText}>{formatTime(value)}</Text>
          <ChevronDown size={16} color={colors.textMuted} />
        </Pressable>
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}

      {Platform.OS === 'ios' ? (
        <Modal visible={iosMode !== null} transparent animationType="slide" onRequestClose={() => setIosMode(null)}>
          <Pressable style={styles.backdrop} onPress={() => setIosMode(null)} />
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle}>{iosMode === 'date' ? 'When did you feel it?' : 'At what time?'}</Text>
            {iosMode ? (
              <DateTimePicker
                value={iosTemp}
                mode={iosMode}
                display={iosMode === 'date' ? 'inline' : 'spinner'}
                maximumDate={iosMode === 'date' ? maximumDate : undefined}
                onChange={(_e, d) => d && setIosTemp(d)}
                accentColor={colors.primary}
                themeVariant="light"
              />
            ) : null}
            <PrimaryButton label="Done" onPress={confirmIos} />
          </View>
        </Modal>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row' },
  field: {
    flex: 1.3,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    minHeight: 52,
  },
  fieldTime: { flex: 1, marginLeft: spacing.sm },
  pressed: { opacity: 0.8 },
  fieldText: { ...typography.body, fontWeight: '600', flex: 1, marginHorizontal: spacing.sm },
  error: { ...typography.caption, color: colors.danger, marginTop: spacing.sm },
  backdrop: { flex: 1, backgroundColor: colors.overlay },
  sheet: {
    backgroundColor: colors.card,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    padding: spacing.xl,
    paddingBottom: spacing.xxxl,
  },
  sheetTitle: { ...typography.h3, marginBottom: spacing.md },
});
