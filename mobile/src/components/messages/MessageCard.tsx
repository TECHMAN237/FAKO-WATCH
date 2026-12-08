import { CalendarDays, CheckCircle2, ChevronRight, FileText } from 'lucide-react-native';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SeismicIcon } from '@/components/activity/SeismicIcon';
import { Badge } from '@/components/ui/Badge';
import { colors, radius, shadows, spacing, typography } from '@/theme';
import { zoneNames } from '@/data/zones';
import { AppMessage } from '@/types/models';
import { formatDateTimeShort } from '@/utils/date';

interface MessageCardProps {
  message: AppMessage;
  onPress: () => void;
}

function iconFor(n: AppMessage) {
  switch (n.kind) {
    case 'weekly':
      return (
        <View style={[styles.iconFrame, { backgroundColor: '#EEF2FA' }]}>
          <CalendarDays size={22} color="#3B5BA9" />
        </View>
      );
    case 'all_clear':
      return (
        <View style={[styles.iconFrame, { backgroundColor: colors.successSoft }]}>
          <CheckCircle2 size={22} color={colors.success} />
        </View>
      );
    case 'report_update':
      return (
        <View style={[styles.iconFrame, { backgroundColor: colors.primarySoft }]}>
          <FileText size={22} color={colors.primaryDeep} />
        </View>
      );
    case 'activity':
    default:
      return <SeismicIcon size={22} framed />;
  }
}

export function MessageCard({ message, onPress }: MessageCardProps) {
  const unread = !message.read;
  const isActivity = message.kind === 'activity' || message.kind === 'alert';
  const zones = message.zoneIds.length
    ? `${zoneNames(message.zoneIds.slice(0, 2))}${message.zoneIds.length > 2 ? ' +' + (message.zoneIds.length - 2) : ''} · `
    : '';
  const subtitle =
    message.kind === 'weekly'
      ? `${message.periodLabel ?? formatDateTimeShort(message.sentAt)} · Level ${message.activityLevel} of 5`
      : `${zones}${formatDateTimeShort(message.sentAt)}`;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${message.exercise ? 'Exercise, not a real alert. ' : ''}${message.title}, ${message.headline}${unread ? ', unread' : ''}`}
      onPress={onPress}
      style={({ pressed }) => [styles.card, shadows.card, isActivity && unread && styles.cardHighlight, pressed && styles.pressed]}
    >
      {iconFor(message)}
      <View style={styles.texts}>
        <View style={styles.titleRow}>
          {message.exercise ? <Badge label="EXERCISE" tone="neutral" style={styles.exercise} /> : null}
          <Text style={styles.title}>{message.title}</Text>
          {unread ? <View style={styles.unreadDot} /> : null}
        </View>
        <Text style={[styles.headline, isActivity && styles.headlineOrange]} numberOfLines={1}>
          {message.headline}
        </Text>
        <Text style={styles.meta} numberOfLines={1}>
          {subtitle}
        </Text>
      </View>
      <ChevronRight size={20} color={colors.textMuted} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  cardHighlight: { backgroundColor: colors.primarySofter, borderColor: '#F7D9C7' },
  pressed: { opacity: 0.9 },
  iconFrame: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  texts: { flex: 1, marginLeft: spacing.md, marginRight: spacing.sm },
  titleRow: { flexDirection: 'row', alignItems: 'center' },
  title: { ...typography.label, color: colors.text },
  unreadDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.primary, marginLeft: 6 },
  exercise: { marginRight: 6, paddingVertical: 2, paddingHorizontal: 6, borderWidth: 1, borderColor: colors.text },
  headline: { fontSize: 16, fontWeight: '700', color: colors.text, marginTop: 1 },
  headlineOrange: { color: colors.primaryDeep },
  meta: { ...typography.caption, marginTop: 2 },
});
