/* eslint-disable import/namespace -- the Android* enums are re-exported with `export *` from
   expo-notifications/build/NotificationChannelManager.types (checked); the rule does not follow it. */
import { isRunningInExpoGo } from 'expo';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { callFunction, getBackendSession } from '@/services/backend/session';
import { localStore } from '@/services/storage/localStore';
import { STORAGE_KEYS } from '@/services/storage/keys';
import { Language, ZoneId } from '@/types/models';
import { openCriticalAlert, parseCriticalAlert } from './criticalAlert';
import { DANGER_CHANNEL_ID, parseDangerAlert, parseDangerCancel } from './dangerAlert';
import { handleDangerAlert, handleDangerCancel } from './dangerAlertRuntime';

/** Android channel for emergency alerts: siren sound, max importance, vibration. */
export const CRITICAL_CHANNEL_ID = 'fako-critical';
/** Android channel for ordinary alerts and updates (docs/mobile-api.md §5). */
export const ALERTS_CHANNEL_ID = 'fako-alerts';
/** File name registered by the expo-notifications config plugin (app.json → sounds). */
export const CRITICAL_SOUND_FILE = 'emergency.wav';
export { DANGER_CHANNEL_ID };

/**
 * iOS Critical Alerts (sound even in silent mode / Do Not Disturb) need a special entitlement that Apple grants
 * on request (com.apple.developer.usernotifications.critical-alerts). Fako Watch does not have it, so this stays
 * false and danger alerts use time-sensitive notifications with the custom sound. Turning this on without the
 * entitlement does nothing useful: iOS ignores the critical-alert request. See docs/mobile-alerts.md.
 */
export const CRITICAL_ALERTS_ENTITLEMENT = false;

const supported = Platform.OS === 'android' || Platform.OS === 'ios';
let initialized = false;

function criticalFromNotification(notification: Notifications.Notification) {
  const content = notification.request?.content;
  if (!content) return null;
  return parseCriticalAlert(content.data, { title: content.title, body: content.body, date: notification.date });
}

function dangerFromNotification(notification: Notifications.Notification) {
  const data = notification.request?.content?.data;
  return parseDangerAlert(data, new Date(notification.date || Date.now()).toISOString());
}

/** Permission request used everywhere (Android 13+ POST_NOTIFICATIONS; iOS alert + sound). */
export async function requestAlertPermissionsAsync(): Promise<Notifications.NotificationPermissionsStatus> {
  return Notifications.requestPermissionsAsync({
    ios: { allowAlert: true, allowSound: true, allowBadge: false, allowCriticalAlerts: CRITICAL_ALERTS_ENTITLEMENT },
  });
}

