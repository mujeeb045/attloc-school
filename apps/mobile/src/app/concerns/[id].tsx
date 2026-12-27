import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Text } from 'react-native';
import { api, errorText } from '../../lib/api';
import { CATEGORY, STATUS, useLoad } from '../../lib/parent';
import { OpenFile } from '../../lib/files';
import { Button, Card, colors, ErrorText, Field, H2, Loading, Muted, Screen } from '../../lib/ui';

interface Full {
  id: string;
  title: string;
  description: string;
  hasPhoto: boolean;
  category: string;
  status: string;
  studentName: string;
  messages: {
    id: string;
    authorRole: string;
    authorName: string | null;
    body: string;
    createdAt: string;
  }[];
}

export default function ConcernThread() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: c, error, reload } = useLoad<Full>(`/v1/concerns/${id}`);
  const [body, setBody] = useState('');
  const [sendError, setSendError] = useState('');
  async function run(fn: () => Promise<unknown>) {
    setSendError('');
    try {
      await fn();
      await reload();
    } catch (err) {
      setSendError(errorText(err));
    }
  }
  if (!c) return error ? <ErrorText>{error}</ErrorText> : <Loading />;
  return (
    <Screen>
      <Card>
        <H2>{c.title}</H2>
        <Muted>
          {c.studentName} · {CATEGORY[c.category]} · {STATUS[c.status]}
        </Muted>
        <Text style={{ marginTop: 6 }}>{c.description}</Text>
        {c.hasPhoto && <OpenFile path={`/v1/concerns/${id}/photo`} label="Open the photo" />}
      </Card>
      {c.messages.map((m) => (
        <Card key={m.id}>
          <Text
            style={{
              fontWeight: '600',
              color: m.authorRole === 'parent' ? colors.brand : colors.text,
            }}
          >
            {m.authorRole === 'system'
              ? 'Attloc'
              : m.authorRole === 'parent'
                ? 'You'
                : m.authorName}
          </Text>
          <Text>{m.body}</Text>
          <Muted>{new Date(m.createdAt).toLocaleString('en-IN')}</Muted>
        </Card>
      ))}
      {c.status === 'resolved' && (
        <Card>
          <Muted>The school marked this resolved. Reply if it is not, or reopen it.</Muted>
          <Button
            kind="secondary"
            title="Reopen"
            onPress={() =>
              void run(() => api('POST', `/v1/concerns/${id}/status`, { status: 'open' }))
            }
          />
        </Card>
      )}
      {c.status !== 'closed' && (
        <Card>
          <Field label="Reply" value={body} onChangeText={setBody} multiline />
          <Button
            title="Send reply"
            disabled={!body.trim()}
            onPress={() =>
              void run(async () => {
                await api('POST', `/v1/concerns/${id}/messages`, { body });
                setBody('');
              })
            }
          />
        </Card>
      )}
      <ErrorText>{sendError}</ErrorText>
    </Screen>
  );
}
