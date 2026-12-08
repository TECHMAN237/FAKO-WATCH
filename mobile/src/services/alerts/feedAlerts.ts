import { isRunningInExpoGo } from 'expo';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { CriticalAlertPayload, openCriticalAlert } from './criticalAlert';
import { CRITICAL_CHANNEL_ID, CRITICAL_SOUND_FILE } from './notifications';

/**
 * A new critical message arrived through the feed poll while the app is open.
 * On iOS/Android, with notifications allowed: post an immediate local notification on 'fako-critical';
 * useCriticalAlertObserver (foreground listener) then opens the full-screen alert once.
 * Otherwise (web, permission refused, any error): open the full-screen alert directly.
 * Never both, so the alert screen is not stacked twice.
 */
export async function raiseCriticalAlertAsync(payload: CriticalAlertPayload): Promise<void> {
  if (Platform.OS === 'android' || Platform.OS === 'ios') {
    try {
      const permission = await Notifications.getPermissionsAsync();
      if (permission.granted) {
        await Notifications.scheduleNotificationAsync({
          content: {
            title: payload.demo ? 'FAKO ALERT – EXERCISE' : 'FAKO ALERT',
            body: payload.message ?? `Level ${payload.level} of 5`,
            data: {
              type: 'alert',
              critical: true,
              demo: payload.demo,
              level: payload.level,
              event_id: payload.eventId ?? null,
              message_id: payload.messageId ?? null,
            },
            sound: isRunningInExpoGo() ? true : CRITICAL_SOUND_FILE,
            priority: Notifications.AndroidNotificationPriority.MAX,
          },
          // Immediate; on Android on the emergency channel.
          trigger: Platform.OS === 'android' ? { channelId: CRITICAL_CHANNEL_ID } : null,
        });
        return;
      }
    } catch (error) {
      console.warn('[alerts] local critical notification failed, opening the screen directly', error);
    }
  }
  try {
    openCriticalAlert(payload);
  } catch (error) {
    console.warn('[alerts] could not open the critical alert screen', error);
  }
}
