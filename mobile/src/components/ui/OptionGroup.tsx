import { Check } from 'lucide-react-native';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radius, spacing, typography } from '@/theme';
import { Option } from '@/data/reportOptions';

interface SingleProps<T extends string> {
  options: Option<T>[];
  value: T | null;
  onChange: (value: T) => void;
  layout?: 'list' | 'wrap';
}

/** Radio-style group rendered as rounded tiles. */
export function SingleChoiceGroup<T extends string>({ options, value, onChange, layout = 'list' }: SingleProps<T>) {
  return (
    <View style={layout === 'wrap' ? styles.wrap : undefined}>
      {options.map((o) => {
        const selected = value === o.value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            onPress={() => onChange(o.value)}
            style={({ pressed }) => [styles.tile, layout === 'wrap' && styles.tileWrap, selected && styles.tileSelected, pressed && styles.pressed]}
          >
            <View style={styles.texts}>
              <Text style={[styles.label, selected && styles.labelSelected]}>{o.label}</Text>
              {o.hint && layout === 'list' ? <Text style={styles.hint}>{o.hint}</Text> : null}
            </View>
            <View style={[styles.radio, selected && styles.radioSelected]}>{selected ? <View style={styles.radioDot} /> : null}</View>
          </Pressable>
        );
      })}
    </View>
  );
}

interface MultiProps<T extends string> {
  options: Option<T>[];
  value: T[];
  onChange: (value: T[]) => void;
}

/** Checkbox-style group rendered as pills that wrap. */
export function MultiChoiceGroup<T extends string>({ options, value, onChange }: MultiProps<T>) {
  const toggle = (v: T) => {
    if (value.includes(v)) onChange(value.filter((x) => x !== v));
    else onChange([...value, v]);
  };
  return (
    <View style={styles.wrap}>
      {options.map((o) => {
        const selected = value.includes(o.value);
        return (
          <Pressable
            key={o.value}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: selected }}
            onPress={() => toggle(o.value)}
            style={({ pressed }) => [styles.pill, selected && styles.pillSelected, pressed && styles.pressed]}
          >
            <View style={[styles.checkbox, selected && styles.checkboxSelected]}>
              {selected ? <Check size={12} color={colors.white} strokeWidth={3} /> : null}
            </View>
            <Text style={[styles.pillLabel, selected && styles.pillLabelSelected]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -4 },
  tile: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: 13,
    marginBottom: spacing.sm,
  },
  tileWrap: { marginHorizontal: 4, marginBottom: spacing.sm },
  tileSelected: { borderColor: colors.primary, backgroundColor: colors.primarySofter },
  pressed: { opacity: 0.85 },
  texts: { flex: 1 },
  label: { ...typography.body, fontWeight: '600' },
  labelSelected: { color: colors.primaryDeep },
  hint: { ...typography.caption, marginTop: 1 },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: colors.borderStrong, alignItems: 'center', justifyContent: 'center' },
  radioSelected: { borderColor: colors.primary },
  radioDot: { width: 11, height: 11, borderRadius: 6, backgroundColor: colors.primary },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.pill,
    paddingVertical: 10,
    paddingLeft: 12,
    paddingRight: 16,
    margin: 4,
  },
  pillSelected: { borderColor: colors.primary, backgroundColor: colors.primarySofter },
  pillLabel: { fontSize: 14, fontWeight: '600', color: colors.text, marginLeft: 8 },
  pillLabelSelected: { color: colors.primaryDeep },
  checkbox: { width: 20, height: 20, borderRadius: 6, borderWidth: 2, borderColor: colors.borderStrong, alignItems: 'center', justifyContent: 'center' },
  checkboxSelected: { borderColor: colors.primary, backgroundColor: colors.primary },
});
