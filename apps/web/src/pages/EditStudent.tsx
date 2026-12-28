import { useState, type FormEvent } from 'react';
import { api, errorText } from '../api';
import { useSession } from '../session';
import type { StudentProfile } from './Students';

/* Edit a student's details from the profile (FR-STU-01). Office only. */

export function EditStudent({
  s,
  onSaved,
  onCancel,
}: {
  s: StudentProfile;
  onSaved: (next: StudentProfile) => void;
  onCancel: () => void;
}) {
  const identityOn = useSession().me?.identityNumbers ?? false;
  const [f, setF] = useState({
    admissionNo: s.admissionNo,
    firstName: s.firstName,
    lastName: s.lastName ?? '',
    dob: s.dob ?? '',
    gender: s.gender ?? '',
    address: s.address ?? '',
    bloodGroup: s.sensitive?.bloodGroup ?? '',
    previousSchool: s.sensitive?.previousSchool ?? '',
    aadhaar: '',
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: e.target.value });
  const orNull = (v: string) => (v.trim() ? v.trim() : null);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const next = await api<StudentProfile>('PATCH', `/v1/students/${s.id}`, {
        admissionNo: f.admissionNo.trim(),
        firstName: f.firstName.trim(),
        lastName: orNull(f.lastName),
        dob: orNull(f.dob),
        gender: orNull(f.gender),
        address: orNull(f.address),
        sensitive: {
          bloodGroup: orNull(f.bloodGroup),
          previousSchool: orNull(f.previousSchool),
          // Aadhaar is never shown in full, so it is only sent when retyped.
          ...(f.aadhaar.trim() ? { aadhaar: f.aadhaar.trim() } : {}),
        },
      });
      onSaved(next);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="row">
        <div className="field">
          <label htmlFor="eadm">Admission no.</label>
          <input id="eadm" value={f.admissionNo} onChange={set('admissionNo')} />
        </div>
        <div className="field">
          <label htmlFor="efirst">First name</label>
          <input id="efirst" value={f.firstName} onChange={set('firstName')} />
        </div>
        <div className="field">
          <label htmlFor="elast">Last name</label>
          <input id="elast" value={f.lastName} onChange={set('lastName')} />
        </div>
      </div>
      <div className="row">
        <div className="field">
          <label htmlFor="edob">Date of birth</label>
          <input id="edob" type="date" value={f.dob} onChange={set('dob')} />
        </div>
        <div className="field">
          <label htmlFor="egender">Gender</label>
          <select id="egender" value={f.gender} onChange={set('gender')}>
            <option value="">Not set</option>
            <option value="female">Girl</option>
            <option value="male">Boy</option>
            <option value="other">Other</option>
          </select>
        </div>
        <div className="field" style={{ flex: 2 }}>
          <label htmlFor="eaddr">Address</label>
          <input id="eaddr" value={f.address} onChange={set('address')} />
        </div>
      </div>
      {s.sensitive && 'aadhaar' in s.sensitive && (
        <div className="row">
          <div className="field">
            <label htmlFor="eblood">Blood group</label>
            <select id="eblood" value={f.bloodGroup} onChange={set('bloodGroup')}>
              <option value="">Not known</option>
              {['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map((b) => (
                <option key={b}>{b}</option>
              ))}
            </select>
          </div>
          {identityOn && (
            <div className="field">
              <label htmlFor="eaadhaar">
                New Aadhaar no. {s.sensitive.aadhaar ? `(now ${s.sensitive.aadhaar})` : ''}
              </label>
              <input
                id="eaadhaar"
                inputMode="numeric"
                autoComplete="off"
                placeholder="Leave blank to keep"
                value={f.aadhaar}
                onChange={set('aadhaar')}
              />
            </div>
          )}
          <div className="field" style={{ flex: 2 }}>
            <label htmlFor="eprev">Previous school</label>
            <input id="eprev" value={f.previousSchool} onChange={set('previousSchool')} />
          </div>
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div className="actions">
        <button type="button" className="link" onClick={onCancel}>
          Cancel
        </button>
        <button className="primary" disabled={busy || !f.firstName.trim() || !f.admissionNo.trim()}>
          Save changes
        </button>
      </div>
    </form>
  );
}
