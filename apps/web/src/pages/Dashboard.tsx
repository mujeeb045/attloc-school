import { useEffect, useState } from 'react';
import { formatRupees } from '@attloc/shared';
import { Link } from 'react-router';
import { api, errorText } from '../api';
import { formatDate } from './Fees';

export interface DashboardData {
  date: string;
  students: {
    sections: number;
    sectionsMarked: number;
    present: number;
    absent: number;
    late: number;
    leave: number;
  };
  staff: {
    offReason: string | null;
    total: number;
    in: number;
    late: number;
    leave: number;
    notIn: number;
  };
  fees: { todayPaise: number; monthPaise: number; outstandingPaise: number; overduePaise: number };
  todo: {
    studentLeave: number;
    staffLeave: number;
    phones: number;
    admissions: number;
    concerns: number;
  };
  plan: {
    name: string;
    status: 'free' | 'trial' | 'active';
    endsOn: string | null;
    studentLimit: number;
    students: number;
  };
}

const TODO: [keyof DashboardData['todo'], string, string][] = [
  ['studentLeave', 'student leave requests to decide', '/attendance/leave'],
  ['staffLeave', 'staff leave requests to decide', '/attendance/staff-leave'],
  ['phones', 'check-in phones to approve', '/attendance/staff?tab=setup'],
  ['admissions', 'admissions waiting for your approval', '/enquiries'],
  ['concerns', 'parent concerns open', '/messages?tab=concerns'],
];

/** Office home (FR-DSH-01): today at a glance and what needs a decision. */
export function OfficeDashboard() {
  const [d, setD] = useState<DashboardData | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<DashboardData>('GET', '/v1/dashboard').then(setD, (e) => setError(errorText(e)));
  }, []);
  if (error) return <div className="error">{error}</div>;
  if (!d) return <div className="hint">Loading…</div>;
  const todo = TODO.filter(([k]) => d.todo[k] > 0);
  const nearLimit = d.plan.students >= d.plan.studentLimit * 0.9;
  return (
    <>
      {d.students.sections === 0 && (
        <div className="notice">
          Start with <Link to="/setup/profile">school setup</Link>, then add your{' '}
          <Link to="/settings/holidays">holidays</Link>.
        </div>
      )}
      <div className="hint">Today, {formatDate(d.date)}</div>
      <div className="tiles">
        <Link className="tile" to="/attendance">
          <div className="hint">Student attendance</div>
          <div className="big">
            {d.students.sectionsMarked} of {d.students.sections}
          </div>
          <div className="hint">
            sections marked · {d.students.absent} absent, {d.students.late} late, {d.students.leave}{' '}
            on leave
          </div>
        </Link>
        <Link className="tile" to="/attendance/staff">
          <div className="hint">Staff</div>
          {d.staff.offReason ? (
            <div className="big">Off</div>
          ) : (
            <div className="big">
              {d.staff.in} of {d.staff.total} in
            </div>
          )}
          <div className="hint">
            {d.staff.offReason ??
              `${d.staff.late} late · ${d.staff.leave} on leave · ${d.staff.notIn} not in yet`}
          </div>
        </Link>
        <Link className="tile" to="/fees">
          <div className="hint">Fees collected today</div>
          <div className="big">{formatRupees(d.fees.todayPaise)}</div>
          <div className="hint">This month {formatRupees(d.fees.monthPaise)}</div>
        </Link>
        <Link className="tile" to="/fees">
          <div className="hint">Fees still to collect</div>
          <div className="big">{formatRupees(d.fees.outstandingPaise)}</div>
          <div className="hint">Overdue {formatRupees(d.fees.overduePaise)}</div>
        </Link>
      </div>
      <h2>Needs a decision</h2>
      {todo.length === 0 ? (
        <div className="hint">Nothing waiting.</div>
      ) : (
        <ul>
          {todo.map(([k, label, to]) => (
            <li key={k}>
              <Link to={to}>
                {d.todo[k]} {label}
              </Link>
            </li>
          ))}
        </ul>
      )}
      <div className={nearLimit ? 'notice' : 'hint'}>
        {d.plan.name} plan{d.plan.status === 'trial' ? ' (trial)' : ''}: {d.plan.students} of{' '}
        {d.plan.studentLimit} students
        {d.plan.endsOn ? `, until ${formatDate(d.plan.endsOn)}` : ''}.{' '}
        <Link to="/settings/plan">Plan and billing</Link>
      </div>
    </>
  );
}
