import { router } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { OfficeSummary } from '../lib/office';
import { useLoad } from '../lib/parent';
import { useSession } from '../lib/session';
import { Button, Card, colors, ErrorText, H2, Loading, Muted, s, Screen } from '../lib/ui';

interface Section {
  id: string;
  name: string;
  className: string;
  dayStatus: 'open' | 'submitted' | null;
  absent: number | null;
  late: number | null;
  leave: number | null;
  students: number;
  offReason: string | null;
}

/** Teacher home (FR-DSH-03): my sections and whether today is marked. */
export default function StaffHome() {
  const { data, error } = useLoad<{ date: string; sections: Section[] }>('/v1/attendance/sections');
  const { me, roles, signOut } = useSession();
  return (
    <Screen>
      <H2>Hello, {me?.user.displayName ?? 'there'}</H2>
      <Button title="Check in / out" onPress={() => router.push('/checkin')} />
      {(roles.includes('admin') || roles.includes('accountant')) && (
        <OfficeSummary isAdmin={roles.includes('admin')} />
      )}
      <Muted>Today&apos;s attendance</Muted>
      <ErrorText>{error}</ErrorText>
      {!data && !error && <Loading />}
      {data?.sections.length === 0 && (
        <Card>
          <Text>You are not class teacher or cover teacher of any section today.</Text>
        </Card>
      )}
      {data?.sections.map((sec) => (
        <Pressable
          key={sec.id}
          accessibilityRole="button"
          disabled={!!sec.offReason}
          onPress={() => router.push(`/attendance/${sec.id}`)}
        >
          <Card>
            <Text style={{ fontWeight: '600', fontSize: 16 }}>
              Class {sec.className} {sec.name}
            </Text>
            {sec.offReason ? (
              <Muted>No school today: {sec.offReason}</Muted>
            ) : sec.dayStatus === 'submitted' ? (
              <Text style={{ color: colors.ok }}>
                Marked · {sec.absent ?? 0} absent, {sec.late ?? 0} late, {sec.leave ?? 0} on leave
              </Text>
            ) : (
              <Text style={{ color: colors.error }}>Not marked yet · {sec.students} students</Text>
            )}
          </Card>
        </Pressable>
      ))}
      <View style={s.row}>
        <Button
          kind="secondary"
          title="Leave requests"
          onPress={() => router.push('/leave-requests')}
        />
        <Button kind="secondary" title="Notices" onPress={() => router.push('/notices')} />
      </View>
      {roles.includes('parent') && (
        <Button kind="secondary" title="My children" onPress={() => router.push('/children')} />
      )}
      <Muted>
        Applying for your own leave, posting notices, fees and reports are on the Attloc website for
        now.
      </Muted>
      <Button kind="secondary" title="Help" onPress={() => router.push('/help')} />
      <Button
        kind="link"
        title="Sign out"
        onPress={() => void signOut().then(() => router.replace('/'))}
      />
    </Screen>
  );
}
