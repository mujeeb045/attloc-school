import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { api, errorText } from '../../lib/api';
import { useLoad } from '../../lib/parent';
import { Button, Card, colors, ErrorText, H2, Loading, Muted, Screen } from '../../lib/ui';

type Status = 'present' | 'absent' | 'late' | 'leave' | 'half_day_leave';
interface Day {
  section: { name: string; className: string };
  date: string;
  offReason: string | null;
  day: { status: 'open' | 'submitted'; markedByName: string | null } | null;
  canMark: boolean;
  needsReason: boolean;
  students: {
    id: string;
    firstName: string;
    lastName: string | null;
    rollNo: number | null;
    status: Status;
    fromLeaveRequest: boolean;
  }[];
}

const NEXT: Record<Status, Status> = {
  present: 'absent',
  absent: 'late',
  late: 'present',
  leave: 'leave',
  half_day_leave: 'half_day_leave',
};
const LOOK: Record<Status, { text: string; bg: string }> = {
  present: { text: 'Present', bg: colors.present },
  absent: { text: 'Absent', bg: colors.absent },
  late: { text: 'Late', bg: colors.late },
  leave: { text: 'Leave', bg: colors.leave },
  half_day_leave: { text: 'Half day', bg: colors.leave },
};

/** Mark a section for today (FR-ATT-01): everyone starts Present; tap to change. */
export default function MarkSection() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, error, reload } = useLoad<Day>(`/v1/attendance/sections/${id}`);
  const [marks, setMarks] = useState<Record<string, Status>>({});
  const [saveError, setSaveError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (data) setMarks(Object.fromEntries(data.students.map((k) => [k.id, k.status])));
  }, [data]);
  if (!data) return error ? <ErrorText>{error}</ErrorText> : <Loading />;

  const counts = Object.values(marks).reduce<Record<string, number>>(
    (c, st) => ({ ...c, [st]: (c[st] ?? 0) + 1 }),
    {},
  );
  async function submit() {
    setBusy(true);
    setSaveError('');
    try {
      await api('PUT', `/v1/attendance/sections/${id}`, {
        date: data!.date,
        marks: Object.entries(marks)
          .filter(([, st]) => st !== 'present')
          .map(([studentId, status]) => ({ studentId, status })),
      });
      await reload();
      router.back();
    } catch (err) {
      setSaveError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <Card>
        <H2>
          Class {data.section.className} {data.section.name}
        </H2>
        <Muted>
          {data.date.split('-').reverse().join('-')}
          {data.day?.status === 'submitted'
            ? ` · marked by ${data.day.markedByName ?? 'staff'}`
            : ''}
        </Muted>
        {data.offReason && <Text>No school today: {data.offReason}</Text>}
        {data.needsReason && <Muted>Already submitted. Ask an Admin to correct it.</Muted>}
        <Text>
          {counts.present ?? 0} present · {counts.absent ?? 0} absent · {counts.late ?? 0} late ·{' '}
          {(counts.leave ?? 0) + (counts.half_day_leave ?? 0)} on leave
        </Text>
        {data.canMark && <Muted>Tap a name to switch Present, Absent, Late.</Muted>}
      </Card>
      {data.students.map((k) => {
        const st = marks[k.id] ?? k.status;
        return (
          <Pressable
            key={k.id}
            accessibilityRole="button"
            accessibilityLabel={`${k.firstName} ${LOOK[st].text}`}
            disabled={!data.canMark || k.fromLeaveRequest}
            onPress={() => setMarks({ ...marks, [k.id]: NEXT[st] })}
          >
            <View
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                padding: 14,
                borderRadius: 10,
                backgroundColor: LOOK[st].bg,
              }}
            >
              <Text style={{ fontSize: 16 }}>
                {k.rollNo ? `${k.rollNo}. ` : ''}
                {[k.firstName, k.lastName].filter(Boolean).join(' ')}
              </Text>
              <Text style={{ fontWeight: '600' }}>
                {LOOK[st].text}
                {k.fromLeaveRequest ? ' (approved)' : ''}
              </Text>
            </View>
          </Pressable>
        );
      })}
      <ErrorText>{saveError}</ErrorText>
      {data.canMark && !data.needsReason && (
        <Button
          title={data.day?.status === 'submitted' ? 'Save changes' : 'Submit attendance'}
          disabled={busy}
          onPress={() => void submit()}
        />
      )}
    </Screen>
  );
}
