import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { api, errorText } from '../../lib/api';
import { CATEGORY, fullName, STATUS, useLoad, type Child } from '../../lib/parent';
import { PhotoPicker } from '../../lib/files';
import { Button, Card, ErrorText, Field, H2, Loading, Muted, s, Screen } from '../../lib/ui';

interface Row {
  id: string;
  title: string;
  studentName: string;
  category: string;
  status: string;
  firstReplyAt: string | null;
}

/** Raise a concern about a child and follow it (FR-NOT-12). */
export default function Concerns() {
  const { data, error, reload } = useLoad<{ concerns: Row[] }>('/v1/concerns?status=all');
  const { data: kids } = useLoad<Child[]>('/v1/parent/children');
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({
    studentId: '',
    category: 'academics',
    title: '',
    description: '',
  });
  const [formError, setFormError] = useState('');
  const [photo, setPhoto] = useState<string | null>(null);

  async function raise() {
    setFormError('');
    try {
      const c = await api<{ id: string }>('POST', '/v1/concerns', {
        ...form,
        studentId: form.studentId || kids?.[0]?.id,
        ...(photo ? { photoFileId: photo } : {}),
      });
      setAdding(false);
      setPhoto(null);
      setForm({ studentId: '', category: 'academics', title: '', description: '' });
      await reload();
      router.push(`/concerns/${c.id}`);
    } catch (err) {
      setFormError(errorText(err));
    }
  }

  return (
    <Screen>
      <Muted>
        It goes to the class teacher, and to the principal if no one replies within 2 days.
      </Muted>
      {!adding && <Button title="Raise a concern" onPress={() => setAdding(true)} />}
      {adding && (
        <Card>
          <H2>Raise a concern</H2>
          {kids && kids.length > 1 && (
            <>
              <Muted>Child</Muted>
              <View style={s.row}>
                {kids.map((k) => (
                  <Button
                    key={k.id}
                    kind="secondary"
                    title={`${(form.studentId || kids[0]!.id) === k.id ? '✓ ' : ''}${fullName(k)}`}
                    onPress={() => setForm({ ...form, studentId: k.id })}
                  />
                ))}
              </View>
            </>
          )}
          <Muted>About</Muted>
          <View style={s.row}>
            {Object.entries(CATEGORY).map(([k, v]) => (
              <Button
                key={k}
                kind="secondary"
                title={`${form.category === k ? '✓ ' : ''}${v}`}
                onPress={() => setForm({ ...form, category: k })}
              />
            ))}
          </View>
          <Field
            label="In a few words"
            value={form.title}
            maxLength={120}
            onChangeText={(v) => setForm({ ...form, title: v })}
          />
          <Field
            label="What happened"
            value={form.description}
            multiline
            onChangeText={(v) => setForm({ ...form, description: v })}
          />
          <PhotoPicker
            kind="photo"
            label="Add a photo (optional)"
            fileId={photo}
            onChange={setPhoto}
          />
          <Button title="Send to the school" onPress={() => void raise()} />
          <Button kind="link" title="Cancel" onPress={() => setAdding(false)} />
        </Card>
      )}
      <ErrorText>{formError || error}</ErrorText>
      {!data && !error && <Loading />}
      {data?.concerns.length === 0 && !adding && <Muted>You have not raised any concerns.</Muted>}
      {data?.concerns.map((c) => (
        <Pressable
          key={c.id}
          onPress={() => router.push(`/concerns/${c.id}`)}
          accessibilityRole="button"
        >
          <Card>
            <Text style={{ fontWeight: '600' }}>{c.title}</Text>
            <Muted>
              {c.studentName} · {CATEGORY[c.category]} · {STATUS[c.status]}
              {c.firstReplyAt ? '' : ' · waiting for a reply'}
            </Muted>
          </Card>
        </Pressable>
      ))}
    </Screen>
  );
}
