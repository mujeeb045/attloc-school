import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { api } from './api';

/*
 * Push notifications (CHG-03, app first). The phone's Firebase token is saved on this
 * sign-in's session; the worker sends to it. Needs the Firebase project file
 * (google-services.json) in the Android build (WBS 1.5.1); until then there is no token
 * and messages show as "no app" for fallback.
 */

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

const save = (token: string | null) => api('PUT', '/v1/auth/push-token', { token });

/** Asks for permission (Android 13+) and saves this phone's push token. Never throws. */
export async function registerPush(): Promise<() => void> {
  if (Platform.OS !== 'android') return () => undefined;
  try {
    await Notifications.setNotificationChannelAsync('default', {
      name: 'School messages',
      importance: Notifications.AndroidImportance.HIGH,
    });
    let perm = await Notifications.getPermissionsAsync();
    if (!perm.granted && perm.canAskAgain) perm = await Notifications.requestPermissionsAsync();
    if (!perm.granted) return () => undefined;
    const t = await Notifications.getDevicePushTokenAsync();
    await save(String(t.data));
    const sub = Notifications.addPushTokenListener((next) => void save(String(next.data)));
    return () => sub.remove();
  } catch {
    // No Firebase set up in this build, or no network: try again next start.
    return () => undefined;
  }
}

/** App screen for a message's web link (e.g. /notices, /concerns/<id>). */
export function screenFor(link: string | undefined): string {
  if (!link) return '/';
  if (link.startsWith('/concerns/')) return link;
  for (const p of ['/notices', '/concerns', '/leave-requests', '/children']) {
    if (link.startsWith(p)) return p;
  }
  return '/';
}
