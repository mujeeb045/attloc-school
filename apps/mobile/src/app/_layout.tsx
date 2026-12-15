import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SessionProvider } from '../lib/session';

export default function RootLayout() {
  return (
    <SessionProvider>
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerTintColor: '#0b6e99' }}>
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="sign-in" options={{ title: 'Sign in' }} />
        <Stack.Screen name="children/index" options={{ title: 'My children' }} />
        <Stack.Screen name="children/[id]/attendance" options={{ title: 'Attendance' }} />
        <Stack.Screen name="children/[id]/fees" options={{ title: 'Fees' }} />
        <Stack.Screen name="children/[id]/leave" options={{ title: 'Leave' }} />
        <Stack.Screen name="notices" options={{ title: 'Notices' }} />
        <Stack.Screen name="concerns/index" options={{ title: 'Concerns' }} />
        <Stack.Screen name="concerns/[id]" options={{ title: 'Concern' }} />
        <Stack.Screen name="staff" options={{ title: 'Attloc' }} />
        <Stack.Screen name="attendance/[id]" options={{ title: 'Mark attendance' }} />
        <Stack.Screen name="leave-requests" options={{ title: 'Leave requests' }} />
        <Stack.Screen name="checkin" options={{ title: 'Check in' }} />
      </Stack>
    </SessionProvider>
  );
}
