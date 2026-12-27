import { useState } from 'react';
import { Text, View } from 'react-native';
import { api, errorText } from '../lib/api';
import { OpenFile } from '../lib/files';
import { useLoad } from '../lib/parent';
import { Button, Card, ErrorText, Field, Loading, Muted, s, Screen } from '../lib/ui';

interface Request {
  id: string;
  studentName: string;
  className: string | null;
  sectionName: string | null;
  fromDate: string;
  toDate: string;
  dayPart: string;
  reason: string;
  hasAttachment?: boolean;
  status: string;
  appliedByName: string | null;
}
const show = (d: string) => d.split('-').reverse().join('-');

/** Student leave waiting for the class teacher (FR-ATT-07). */
export default function LeaveRequests() {
  const { data, error, reload } = useLoad<{ requests: Request[] }>(
    '/v1/leave-requests?status=waiting',
  );
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [actError, setActError] = useState('');
  async function decide(id: string, approve: boolean) {
    setActError('');
    try {
      await api(
        'POST',
        `/v1/leave-requests/${id}/decide`,
        approve ? { approve } : { approve, note },
      );
      setRejecting(null);
      setNote('');
      await reload();
    } catch (err) {
      setActError(errorText(err));
    }
  }
  const waiting = data?.requests.filter((r) => r.status === 'waiting') ?? [];
  return (
    <Screen>
      <ErrorText>{error || actError}</ErrorText>
      {!data && !error && <Loading />}
      {data && waiting.length === 0 && <Muted>No leave waiting for you.</Muted>}
      {waiting.map((r) => (
        <Card key={r.id}>
          <Text style={{ fontWeight: '600' }}>
            {r.studentName} · {r.className} {r.sectionName}
          </Text>
          <Text>
            {show(r.fromDate)}
            {r.toDate !== r.fromDate ? ` to ${show(r.toDate)}` : ''}
            {r.dayPart !== 'full' ? ' (half day)' : ''}
          </Text>
          <Text>{r.reason}</Text>
          {r.hasAttachment && (
            <OpenFile path={`/v1/leave-requests/${r.id}/attachment`} label="Open the note" />
          )}
          {r.appliedByName && <Muted>Asked by {r.appliedByName}</Muted>}
          {rejecting === r.id ? (
            <>
              <Field label="Why not? (the parent sees this)" value={note} onChangeText={setNote} />
              <View style={s.row}>
                <Button
                  title="Send"
                  disabled={!note.trim()}
                  onPress={() => void decide(r.id, false)}
                />
                <Button kind="link" title="Back" onPress={() => setRejecting(null)} />
              </View>
            </>
          ) : (
            <View style={s.row}>
              <Button title="Approve" onPress={() => void decide(r.id, true)} />
              <Button kind="secondary" title="Not approved" onPress={() => setRejecting(r.id)} />
            </View>
          )}
        </Card>
      ))}
    </Screen>
  );
}
