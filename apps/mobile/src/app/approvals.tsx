import { useState } from 'react';
import { Text, View } from 'react-native';
import { api, errorText } from '../lib/api';
import { useLoad } from '../lib/parent';
import { Button, Card, ErrorText, Field, H2, Loading, Muted, s, Screen } from '../lib/ui';

interface Phone {
  id: string;
  staffName: string;
  deviceName: string | null;
  createdAt: string;
}
interface StaffLeave {
  id: string;
  staffName: string;
  leaveTypeName: string;
  fromDate: string;
  toDate: string;
  dayPart: string;
  days: number;
  lossOfPayDays: number;
  reason: string;
  status: string;
  classTeacherOf: { sectionId: string }[];
}
const show = (d: string) => d.split('-').reverse().join('-');

/** Admin approvals on the phone (H1 office app): check-in phones and staff leave. */
export default function Approvals() {
  const phones = useLoad<{ devices: Phone[] }>('/v1/checkin/devices?status=pending_approval');
  const leave = useLoad<{ requests: StaffLeave[] }>('/v1/staff-leave?status=waiting');
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [fail, setFail] = useState('');

  async function act(path: string, body: object, after: () => Promise<void>) {
    setFail('');
    try {
      await api('POST', path, body);
      setRejecting(null);
      setNote('');
      await after();
    } catch (err) {
      setFail(errorText(err));
    }
  }

  return (
    <Screen>
      <ErrorText>{fail || phones.error || leave.error}</ErrorText>
      <H2>Check-in phones</H2>
      {!phones.data && !phones.error && <Loading />}
      {phones.data?.devices.length === 0 && <Muted>No phones waiting.</Muted>}
      {phones.data?.devices.map((d) => (
        <Card key={d.id}>
          <Text style={{ fontWeight: '600' }}>{d.staffName}</Text>
          <Muted>
            {d.deviceName ?? 'Phone'} · asked {show(d.createdAt.slice(0, 10))}
          </Muted>
          <Muted>Approve only if this is their own phone.</Muted>
          <View style={s.row}>
            <Button
              title="Approve"
              onPress={() =>
                void act(`/v1/checkin/devices/${d.id}/decide`, { approve: true }, phones.reload)
              }
            />
            <Button
              kind="secondary"
              title="Reject"
              onPress={() =>
                void act(`/v1/checkin/devices/${d.id}/decide`, { approve: false }, phones.reload)
              }
            />
          </View>
        </Card>
      ))}

      <H2>Staff leave</H2>
      {!leave.data && !leave.error && <Loading />}
      {leave.data?.requests.length === 0 && <Muted>No staff leave waiting.</Muted>}
      {leave.data?.requests.map((r) => (
        <Card key={r.id}>
          <Text style={{ fontWeight: '600' }}>
            {r.staffName} · {r.leaveTypeName}
          </Text>
          <Text>
            {show(r.fromDate)}
            {r.toDate !== r.fromDate ? ` to ${show(r.toDate)}` : ''}
            {r.dayPart !== 'full' ? ' (half day)' : ''} · {Number(r.days)} day
            {Number(r.days) === 1 ? '' : 's'}
            {Number(r.lossOfPayDays) > 0 ? ` (${Number(r.lossOfPayDays)} loss of pay)` : ''}
          </Text>
          <Text>{r.reason}</Text>
          {r.classTeacherOf.length > 0 && (
            <Muted>Class teacher: pick a cover teacher on the Attloc website if needed.</Muted>
          )}
          {rejecting === r.id ? (
            <>
              <Field label="Reason for rejecting" value={note} onChangeText={setNote} />
              <View style={s.row}>
                <Button
                  title="Reject"
                  disabled={note.trim().length < 3}
                  onPress={() =>
                    void act(
                      `/v1/staff-leave/${r.id}/decide`,
                      { approve: false, note },
                      leave.reload,
                    )
                  }
                />
                <Button kind="secondary" title="Back" onPress={() => setRejecting(null)} />
              </View>
            </>
          ) : (
            <View style={s.row}>
              <Button
                title="Approve"
                onPress={() =>
                  void act(`/v1/staff-leave/${r.id}/decide`, { approve: true }, leave.reload)
                }
              />
              <Button kind="secondary" title="Reject" onPress={() => setRejecting(r.id)} />
            </View>
          )}
        </Card>
      ))}
    </Screen>
  );
}
