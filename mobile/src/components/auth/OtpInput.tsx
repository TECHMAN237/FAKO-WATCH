import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { colors, radius } from '@/theme';

interface OtpInputProps {
  length?: number;
  value: string;
  onChange: (code: string) => void;
  error?: boolean;
  autoFocus?: boolean;
}

/** Six boxes backed by a single hidden input so paste and SMS autofill work. */
export function OtpInput({ length = 6, value, onChange, error = false, autoFocus = true }: OtpInputProps) {
  const inputRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (autoFocus) {
      const t = setTimeout(() => inputRef.current?.focus(), 250);
      return () => clearTimeout(t);
    }
  }, [autoFocus]);

  const digits = value.split('').slice(0, length);

  return (
    <Pressable onPress={() => inputRef.current?.focus()} accessibilityLabel="Verification code" style={styles.row}>
      {Array.from({ length }).map((_, i) => {
        const active = focused && i === Math.min(digits.length, length - 1);
        return (
          <View key={i} style={[styles.box, active && styles.boxActive, error && styles.boxError]}>
            <Text style={styles.digit}>{digits[i] ?? ''}</Text>
          </View>
        );
      })}
      <TextInput
        ref={inputRef}
        value={value}
        onChangeText={(t) => onChange(t.replace(/\D+/g, '').slice(0, length))}
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        autoComplete="sms-otp"
        maxLength={length}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={styles.hidden}
        caretHidden
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // Boxes share the width (6 or 8 digits fit a small phone), at most 48 wide.
  row: { flexDirection: 'row', justifyContent: 'center', gap: 6 },
  box: {
    flex: 1,
    maxWidth: 48,
    height: 58,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxActive: { borderColor: colors.primary },
  boxError: { borderColor: colors.danger },
  digit: { fontSize: 24, fontWeight: '700', color: colors.text },
  hidden: { position: 'absolute', opacity: 0, width: 1, height: 1 },
});
