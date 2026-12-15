import { useState } from 'react';
import { Switch, Text, View } from 'react-native';
import { api, errorText } from './api';
import { Button, Card, ErrorText, H2, Muted, Screen } from './ui';

export interface ConsentInfo {
  notice: { version: string; title: string; body: string } | null;
  needed: boolean;
  children: { studentId: string; name: string; agreed: boolean }[];
  whatsapp: boolean;
  sms: boolean;
}

export function Toggle({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginVertical: 6 }}>
      <Switch value={value} onValueChange={onChange} accessibilityLabel={label} />
      <Text style={{ flex: 1 }}>{label}</Text>
    </View>
  );
}

export function NoticeText({ notice }: { notice: NonNullable<ConsentInfo['notice']> }) {
  return (
    <Card>
      <H2>{notice.title}</H2>
      {notice.body.split('\n\n').map((p, i) => (
        <Text key={i} style={{ marginBottom: 10, lineHeight: 21 }}>
          {p}
        </Text>
      ))}
    </Card>
  );
}

/** First use (CR-01, CR-02): read the notice, agree for each child, choose WhatsApp and SMS. */
export function ConsentView({ info, onDone }: { info: ConsentInfo; onDone: () => void }) {
  const [whatsapp, setWhatsapp] = useState(true);
  const [sms, setSms] = useState(true);
  const [agree, setAgree] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!info.notice) return null;
  const notice = info.notice;
  async function submit() {
    setBusy(true);
    setError('');
    try {
      await api('POST', '/v1/parent/consent', { noticeVersion: notice.version, whatsapp, sms });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Screen>
      <H2>Before you start</H2>
      <Muted>
        For {info.children.map((c) => c.name).join(', ')}. Please read how the school uses your
        family&apos;s information.
      </Muted>
      <NoticeText notice={notice} />
      <Toggle
        label="WhatsApp messages when the app can't reach me (optional)"
        value={whatsapp}
        onChange={setWhatsapp}
      />
      <Toggle label="Urgent messages by SMS (optional)" value={sms} onChange={setSms} />
      <Toggle
        label="I am the parent or guardian of these children and I agree"
        value={agree}
        onChange={setAgree}
      />
      <ErrorText>{error}</ErrorText>
      <Button title="I agree" disabled={!agree || busy} onPress={() => void submit()} />
    </Screen>
  );
}
