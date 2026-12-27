import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, errorText } from '../api';

interface StaffRow {
  id: string;
  name: string;
  mobile: string | null;
  jobTitle: string | null;
  status: 'active' | 'deactivated';
  roles: string[] | null;
  canApproveAdmissions: boolean | null;
  loginStatus: 'invited' | 'active' | 'deactivated' | null;
  membershipId: string | null;
}

const ROLE_NAMES: Record<string, string> = {
  admin: 'Admin',
  accountant: 'Accountant',
  teacher: 'Teacher',
  parent: 'Parent',
};

function access(s: StaffRow): string {
  if (!s.roles) return 'No login (record only)';
  const roles = s.roles
    .filter((r) => r !== 'parent')
    .map((r) => ROLE_NAMES[r])
    .join(' + ');
  const state = s.loginStatus === 'invited' ? ' · not signed in yet' : '';
  return `${roles}${s.canApproveAdmissions ? ' · approves admissions' : ''}${state}`;
}

/** Staff list (FR-ACC-05, CHG-06). Admins add, change and deactivate; Accountants can look. */
export function Staff({ canEdit, myMembershipId }: { canEdit: boolean; myMembershipId?: string }) {
  const [list, setList] = useState<StaffRow[]>([]);
  const [form, setForm] = useState({
    name: '',
    mobile: '',
    jobTitle: '',
    role: 'teacher',
    approves: false,
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => setList(await api<StaffRow[]>('GET', '/v1/staff'));
  useEffect(() => {
    load().catch((err) => setError(errorText(err)));
  }, []);

  async function act(work: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await work();
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const add = (e: FormEvent) => {
    e.preventDefault();
    const roles =
      form.role === 'none'
        ? []
        : form.role === 'admin_teacher'
          ? ['admin', 'teacher']
          : [form.role];
    void act(async () => {
      await api('POST', '/v1/staff', {
        name: form.name,
        ...(form.mobile ? { mobile: form.mobile } : {}),
        ...(form.jobTitle ? { jobTitle: form.jobTitle } : {}),
        roles,
        canApproveAdmissions: roles.includes('admin') && form.approves,
      });
      setForm({ ...form, name: '', mobile: '', jobTitle: '', approves: false });
    });
  };

  const isAdminRole = form.role === 'admin' || form.role === 'admin_teacher';

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h1>Staff</h1>
        {canEdit && <Link to="/settings/staff/import">Import from Excel</Link>}
      </div>
      <div className="hint">
        Staff with a role sign in with a WhatsApp code to their mobile the first time, then their
        own PIN. Drivers, ayahs and others without a login are kept as records for attendance and
        leave.
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Job title</th>
              <th>Mobile</th>
              <th>Access</th>
              {canEdit && <th />}
            </tr>
          </thead>
          <tbody>
            {list.map((s) => (
              <tr
                key={s.id}
                style={s.status === 'deactivated' ? { color: 'var(--muted)' } : undefined}
              >
                <td>{s.name}</td>
                <td>{s.jobTitle ?? ''}</td>
                <td>{s.mobile ?? ''}</td>
                <td>{s.status === 'deactivated' ? 'Deactivated' : access(s)}</td>
                {canEdit && (
                  <td style={{ textAlign: 'right' }}>
                    {s.status === 'active' && s.membershipId !== myMembershipId && (
                      <button
                        className="link"
                        disabled={busy}
                        onClick={() => void act(() => api('POST', `/v1/staff/${s.id}/deactivate`))}
                        aria-label={`Deactivate ${s.name}`}
                      >
                        Deactivate
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {canEdit && (
        <form
          onSubmit={add}
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            borderTop: '1px solid var(--line-soft)',
            paddingTop: 14,
          }}
        >
          <h2>Add a staff member</h2>
          <div className="row">
            <div className="field">
              <label htmlFor="sname">Name</label>
              <input
                id="sname"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="smobile">Mobile</label>
              <input
                id="smobile"
                inputMode="tel"
                value={form.mobile}
                onChange={(e) => setForm({ ...form, mobile: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="sjob">Job title (optional)</label>
              <input
                id="sjob"
                placeholder="Principal, PRT, Driver…"
                value={form.jobTitle}
                onChange={(e) => setForm({ ...form, jobTitle: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="srole">Access</label>
              <select
                id="srole"
                value={form.role}
                onChange={(e) => setForm({ ...form, role: e.target.value })}
              >
                <option value="teacher">Teacher</option>
                <option value="accountant">Accountant</option>
                <option value="admin">Admin</option>
                <option value="admin_teacher">Admin and Teacher</option>
                <option value="none">No login (record only)</option>
              </select>
            </div>
          </div>
          {isAdminRole && (
            <label className="check">
              <input
                type="checkbox"
                checked={form.approves}
                onChange={(e) => setForm({ ...form, approves: e.target.checked })}
              />
              Can approve admissions (usually the Principal)
            </label>
          )}
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          <div>
            <button className="primary" disabled={busy || !form.name}>
              Add staff member
            </button>
          </div>
        </form>
      )}
      {!canEdit && error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
