import { useState } from 'react';
import { Text } from 'react-native';
import { api, errorText } from '../lib/api';
import { NoticeText, Toggle, type ConsentInfo } from '../lib/consent';
import { useLoad } from '../lib/parent';
import { Button, Card, ErrorText, Field, H2, Loading, Muted, Screen } from '../lib/ui';

/** Parent privacy settings (FR-DAT-04): optional channels, the notice, asking the school. */
export default function Privacy() {
  const { data, error, reload } = useLoad<ConsentInfo>('/v1/parent/consent');
  const [fail, setFail] = useState('');
  async function save(next: { whatsapp: boolean; sms: boolean }) {
    setFail('');
    try {
      await api('PUT', '/v1/parent/consent/choices', next);
      await reload();
    } catch (err) {
      setFail(errorText(err));
    }
  }
  if (!data) return <Screen>{error ? <ErrorText>{error}</ErrorText> : <Loading />}</Screen>;
  return (
    <Screen>
      <H2>Messages</H2>
      <Toggle
        label="WhatsApp messages from the school"
        value={data.whatsapp}
        onChange={(v) => void save({ whatsapp: v, sms: data.sms })}
      />
      <Toggle
        label="Urgent messages by SMS"
        value={data.sms}
        onChange={(v) => void save({ whatsapp: data.whatsapp, sms: v })}
      />
      <Muted>App notifications stay on while you use the app.</Muted>
      <ErrorText>{fail}</ErrorText>
      <H2>Your information</H2>
      <DataRequests childList={data.children} />
      {data.notice && <NoticeText notice={data.notice} />}
    </Screen>
  );
}

interface MyRequest {
  id: string;
  kind: 'access' | 'correction' | 'erasure';
  status: 'open' | 'done' | 'declined' | 'cancelled';
  response: string | null;
  studentName: string | null;
}

const ASK: Record<MyRequest['kind'], string> = {
  access: 'See a copy of what the school keeps',
  correction: 'Correct something',
  erasure: "Erase my child's details (after they leave)",
};
const STATE: Record<MyRequest['status'], string> = {
  open: 'Waiting for the school',
  done: 'Done',
  declined: 'Declined',
  cancelled: 'Cancelled',
};

/** Ask the school to show, correct or erase a child's details (FR-DAT-04, CR-02). */
function DataRequests({ childList }: { childList: ConsentInfo['children'] }) {
  const { data, reload } = useLoad<{ requests: MyRequest[] }>('/v1/parent/data-requests');
  const [studentId, setStudentId] = useState(childList[0]?.studentId ?? '');
  const [kind, setKind] = useState<MyRequest['kind']>('access');
  const [details, setDetails] = useState('');
  const [fail, setFail] = useState('');
  const [sent, setSent] = useState('');
  async function send() {
    setFail('');
    setSent('');
    try {
      await api('POST', '/v1/parent/data-requests', { studentId, kind, details });
      setDetails('');
      setSent('Sent to the school. They answer within 30 days.');
      await reload();
    } catch (err) {
      setFail(errorText(err));
    }
  }
  return (
    <>
      <Muted>
        You can ask the school to show you what it keeps about your child, to correct it, or to
        erase it. Fee receipts are kept by law, without the child&apos;s details.
      </Muted>
      {childList.length > 1 &&
        childList.map((c) => (
          <Button
            key={c.studentId}
            kind="secondary"
            title={`${studentId === c.studentId ? '✓ ' : ''}${c.name}`}
            onPress={() => setStudentId(c.studentId)}
          />
        ))}
      {(Object.keys(ASK) as MyRequest['kind'][]).map((k) => (
        <Button
          key={k}
          kind="secondary"
          title={`${kind === k ? '✓ ' : ''}${ASK[k]}`}
          onPress={() => setKind(k)}
        />
      ))}
      <Field
        label={
          kind === 'correction' ? 'What is wrong, and what should it say?' : 'Anything to add?'
        }
        value={details}
        onChangeText={setDetails}
        multiline
      />
      {sent ? <Muted>{sent}</Muted> : null}
      <ErrorText>{fail}</ErrorText>
      <Button
        title="Send to the school"
        disabled={!studentId || (kind === 'correction' && !details.trim())}
        onPress={() => void send()}
      />
      {data?.requests.map((r) => (
        <Card key={r.id}>
          <Text style={{ fontWeight: '600' }}>
            {ASK[r.kind]} · {r.studentName}
          </Text>
          <Text>{STATE[r.status]}</Text>
          {r.response ? <Muted>School: {r.response}</Muted> : null}
        </Card>
      ))}
    </>
  );
}
