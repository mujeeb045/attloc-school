import * as Notifications from 'expo-notifications';
import { router, Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { screenFor } from '../lib/push';
import { SessionProvider } from '../lib/session';

export default function RootLayout() {
  // Tapping a notification opens the screen it is about.
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = Notifications.addNotificationResponseReceivedListener((r) => {
      const link = r.notification.request.content.data?.link;
      router.push(screenFor(typeof link === 'string' ? link : undefined) as never);
    });
    return () => sub.remove();
  }, []);
  return (
    <SessionProvider>
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerTintColor: '#0b6e99' }}>
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="sign-in" options={{ title: 'Sign in' }} />
        <Stack.Screen name="children/index" options={{ title: 'My children' }} />
        <Stack.Screen name="children/[id]/attendance" options={{ title: 'Attendance' }} />
        <Stack.Screen name="children/[id]/fees" options={{ title: 'Fees' }} />
        <Stack.Screen name="children/[id]/pay" options={{ title: 'Pay fees' }} />
        <Stack.Screen name="children/[id]/leave" options={{ title: 'Leave' }} />
        <Stack.Screen name="notices" options={{ title: 'Notices' }} />
        <Stack.Screen name="concerns/index" options={{ title: 'Concerns' }} />
        <Stack.Screen name="concerns/[id]" options={{ title: 'Concern' }} />
        <Stack.Screen name="staff" options={{ title: 'Attloc' }} />
        <Stack.Screen name="attendance/[id]" options={{ title: 'Mark attendance' }} />
        <Stack.Screen name="leave-requests" options={{ title: 'Leave requests' }} />
        <Stack.Screen name="checkin" options={{ title: 'Check in' }} />
        <Stack.Screen name="approvals" options={{ title: 'Approvals' }} />
        <Stack.Screen name="privacy" options={{ title: 'Privacy' }} />
        <Stack.Screen name="help" options={{ title: 'Help' }} />
      </Stack>
    </SessionProvider>
  );
}
