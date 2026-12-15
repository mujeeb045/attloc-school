import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useLoad } from '../../../lib/parent';
import { Button, Card, colors, ErrorText, Loading, Muted, s, Screen } from '../../../lib/ui';

interface Month {
  days: { date: string; status: string; note: string | null }[];
  percent: number | null;
  present: number;
  workingDays: number;
}

const BG: Record<string, string> = {
  present: colors.present,
  late: colors.late,
  absent: colors.absent,
  leave: colors.leave,
  half_day: colors.leave,
  not_marked: '#f3f4f6',
};
const SHORT: Record<string, string> = {
  present: 'P',
  late: 'Late',
  absent: 'A',
  leave: 'Leave',
  half_day: 'Half',
};

const shift = (m: string, n: number) => {
  const [y, mo] = m.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 7);
};

/** Attendance calendar (FR-ATT-04). */
export default function Attendance() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const thisMonth = new Date().toISOString().slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const { data, error } = useLoad<Month>(`/v1/parent/children/${id}/attendance?month=${month}`);
  const [y, m] = month.split('-').map(Number) as [number, number];
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const byDate = new Map(data?.days.map((d) => [d.date, d]) ?? []);
  const cells = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length: daysIn }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`),
  ];
  const label = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-IN', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return (
    <Screen>
      <Card>
        <View style={[s.row, { alignItems: 'center', justifyContent: 'space-between' }]}>
          <Button kind="secondary" title="←" onPress={() => setMonth(shift(month, -1))} />
          <Text style={{ fontWeight: '600', fontSize: 16 }}>{label}</Text>
          <Button
            kind="secondary"
            title="→"
            disabled={month >= thisMonth}
            onPress={() => setMonth(shift(month, 1))}
          />
        </View>
        <ErrorText>{error}</ErrorText>
        {!data && !error && <Loading />}
        {data && (
          <Text>
            {data.percent === null
              ? 'No school days marked yet this month.'
              : `${data.percent}% · present ${data.present} of ${data.workingDays} school days`}
          </Text>
        )}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 8 }}>
          {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
            <Text
              key={i}
              style={{ width: `${100 / 7}%`, textAlign: 'center', color: colors.muted }}
            >
              {d}
            </Text>
          ))}
          {cells.map((date, i) => {
            const day = date ? byDate.get(date) : undefined;
            return (
              <View key={date ?? `x${i}`} style={{ width: `${100 / 7}%`, padding: 2 }}>
                {date && (
                  <View
                    accessibilityLabel={day ? `${date} ${day.status}` : date}
                    style={{
                      borderRadius: 6,
                      minHeight: 44,
                      padding: 4,
                      backgroundColor: day ? (BG[day.status] ?? 'transparent') : 'transparent',
                    }}
                  >
                    <Text style={{ color: day && day.status !== 'off' ? colors.text : '#b0b5bc' }}>
                      {Number(date.slice(8))}
                    </Text>
                    {day && SHORT[day.status] && (
                      <Text style={{ fontSize: 10, color: colors.text }}>{SHORT[day.status]}</Text>
                    )}
                  </View>
                )}
              </View>
            );
          })}
        </View>
        <Muted>
          Late counts as present. Leave and absence do not; a half-day leave counts as half.
        </Muted>
      </Card>
    </Screen>
  );
}
