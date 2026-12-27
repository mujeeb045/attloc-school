import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { api, errorText, FormError } from '../../../lib/api';
import { useLoad } from '../../../lib/parent';
import { OpenFile, PhotoPicker } from '../../../lib/files';
import { Button, Card, ErrorText, Field, H2, Loading, Muted, s, Screen } from '../../../lib/ui';

interface LeaveRequest {
  id: string;
  fromDate: string;
  toDate: string;
  dayPart: 'full' | 'first_half' | 'second_half';
  reason: string;
  hasAttachment?: boolean;
  status: 'waiting' | 'approved' | 'rejected' | 'cancelled' | 'recorded';
  decisionNote: string | null;
}

const STATUS: Record<LeaveRequest['status'], string> = {
  waiting: 'Waiting for the class teacher',
  approved: 'Approved',
  rejected: 'Not approved',
  cancelled: 'Cancelled',
  recorded: 'Recorded by the school',
};
const show = (d: string) => d.split('-').reverse().join('-');
/** "21-12-2026" or "21/12/2026" to "2026-12-21". */
function toIso(text: string): string | null {
  const m = text.trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (!m) return null;
  return `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
}

/** A parent applies for leave; the class teacher decides (FR-ATT-07). */
export default function Leave() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, error, reload } = useLoad<{ requests: LeaveRequest[] }>(
    `/v1/leave-requests?studentId=${id}`,
  );
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ from: '', to: '', half: false, reason: '' });
  const [formError, setFormError] = useState('');
  const [note, setNote] = useState<string | null>(null);

  async function send() {
    setFormError('');
    try {
      const fromDate = toIso(form.from);
      const toDate = form.to ? toIso(form.to) : null;
      if (!fromDate || (form.to && !toDate)) throw new FormError('Write dates as DD-MM-YYYY.');
      await api('POST', `/v1/students/${id}/leave`, {
        fromDate,
        ...(toDate && !form.half ? { toDate } : {}),
        dayPart: form.half ? 'first_half' : 'full',
        reason: form.reason,
        ...(note ? { attachmentFileId: note } : {}),
      });
      setAdding(false);
      setNote(null);
      setForm({ from: '', to: '', half: false, reason: '' });
      await reload();
    } catch (err) {
      setFormError(errorText(err));
    }
  }

  async function cancel(r: LeaveRequest) {
    setFormError('');
    try {
      await api('POST', `/v1/leave-requests/${r.id}/cancel`);
      await reload();
    } catch (err) {
      setFormError(errorText(err));
    }
  }

  return (
    <Screen>
      {!adding && <Button title="Apply for leave" onPress={() => setAdding(true)} />}
      {adding && (
        <Card>
          <H2>Apply for leave</H2>
          <Field
            label="First day (DD-MM-YYYY)"
            value={form.from}
            onChangeText={(v) => setForm({ ...form, from: v })}
            keyboardType="numbers-and-punctuation"
          />
          {!form.half && (
            <Field
              label="Last day, if more than one"
              value={form.to}
              onChangeText={(v) => setForm({ ...form, to: v })}
              keyboardType="numbers-and-punctuation"
            />
          )}
          <View style={s.row}>
            <Button
              kind="secondary"
              title={form.half ? '✓ Half day (morning)' : 'Half day?'}
              onPress={() => setForm({ ...form, half: !form.half })}
            />
          </View>
          <Field
            label="Reason"
            value={form.reason}
            onChangeText={(v) => setForm({ ...form, reason: v })}
            multiline
          />
          <PhotoPicker
            kind="leave_document"
            label="Photo of a note or doctor's letter (optional)"
            fileId={note}
            onChange={setNote}
          />
          <Muted>The class teacher approves it; the days then show as Leave.</Muted>
          <Button title="Send to the class teacher" onPress={() => void send()} />
          <Button kind="link" title="Cancel" onPress={() => setAdding(false)} />
        </Card>
      )}
      <ErrorText>{formError || error}</ErrorText>
      {!data && !error && <Loading />}
      {data?.requests.length === 0 && <Muted>No leave this year.</Muted>}
      {data?.requests.map((r) => (
        <Card key={r.id}>
          <Text style={{ fontWeight: '600' }}>
            {show(r.fromDate)}
            {r.toDate !== r.fromDate ? ` to ${show(r.toDate)}` : ''}
            {r.dayPart !== 'full' ? ' (half day)' : ''}
          </Text>
          <Text>{r.reason}</Text>
          {r.hasAttachment && (
            <OpenFile path={`/v1/leave-requests/${r.id}/attachment`} label="Open the note" />
          )}
          <Muted>{STATUS[r.status]}</Muted>
          {r.decisionNote && <Muted>{r.decisionNote}</Muted>}
          {(r.status === 'waiting' || r.status === 'approved') && (
            <Button kind="link" title="Cancel this leave" onPress={() => void cancel(r)} />
          )}
        </Card>
      ))}
    </Screen>
  );
}
