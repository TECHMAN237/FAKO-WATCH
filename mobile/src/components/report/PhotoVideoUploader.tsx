import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { Camera, Video, X, Play } from 'lucide-react-native';
import React, { useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radius, spacing, typography } from '@/theme';
import { ReportMedia } from '@/types/models';
import { createId } from '@/utils/id';
import { MAX_IMAGE_BYTES, MAX_MEDIA_ITEMS, MAX_VIDEO_BYTES, MAX_VIDEO_DURATION_MS } from '@/validation/report';

interface PhotoVideoUploaderProps {
  value: ReportMedia[];
  onChange: (next: ReportMedia[]) => void;
  error?: string;
}

function formatBytes(bytes?: number): string {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function validateAsset(asset: ImagePicker.ImagePickerAsset): string | null {
  const isVideo = asset.type === 'video';
  if (isVideo) {
    if (asset.fileSize && asset.fileSize > MAX_VIDEO_BYTES) return `Videos must be under ${formatBytes(MAX_VIDEO_BYTES)}.`;
    if (asset.duration && asset.duration > MAX_VIDEO_DURATION_MS) return 'Videos must be 60 seconds or shorter.';
  } else {
    if (asset.fileSize && asset.fileSize > MAX_IMAGE_BYTES) return `Photos must be under ${formatBytes(MAX_IMAGE_BYTES)}.`;
  }
  return null;
}

export function PhotoVideoUploader({ value, onChange, error }: PhotoVideoUploaderProps) {
  const [busy, setBusy] = useState<'photo' | 'video' | null>(null);
  const remaining = MAX_MEDIA_ITEMS - value.length;

  const pick = async (kind: 'photo' | 'video') => {
    if (remaining <= 0) {
      Alert.alert('Limit reached', `You can attach up to ${MAX_MEDIA_ITEMS} files.`);
      return;
    }
    setBusy(kind);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('Permission needed', 'Allow access to your photos and videos to add evidence to your report.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: kind === 'photo' ? ['images'] : ['videos'],
        allowsMultipleSelection: kind === 'photo',
        selectionLimit: kind === 'photo' ? remaining : 1,
        quality: 0.8,
        videoMaxDuration: MAX_VIDEO_DURATION_MS / 1000,
      });
      if (result.canceled) return;

      const accepted: ReportMedia[] = [];
      const rejected: string[] = [];
      for (const asset of result.assets.slice(0, remaining)) {
        const problem = validateAsset(asset);
        if (problem) {
          rejected.push(problem);
          continue;
        }
        accepted.push({
          id: createId('media'),
          uri: asset.uri,
          type: asset.type === 'video' ? 'video' : 'image',
          fileName: asset.fileName ?? undefined,
          mimeType: asset.mimeType ?? undefined,
          fileSize: asset.fileSize ?? undefined,
          durationMs: asset.duration ?? undefined,
          width: asset.width,
          height: asset.height,
        });
      }
      if (rejected.length) Alert.alert('Some files were skipped', Array.from(new Set(rejected)).join('\n'));
      if (accepted.length) onChange([...value, ...accepted]);
    } catch (e) {
      console.warn('[uploader] pick failed', e);
      Alert.alert('Could not open your library', 'Please try again.');
    } finally {
      setBusy(null);
    }
  };

  const takePhoto = async () => {
    if (remaining <= 0) return;
    setBusy('photo');
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('Permission needed', 'Allow camera access to take a photo.');
        return;
      }
      const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.8 });
      if (result.canceled) return;
      const asset = result.assets[0];
      const problem = validateAsset(asset);
      if (problem) {
        Alert.alert('File too large', problem);
        return;
      }
      onChange([
        ...value,
        {
          id: createId('media'),
          uri: asset.uri,
          type: 'image',
          fileName: asset.fileName ?? undefined,
          mimeType: asset.mimeType ?? undefined,
          fileSize: asset.fileSize ?? undefined,
          width: asset.width,
          height: asset.height,
        },
      ]);
    } catch (e) {
      console.warn('[uploader] camera failed', e);
    } finally {
      setBusy(null);
    }
  };

  const remove = (id: string) => onChange(value.filter((m) => m.id !== id));

  return (
    <View>
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          onPress={() => pick('photo')}
          onLongPress={takePhoto}
          disabled={busy !== null}
          style={({ pressed }) => [styles.action, pressed && styles.pressed, busy === 'photo' && styles.busy]}
        >
          <Camera size={22} color={colors.primary} />
          <Text style={styles.actionLabel}>Add photo</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => pick('video')}
          disabled={busy !== null}
          style={({ pressed }) => [styles.action, pressed && styles.pressed, busy === 'video' && styles.busy]}
        >
          <Video size={22} color={colors.primary} />
          <Text style={styles.actionLabel}>Add video</Text>
        </Pressable>
      </View>
      <Text style={styles.hint}>
        Up to {MAX_MEDIA_ITEMS} files · long-press “Add photo” to use the camera
      </Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}

      {value.length > 0 ? (
        <View style={styles.previews}>
          {value.map((m) => (
            <View key={m.id} style={styles.preview}>
              {m.type === 'image' ? (
                <Image source={{ uri: m.uri }} style={styles.previewImage} contentFit="cover" />
              ) : (
                <View style={[styles.previewImage, styles.videoPlaceholder]}>
                  <Play size={22} color={colors.white} fill={colors.white} />
                  {m.durationMs ? <Text style={styles.duration}>{Math.round(m.durationMs / 1000)}s</Text> : null}
                </View>
              )}
              <Pressable accessibilityRole="button" accessibilityLabel="Remove file" onPress={() => remove(m.id)} hitSlop={6} style={styles.remove}>
                <X size={14} color={colors.white} strokeWidth={3} />
              </Pressable>
              {m.fileSize ? <Text style={styles.size}>{formatBytes(m.fileSize)}</Text> : null}
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', marginHorizontal: -spacing.xs },
  action: {
    flex: 1,
    marginHorizontal: spacing.xs,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderStyle: 'dashed',
    borderRadius: radius.md,
    paddingVertical: spacing.lg,
    alignItems: 'center',
  },
  pressed: { opacity: 0.8 },
  busy: { opacity: 0.6 },
  actionLabel: { ...typography.label, marginTop: spacing.sm },
  hint: { ...typography.caption, marginTop: spacing.sm },
  error: { ...typography.caption, color: colors.danger, marginTop: spacing.xs },
  previews: { flexDirection: 'row', flexWrap: 'wrap', marginTop: spacing.md, marginHorizontal: -spacing.xs },
  preview: { width: 84, margin: spacing.xs },
  previewImage: { width: 84, height: 84, borderRadius: radius.sm, backgroundColor: colors.border },
  videoPlaceholder: { backgroundColor: '#3A322C', alignItems: 'center', justifyContent: 'center' },
  duration: { position: 'absolute', bottom: 4, right: 6, color: colors.white, fontSize: 10, fontWeight: '700' },
  remove: {
    position: 'absolute',
    top: -6,
    right: -6,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.text,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: colors.background,
  },
  size: { ...typography.caption, fontSize: 10, textAlign: 'center', marginTop: 2 },
});