/** Whether notifications (and so the alarm while the app is closed) are allowed. False on web. */
export async function alertPermissionGrantedAsync(): Promise<boolean> {
  if (!supported) return false;
  try {
    return (await Notifications.getPermissionsAsync()).granted;
  } catch {
    return false;
  }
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
        // A critical or danger alert opens the full-screen alert (with its siren) instead of a banner.
        const critical = criticalFromNotification(notification) !== null || dangerFromNotification(notification) !== null;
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
      // Danger alerts sent from the Alerts page ("Send alert"): same siren, alarm audio stream, bypasses DND when
      // the user allows it (Settings → Danger alerts → Alarm settings).
      await Notifications.setNotificationChannelAsync(DANGER_CHANNEL_ID, {
        name: 'Danger alerts',
        description: 'Loud alarm for Fako Watch danger alerts in your area.',
        importance: Notifications.AndroidImportance.MAX,
        sound: CRITICAL_SOUND_FILE,
        enableVibrate: true,
        vibrationPattern: [0, 1000, 500, 1000, 500, 1000, 500, 1000],
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
        bypassDnd: true,
        enableLights: true,
        lightColor: '#FF0000',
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

  // Push tokens are registered after sign-in by registerPushDeviceAsync (AuthProvider).
}

export type PushRegistration = { status: 'registered'; token: string } | { status: 'skipped'; reason: string };

function easProjectId(): string | undefined {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
  return extra?.eas?.projectId ?? (Constants as unknown as { easConfig?: { projectId?: string } }).easConfig?.projectId;
}

/**
 * Sends this phone's Expo push token to `register-device` (docs/mobile-api.md §3.5). Call at start when signed
 * out and after every sign-in. Skipped, with the reason, where remote push cannot work: Expo Go on Android (removed in
 * SDK 53), no EAS projectId in app.json, or notifications not allowed. Never throws.
 */
export async function registerPushDeviceAsync(language: Language, neighbourhood?: ZoneId): Promise<PushRegistration> {
  const skip = (reason: string): PushRegistration => {
    console.log(`[push] device not registered: ${reason}`);
    return { status: 'skipped', reason };
  };
  if (!supported) return skip('not a phone');
  // Signed in or not: a phone without an account is registered too and receives every danger alert.
  if (Platform.OS === 'android' && isRunningInExpoGo()) return skip('Expo Go on Android cannot receive remote push; use a development build');
  const projectId = easProjectId();
  if (!projectId) return skip('no EAS projectId in app.json (run `npx eas-cli init` once)');
  try {
    const current = await Notifications.getPermissionsAsync();
    const permission = current.granted ? current : await requestAlertPermissionsAsync();
    if (!permission.granted) return skip('notifications are not allowed on this phone');
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
    await callFunction('register-device', {
      method: 'POST',
      body: {
        pushToken: token,
        provider: 'expo',
        platform: Platform.OS,
        language,
        ...(neighbourhood ? { neighbourhood } : {}),
        appVersion: Constants.expoConfig?.version ?? '1.0.0',
      },
    });
    await localStore.set(STORAGE_KEYS.pushToken, token);
    console.log('[push] device registered');
    return { status: 'registered', token };
  } catch (error) {
    return skip(error instanceof Error ? error.message : 'registration failed');
  }
}

/** Calls `unregister-device` for the token registered at sign-in. Call BEFORE signing out. Never throws. */
export async function unregisterPushDeviceAsync(): Promise<void> {
  const token = await localStore.get<string>(STORAGE_KEYS.pushToken);
  if (!token) return;
  try {
    if (getBackendSession()) {
      await callFunction('unregister-device', { method: 'POST', body: { pushToken: token }, requireAuth: true, timeoutMs: 8_000 });
    }
  } catch (error) {
    console.warn('[push] unregister failed', error);
  } finally {
    await localStore.remove(STORAGE_KEYS.pushToken);
  }
}

const handled = new Set<string>();

/**
 * Routes one notification: danger alert → danger screen (dedupe by alert id in dangerAlertRuntime), "all clear"
 * → stops it, critical/demo alert → critical screen. `tapped` = the user opened it (or it launched the app).
 */
function openOnce(notification: Notifications.Notification, tapped: boolean): void {
  const data = notification.request?.content?.data;
  const cancelId = parseDangerCancel(data);
  if (cancelId) {
    void handleDangerCancel(cancelId);
    return;
  }
  const danger = dangerFromNotification(notification);
  if (danger) {
    void handleDangerAlert(danger, tapped ? 'tap' : 'push');
    return;
  }
  const id = notification.request.identifier;
  if (handled.has(id)) return;
  const payload = criticalFromNotification(notification);
  if (!payload) return;
  handled.add(id);
  openCriticalAlert(payload);
}

/**
 * Opens the critical or danger alert screen when such an alert arrives in the foreground, when one is tapped,
 * or when a tap launched the app; applies "all clear". Mount it next to the root navigator; `enabled` waits for it.
 */
export function useCriticalAlertObserver(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || !supported) return;
    let mounted = true;

    Notifications.getLastNotificationResponseAsync()
      .then((response) => {
        if (!mounted || !response) return;
        openOnce(response.notification, true);
        return Notifications.clearLastNotificationResponseAsync();
      })
      .catch(() => undefined);

    const received = Notifications.addNotificationReceivedListener((notification) => openOnce(notification, false));
    const tapped = Notifications.addNotificationResponseReceivedListener((response) => openOnce(response.notification, true));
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
  const permission = current.granted ? current : await requestAlertPermissionsAsync();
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
