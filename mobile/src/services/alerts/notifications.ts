/* eslint-disable import/namespace -- the Android* enums are re-exported with `export *` from
   expo-notifications/build/NotificationChannelManager.types (checked); the rule does not follow it. */
import { isRunningInExpoGo } from 'expo';
import * as Notifications from 'expo-notifications';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { openCriticalAlert, parseCriticalAlert } from './criticalAlert';

/** Android channel for emergency alerts: siren sound, max importance, vibration. */
export const CRITICAL_CHANNEL_ID = 'fako-critical';
/** Android channel for ordinary alerts and updates (docs/mobile-api.md §5). */
export const ALERTS_CHANNEL_ID = 'fako-alerts';
/** File name registered by the expo-notifications config plugin (app.json → sounds). */
export const CRITICAL_SOUND_FILE = 'emergency.wav';

const supported = Platform.OS === 'android' || Platform.OS === 'ios';
let initialized = false;

function criticalFromNotification(notification: Notifications.Notification) {
  const content = notification.request?.content;
  if (!content) return null;
  return parseCriticalAlert(content.data, { title: content.title, body: content.body, date: notification.date });
}

/**
 * Call once at startup. Sets the foreground behaviour and creates the Android channels.
 * Safe on web and in Expo Go: unsupported calls are skipped or caught.
 * Custom channel sounds and remote push need a development build (see README).
 */
export async function initNotificationsAsync(): Promise<void> {
  if (!supported || initialized) return;
  initialized = true;
  try {
    Notifications.setNotificationHandler({
      handleNotification: async (notification) => {
        // A critical alert opens the full-screen alert (with its siren) instead of a banner.
        const critical = criticalFromNotification(notification) !== null;
        return critical
          ? { shouldShowBanner: false, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }
          : { shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false };
      },
    });
  } catch (error) {
    console.warn('[notifications] handler not set', error);
  }

  if (Platform.OS === 'android') {
    try {
      await Notifications.setNotificationChannelAsync(CRITICAL_CHANNEL_ID, {
        name: 'Emergency alerts',
        description: 'Fako Watch emergency alerts with a loud siren.',
        importance: Notifications.AndroidImportance.MAX,
        sound: CRITICAL_SOUND_FILE,
        enableVibrate: true,
        vibrationPattern: [0, 800, 400, 800, 400, 800],
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
        bypassDnd: true,
        audioAttributes: {
          usage: Notifications.AndroidAudioUsage.ALARM,
          contentType: Notifications.AndroidAudioContentType.SONIFICATION,
        },
      });
      await Notifications.setNotificationChannelAsync(ALERTS_CHANNEL_ID, {
        name: 'Alerts and updates',
        importance: Notifications.AndroidImportance.HIGH,
        enableVibrate: true,
      });
    } catch (error) {
      console.warn('[notifications] channels not created', error);
    }
  }

  // TODO(register-device): when the `register-device` Edge Function is deployed (docs/mobile-api.md §3.5),
  // get the token here with Notifications.getExpoPushTokenAsync({ projectId }) — development build only, it
  // throws in Expo Go on Android — and send it with the user's language and neighbourhood after sign-in.
  // Call `unregister-device` before sign-out. Not implemented yet on purpose.
}

const handled = new Set<string>();

function openOnce(notification: Notifications.Notification): void {
  const id = notification.request.identifier;
  if (handled.has(id)) return;
  const payload = criticalFromNotification(notification);
  if (!payload) return;
  handled.add(id);
  openCriticalAlert(payload);
}

/**
 * Opens the critical alert screen when a critical alert arrives in the foreground, when one is tapped,
 * or when a tap launched the app. Mount it next to the root navigator; `enabled` waits for it.
 */
export function useCriticalAlertObserver(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || !supported) return;
    let mounted = true;

    Notifications.getLastNotificationResponseAsync()
      .then((response) => {
        if (!mounted || !response) return;
        openOnce(response.notification);
        return Notifications.clearLastNotificationResponseAsync();
      })
      .catch(() => undefined);

    const received = Notifications.addNotificationReceivedListener((notification) => openOnce(notification));
    const tapped = Notifications.addNotificationResponseReceivedListener((response) => openOnce(response.notification));
    return () => {
      mounted = false;
      received.remove();
      tapped.remove();
    };
  }, [enabled]);
}

/**
 * Demo only: schedules a LOCAL critical-alert notification (nothing goes to the server), to test the
 * foreground and tap paths. Returns false when notifications are not allowed or not supported.
 */
export async function scheduleDemoCriticalNotificationAsync(delaySeconds = 10): Promise<boolean> {
  if (!supported) return false;
  const current = await Notifications.getPermissionsAsync();
  const permission = current.granted ? current : await Notifications.requestPermissionsAsync();
  if (!permission.granted) return false;
  await Notifications.scheduleNotificationAsync({
    content: {
      title: 'FAKO ALERT – DEMO',
      body: 'This is a test of the Fako Watch emergency alert. There is no real danger.',
      data: { type: 'alert', critical: true, demo: true, level: 4, event_id: 'demo', message_id: `demo-${Date.now()}` },
      // iOS plays the bundled siren in a development build; Android uses the channel sound.
      sound: isRunningInExpoGo() ? true : CRITICAL_SOUND_FILE,
      priority: Notifications.AndroidNotificationPriority.MAX,
    },
    trigger: { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: delaySeconds, channelId: CRITICAL_CHANNEL_ID },
  });
  return true;
}
