import { useState } from 'react';
import { Pressable, Text } from 'react-native';
import { api } from '../lib/api';
import { OpenFile } from '../lib/files';
import { useLoad } from '../lib/parent';
import { Card, colors, ErrorText, Loading, Muted, Screen } from '../lib/ui';

interface Item {
  id: string;
  title: string;
  body: string;
  read: boolean;
  createdAt: string;
  postedByName: string | null;
  noticeId: string | null;
  hasAttachment: boolean;
}

/** Notices and alerts from the school (FR-NOT-01, 03 to 05). */
export default function Notices() {
  const { data, error } = useLoad<{ items: Item[] }>('/v1/inbox');
  const [open, setOpen] = useState<string | null>(null);
  const [read, setRead] = useState<Set<string>>(new Set());
  function toggle(i: Item) {
    setOpen(open === i.id ? null : i.id);
    if (!i.read && !read.has(i.id)) {
      setRead(new Set(read).add(i.id));
      void api('POST', `/v1/inbox/${i.id}/read`).catch(() => undefined);
    }
  }
  return (
    <Screen>
      <ErrorText>{error}</ErrorText>
      {!data && !error && <Loading />}
      {data?.items.length === 0 && <Muted>Nothing here yet.</Muted>}
      {data?.items.map((i) => {
        const unread = !i.read && !read.has(i.id);
        return (
          <Pressable key={i.id} onPress={() => toggle(i)} accessibilityRole="button">
            <Card>
              <Text style={{ fontWeight: unread ? '700' : '500', color: colors.text }}>
                {unread ? '● ' : ''}
                {i.title}
              </Text>
              <Muted>
                {new Date(i.createdAt).toLocaleString('en-IN', {
                  day: 'numeric',
                  month: 'short',
                  hour: 'numeric',
                  minute: '2-digit',
                })}
                {i.postedByName ? ` · ${i.postedByName}` : ''}
              </Muted>
              {open === i.id && <Text style={{ marginTop: 6 }}>{i.body}</Text>}
              {open === i.id && i.hasAttachment && i.noticeId && (
                <OpenFile path={`/v1/notices/${i.noticeId}/attachment`} label="Open attachment" />
              )}
            </Card>
          </Pressable>
        );
      })}
    </Screen>
  );
}
