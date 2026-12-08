import { CloudOff } from 'lucide-react-native';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Card } from '@/components/ui/Card';
import { colors, spacing, typography } from '@/theme';
import { ActivityStatus } from '@/types/models';
import { formatDateTimeShort } from '@/utils/date';
import { ConfidenceIndicator } from './ConfidenceIndicator';
import { SeismicIcon } from './SeismicIcon';

interface ActivityLevelCardProps {
  status: ActivityStatus;
  /** Offline or last refresh failed: say the level shown is the last known one. */
  stale?: boolean;
}

/**
 * Summary card below the hero carousel: Activity Level (1–5) with its classification on the left,
 * Confidence (%) in a circular indicator on the right. The two values are never mixed.
 */
export function ActivityLevelCard({ status, stale }: ActivityLevelCardProps) {
  return (
    <View>
      <Card style={styles.card}>
        <View style={styles.row}>
          <View style={styles.left}>
            <Text style={styles.caption}>Current Activity</Text>
            <View style={styles.levelRow}>
              <SeismicIcon size={20} framed frameColor={colors.primarySoft} />
              <View style={styles.levelTexts}>
                <Text style={styles.level}>
                  Level {status.level}
                  <Text style={styles.levelOutOf}> / 5</Text>
                </Text>
                <Text style={styles.classification}>{status.classification}</Text>
              </View>
            </View>
          </View>
          {/* No confirmed event (calm): the backend gives no confidence, so none is shown. */}
          {typeof status.confidence === 'number' ? <ConfidenceIndicator value={status.confidence} size={92} /> : null}
        </View>
      </Card>
      <Text style={styles.summary}>{status.summary}</Text>
      <Text style={styles.updated}>Last update: {formatDateTimeShort(status.updatedAt)}</Text>
      {stale ? (
        <View style={styles.staleRow} accessibilityLiveRegion="polite">
          <CloudOff size={14} color={colors.textSecondary} />
          <Text style={styles.stale}>Not up to date: showing the last saved activity.</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { paddingVertical: spacing.lg },
  row: { flexDirection: 'row', alignItems: 'center' },
  left: { flex: 1, paddingRight: spacing.md },
  caption: { ...typography.caption, marginBottom: spacing.sm },
  levelRow: { flexDirection: 'row', alignItems: 'center' },
  levelTexts: { marginLeft: spacing.md },
  level: { fontSize: 24, fontWeight: '800', color: colors.text, letterSpacing: -0.4 },
  levelOutOf: { fontSize: 16, fontWeight: '600', color: colors.textSecondary },
  classification: { fontSize: 14, fontWeight: '700', color: colors.primary, marginTop: 2 },
  summary: { ...typography.body, marginTop: spacing.md, color: colors.text },
  updated: { ...typography.caption, marginTop: spacing.xs },
  staleRow: { flexDirection: 'row', alignItems: 'center', marginTop: spacing.xs },
  stale: { ...typography.caption, fontWeight: '700', color: colors.textSecondary, marginLeft: 6 },
});
