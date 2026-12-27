import { router } from 'expo-router';
import { Text, View } from 'react-native';
import { formatRupees } from '@attloc/shared';
import { formatDate } from '../../lib/api';
import { ConsentView, type ConsentInfo } from '../../lib/consent';
import { fullName, useLoad, type Child } from '../../lib/parent';
import { useSession } from '../../lib/session';
import { Button, Card, colors, ErrorText, H2, Loading, Muted, s, Screen } from '../../lib/ui';

/** Parent home: the consent step on first use (CR-01), then the children. */
export default function Children() {
  const consent = useLoad<ConsentInfo>('/v1/parent/consent');
  if (!consent.data) {
    return <Screen>{consent.error ? <ErrorText>{consent.error}</ErrorText> : <Loading />}</Screen>;
  }
  if (consent.data.needed) {
    return <ConsentView info={consent.data} onDone={() => void consent.reload()} />;
  }
  return <ChildList />;
}

/** Each child's month and next fee due (FR-DSH-02). */
function ChildList() {
  const { data: kids, error } = useLoad<Child[]>('/v1/parent/children');
  const { signOut, me } = useSession();
  return (
    <Screen>
      <View style={s.row}>
        <Button kind="secondary" title="Notices" onPress={() => router.push('/notices')} />
        <Button kind="secondary" title="Concerns" onPress={() => router.push('/concerns')} />
        <Button kind="secondary" title="Privacy" onPress={() => router.push('/privacy')} />
        <Button kind="secondary" title="Help" onPress={() => router.push('/help')} />
      </View>
      <ErrorText>{error}</ErrorText>
      {!kids && !error && <Loading />}
      {kids?.length === 0 && (
        <Card>
          <Text>No children are linked to your number. Please ask the school office.</Text>
        </Card>
      )}
      {kids?.map((k) => (
        <Card key={k.id}>
          <H2>{fullName(k)}</H2>
          <Muted>
            Class {k.className ?? '—'} {k.sectionName ?? ''} · Adm. no {k.admissionNo}
          </Muted>
          {k.attendance.absentToday && (
            <Text style={{ color: colors.error }}>{k.firstName} was marked absent today.</Text>
          )}
          <View style={[s.row, { marginTop: 8 }]}>
            <View style={{ flex: 1, minWidth: 140 }}>
              <Muted>Attendance this month</Muted>
              <Text style={s.big}>
                {k.attendance.percent === null ? '—' : `${k.attendance.percent}%`}
              </Text>
              <Muted>
                {k.attendance.present} of {k.attendance.workingDays} school days
              </Muted>
            </View>
            <View style={{ flex: 1, minWidth: 140 }}>
              <Muted>Next fee due</Muted>
              {k.nextDue ? (
                <>
                  <Text style={s.big}>{formatRupees(k.nextDue.outstandingPaise)}</Text>
                  <Text style={{ color: k.overduePaise > 0 ? colors.error : colors.muted }}>
                    {k.nextDue.label}, {k.overduePaise > 0 ? 'was due' : 'due'}{' '}
                    {formatDate(k.nextDue.dueOn)}
                  </Text>
                </>
              ) : (
                <Text style={s.big}>Nothing due</Text>
              )}
            </View>
          </View>
          <View style={s.row}>
            <Button
              kind="secondary"
              title="Attendance"
              onPress={() => router.push(`/children/${k.id}/attendance`)}
            />
            <Button
              kind="secondary"
              title="Fees"
              onPress={() => router.push(`/children/${k.id}/fees`)}
            />
            <Button
              kind="secondary"
              title="Leave"
              onPress={() => router.push(`/children/${k.id}/leave`)}
            />
          </View>
        </Card>
      ))}
      <Muted>Signed in as {me?.user.mobile}</Muted>
      <Button
        kind="link"
        title="Sign out"
        onPress={() => void signOut().then(() => router.replace('/'))}
      />
    </Screen>
  );
}
