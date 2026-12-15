import { useState } from 'react';
import { Text } from 'react-native';
import { api, errorText } from '../lib/api';
import { NoticeText, Toggle, type ConsentInfo } from '../lib/consent';
import { useLoad } from '../lib/parent';
import { Card, ErrorText, H2, Loading, Muted, Screen } from '../lib/ui';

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
      <Card>
        <Text>
          To see a copy of your family&apos;s information, correct something, or have it deleted,
          please ask the school office. The school answers these requests.
        </Text>
      </Card>
      {data.notice && <NoticeText notice={data.notice} />}
    </Screen>
  );
}
