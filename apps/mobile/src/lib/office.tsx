import { router } from 'expo-router';
import { Text, View } from 'react-native';
import { useLoad } from './parent';
import { Button, Card, colors, Muted } from './ui';

interface Dashboard {
  students: {
    sections: number;
    sectionsMarked: number;
    absent: number;
    late: number;
    leave: number;
  };
  staff: { offReason: string | null; total: number; in: number; late: number; leave: number };
  fees: { todayPaise: number; monthPaise: number; outstandingPaise: number; overduePaise: number };
  todo: {
    studentLeave: number;
    staffLeave: number;
    phones: number;
    admissions: number;
    concerns: number;
  };
}

const rupees = (p: number) => `₹${Math.round(p / 100).toLocaleString('en-IN')}`;

/** Admin and Accountant summary on the staff home (H1 office app, FR-DSH-01). */
export function OfficeSummary({ isAdmin }: { isAdmin: boolean }) {
  const { data } = useLoad<Dashboard>('/v1/dashboard');
  if (!data) return null;
  const t = data.todo;
  const approvals = t.phones + t.staffLeave;
  return (
    <Card>
      <Text style={{ fontWeight: '600', fontSize: 16, marginBottom: 4 }}>School today</Text>
      <Text>
        Students: {data.students.sectionsMarked} of {data.students.sections} sections marked ·{' '}
        {data.students.absent} absent
      </Text>
      <Text>
        Staff:{' '}
        {data.staff.offReason ??
          `${data.staff.in} of ${data.staff.total} in · ${data.staff.late} late · ${data.staff.leave} on leave`}
      </Text>
      <Text>
        Fees today {rupees(data.fees.todayPaise)} · this month {rupees(data.fees.monthPaise)}
      </Text>
      <Text style={{ color: data.fees.overduePaise > 0 ? colors.error : colors.text }}>
        Overdue {rupees(data.fees.overduePaise)} of {rupees(data.fees.outstandingPaise)} to collect
      </Text>
      {isAdmin && (
        <View style={{ marginTop: 8, gap: 8 }}>
          {approvals > 0 && (
            <Button
              title={`Approvals waiting (${approvals})`}
              onPress={() => router.push('/approvals')}
            />
          )}
          {t.admissions > 0 && (
            <Muted>{t.admissions} admissions wait for you on the Attloc website.</Muted>
          )}
          {t.concerns > 0 && <Muted>{t.concerns} parent concerns are open.</Muted>}
        </View>
      )}
    </Card>
  );
}
