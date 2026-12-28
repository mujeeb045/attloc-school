import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { EditStudent } from './EditStudent';
import { StudentDocuments } from './StudentDocuments';
import { StudentFees } from './Fees';
import { StudentLeave } from './Leave';
import { api, errorText, type AcademicYear, type SchoolClass, type Section } from '../api';
import { useSession } from '../session';

/* Students: list and search, add a student, and the student profile (WBS 1.4.3). */

interface StudentRow {
  id: string;
  admissionNo: string;
  firstName: string;
  lastName: string | null;
  status: string;
  enrolmentStatus: string | null;
  className: string | null;
  sectionName: string | null;
  rollNo: number | null;
  parentName: string | null;
  parentMobile: string | null;
}

interface Parent {
  id: string;
  relation: 'father' | 'mother' | 'guardian';
  name: string;
  mobile: string;
  email: string | null;
  occupation: string | null;
  aadhaar?: string | null;
  isPrimary: boolean;
  receivesMessages: boolean;
  appStatus: 'invited' | 'active' | 'deactivated' | null;
}

export interface StudentProfile {
  id: string;
  admissionNo: string;
  firstName: string;
  lastName: string | null;
  dob: string | null;
  gender: string | null;
  address: string | null;
  admittedOn: string | null;
  status: 'active' | 'transferred' | 'left';
  leftOn: string | null;
  leftReason: string | null;
  enrolment: {
    yearLabel: string;
    classId: string;
    className: string;
    sectionId: string | null;
    sectionName: string | null;
    rollNo: number | null;
    status: string;
  } | null;
  guardians: Parent[];
  sensitive: Record<string, string | null> | null;
  hasHealthNotes: boolean;
  canViewHealth: boolean;
}

const fullName = (s: { firstName: string; lastName: string | null }) =>
  [s.firstName, s.lastName].filter(Boolean).join(' ');

const place = (s: { className: string | null; sectionName: string | null }) =>
  s.className ? `${s.className}${s.sectionName ? ` ${s.sectionName}` : ''}` : '';

const RELATION: Record<string, string> = {
  father: 'Father',
  mother: 'Mother',
  guardian: 'Guardian',
};

/** Classes and the sections of a year, for pickers. */
function useClassesAndSections(yearId?: string) {
  const [years, setYears] = useState<AcademicYear[]>([]);
  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [sections, setSections] = useState<Section[]>([]);
  useEffect(() => {
    void Promise.all([
      api<AcademicYear[]>('GET', '/v1/academic-years'),
      api<SchoolClass[]>('GET', '/v1/classes'),
    ]).then(([y, c]) => {
      setYears(y);
      setClasses(c.filter((x) => x.status !== 'archived'));
    });
  }, []);
  const year = yearId ?? years.find((y) => y.isCurrent)?.id;
  useEffect(() => {
    if (year) void api<Section[]>('GET', `/v1/sections?academicYearId=${year}`).then(setSections);
  }, [year]);
  return { years, classes, sections, yearId: year };
}

/** Student list (FR-STU-04): search by name, admission number or parent mobile. */
export function StudentList({ canAdd }: { canAdd: boolean }) {
  const [q, setQ] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [status, setStatus] = useState<'active' | 'joining' | 'left'>('active');
  const [rows, setRows] = useState<StudentRow[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState('');
  const { sections } = useClassesAndSections();

  useEffect(() => {
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    if (sectionId) params.set('sectionId', sectionId);
    params.set('status', status);
    const t = setTimeout(() => {
      api<{ students: StudentRow[]; total: number }>('GET', `/v1/students?${params}`)
        .then((res) => {
          setRows(res.students);
          setTotal(res.total);
          setError('');
        })
        .catch((err) => setError(errorText(err)));
    }, 250);
    return () => clearTimeout(t);
  }, [q, sectionId, status]);

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h1>Students</h1>
        {canAdd && (
          <div style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
            <Link to="/students/import">Import from Excel</Link>
            <Link className="button primary" to="/students/new">
              Add student
            </Link>
          </div>
        )}
      </div>
      <div className="row">
        <div className="field" style={{ flex: 2 }}>
          <label htmlFor="q">Search</label>
          <input
            id="q"
            placeholder="Name, admission no. or parent mobile"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="sec">Class</label>
          <select id="sec" value={sectionId} onChange={(e) => setSectionId(e.target.value)}>
            <option value="">All classes</option>
            {sections.map((s) => (
              <option key={s.id} value={s.id}>
                {s.className} {s.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="status">Show</label>
          <select
            id="status"
            value={status}
            onChange={(e) => setStatus(e.target.value as typeof status)}
          >
            <option value="active">Current students</option>
            <option value="joining">Joining next year</option>
            <option value="left">Left the school</option>
          </select>
        </div>
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div className="hint">
        {total} {total === 1 ? 'student' : 'students'}
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Adm. no.</th>
              <th>Name</th>
              <th>Class</th>
              <th>Roll</th>
              <th>Parent</th>
              <th>Mobile</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id}>
                <td>{s.admissionNo}</td>
                <td>
                  <Link to={`/students/${s.id}`}>{fullName(s)}</Link>
                </td>
                <td>{place(s)}</td>
                <td>{s.rollNo ?? ''}</td>
                <td>{s.parentName ?? ''}</td>
                <td>{s.parentMobile ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface ParentForm {
  relation: Parent['relation'];
  name: string;
  mobile: string;
  occupation: string;
  receivesMessages: boolean;
}

const emptyParent = (relation: Parent['relation']): ParentForm => ({
  relation,
  name: '',
  mobile: '',
  occupation: '',
  receivesMessages: true,
});

/** Add a student (FR-STU-01, CHG-17 fields, H2 joining next year). Office only. */
export function AddStudent({ isAdmin }: { isAdmin: boolean }) {
  const navigate = useNavigate();
  const [yearChoice, setYearChoice] = useState<string>();
  const { years, classes, sections, yearId } = useClassesAndSections(yearChoice);
  const [f, setF] = useState({
    admissionNo: '',
    firstName: '',
    lastName: '',
    dob: '',
    gender: '',
    address: '',
    classId: '',
    sectionId: '',
    rollNo: '',
    aadhaar: '',
    bloodGroup: '',
    previousSchool: '',
    health: '',
  });
  const [parents, setParents] = useState<ParentForm[]>([
    emptyParent('father'),
    emptyParent('mother'),
  ]);
  const [mainContact, setMainContact] = useState(0);
  const [more, setMore] = useState(false);
  const identityOn = useSession().me?.identityNumbers ?? false;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Admitting from an approved enquiry (CHG-18): fill the form in from it.
  const [search] = useSearchParams();
  const enquiryChildId = search.get('enquiryChild') ?? undefined;
  const [fromEnquiry, setFromEnquiry] = useState<string>();
  useEffect(() => {
    if (!enquiryChildId) return;
    api<{
      name: string;
      dob: string | null;
      gender: string | null;
      classId: string;
      currentSchool: string | null;
      enquiry: {
        enquiryNo: string;
        academicYearId: string;
        parentName: string;
        relation: Parent['relation'];
        mobile: string;
      };
    }>('GET', `/v1/enquiry-children/${enquiryChildId}`)
      .then((c) => {
        const [first, ...rest] = c.name.split(/\s+/);
        setFromEnquiry(c.enquiry.enquiryNo);
        setYearChoice(c.enquiry.academicYearId);
        setF((cur) => ({
          ...cur,
          firstName: first ?? '',
          lastName: rest.join(' '),
          dob: c.dob ?? '',
          gender: c.gender ?? '',
          classId: c.classId,
          previousSchool: c.currentSchool ?? '',
        }));
        setParents([
          {
            ...emptyParent(c.enquiry.relation),
            name: c.enquiry.parentName,
            mobile: c.enquiry.mobile,
          },
          emptyParent(c.enquiry.relation === 'mother' ? 'father' : 'mother'),
        ]);
      })
      .catch((err) => setError(errorText(err)));
  }, [enquiryChildId]);

  useEffect(() => {
    api<{ admissionNo: string }>('GET', '/v1/students/next-admission-no')
      .then((r) => setF((cur) => (cur.admissionNo ? cur : { ...cur, admissionNo: r.admissionNo })))
      .catch(() => undefined);
  }, []);

  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: e.target.value });
  const setParent = (i: number, patch: Partial<ParentForm>) =>
    setParents(parents.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const classSections = sections.filter((s) => s.classId === f.classId);
  const futureYears = years.filter((y) => !y.isCurrent && y.status === 'planned');

  async function save(e: FormEvent) {
    e.preventDefault();
    const filled = parents
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => p.name.trim() || p.mobile.trim());
    if (filled.length === 0) {
      setError('Add at least one parent or guardian with a mobile number.');
      return;
    }
    const opt = (v: string) => (v.trim() ? v.trim() : undefined);
    const sensitive = {
      aadhaar: opt(f.aadhaar),
      bloodGroup: opt(f.bloodGroup),
      previousSchool: opt(f.previousSchool),
    };
    setBusy(true);
    setError('');
    try {
      const created = await api<StudentProfile>('POST', '/v1/students', {
        admissionNo: opt(f.admissionNo),
        firstName: f.firstName,
        lastName: opt(f.lastName),
        dob: opt(f.dob),
        gender: opt(f.gender),
        address: opt(f.address),
        enrolment: {
          academicYearId: yearChoice,
          classId: f.classId,
          sectionId: f.sectionId || undefined,
          rollNo: f.rollNo ? Number(f.rollNo) : undefined,
        },
        guardians: filled.map(({ p, i }) => ({
          relation: p.relation,
          name: p.name,
          mobile: p.mobile,
          occupation: opt(p.occupation),
          receivesMessages: p.receivesMessages,
          isPrimary: i === mainContact,
        })),
        ...(Object.values(sensitive).some(Boolean) ? { sensitive } : {}),
        ...(isAdmin && f.health.trim() ? { health: f.health.trim() } : {}),
        ...(enquiryChildId ? { enquiryChildId } : {}),
      });
      navigate(`/students/${created.id}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={save}>
      <h1>Add student</h1>
      {fromEnquiry && <div className="ok">Admitting from enquiry {fromEnquiry}.</div>}
      <h2>Class</h2>
      <div className="row">
        {futureYears.length > 0 && (
          <div className="field">
            <label htmlFor="year">Year</label>
            <select
              id="year"
              value={futureYears.some((y) => y.id === yearChoice) ? yearChoice : ''}
              onChange={(e) => {
                setYearChoice(e.target.value || undefined);
                setF({ ...f, sectionId: '' });
              }}
            >
              <option value="">This year</option>
              {futureYears.map((y) => (
                <option key={y.id} value={y.id}>
                  Joining in {y.label}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor="cls">Class</label>
          <select
            id="cls"
            value={f.classId}
            onChange={(e) => setF({ ...f, classId: e.target.value, sectionId: '' })}
          >
            <option value="">Choose…</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="section">Section</label>
          <select id="section" value={f.sectionId} onChange={set('sectionId')}>
            <option value="">{classSections.length ? 'Choose…' : 'No sections'}</option>
            {classSections.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="roll">Roll no. (optional)</label>
          <input id="roll" inputMode="numeric" value={f.rollNo} onChange={set('rollNo')} />
        </div>
      </div>
      {futureYears.some((y) => y.id === yearChoice) && (
        <div className="hint">
          The student is listed under “Joining next year” until the year starts. Fees and attendance
          begin then.
        </div>
      )}

      <h2>Student</h2>
      <div className="row">
        <div className="field">
          <label htmlFor="adm">Admission no.</label>
          <input id="adm" value={f.admissionNo} onChange={set('admissionNo')} />
        </div>
        <div className="field">
          <label htmlFor="first">First name</label>
          <input id="first" value={f.firstName} onChange={set('firstName')} />
        </div>
        <div className="field">
          <label htmlFor="last">Last name</label>
          <input id="last" value={f.lastName} onChange={set('lastName')} />
        </div>
      </div>
      <div className="row">
        <div className="field">
          <label htmlFor="dob">Date of birth</label>
          <input id="dob" type="date" value={f.dob} onChange={set('dob')} />
        </div>
        <div className="field">
          <label htmlFor="gender">Gender</label>
          <select id="gender" value={f.gender} onChange={set('gender')}>
            <option value="">Choose…</option>
            <option value="female">Girl</option>
            <option value="male">Boy</option>
            <option value="other">Other</option>
          </select>
        </div>
        <div className="field" style={{ flex: 2 }}>
          <label htmlFor="addr">Address</label>
          <input id="addr" value={f.address} onChange={set('address')} />
        </div>
      </div>

      <h2>Parents</h2>
      <div className="hint">
        Each mobile number gets the parent app. A brother or sister already at the school is linked
        by the same mobile.
      </div>
      {parents.map((p, i) => (
        <div className="row" key={i}>
          <div className="field" style={{ maxWidth: 140 }}>
            <label htmlFor={`rel${i}`}>Relation</label>
            <select
              id={`rel${i}`}
              value={p.relation}
              onChange={(e) => setParent(i, { relation: e.target.value as Parent['relation'] })}
            >
              <option value="father">Father</option>
              <option value="mother">Mother</option>
              <option value="guardian">Guardian</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor={`pname${i}`}>{RELATION[p.relation]}’s name</label>
            <input
              id={`pname${i}`}
              value={p.name}
              onChange={(e) => setParent(i, { name: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor={`pmob${i}`}>{RELATION[p.relation]}’s mobile</label>
            <input
              id={`pmob${i}`}
              inputMode="tel"
              value={p.mobile}
              onChange={(e) => setParent(i, { mobile: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor={`pocc${i}`}>Occupation</label>
            <input
              id={`pocc${i}`}
              value={p.occupation}
              onChange={(e) => setParent(i, { occupation: e.target.value })}
            />
          </div>
          <div style={{ display: 'flex', gap: 20, flexBasis: '100%' }}>
            <label className="check">
              <input
                type="radio"
                name="main"
                checked={mainContact === i}
                onChange={() => setMainContact(i)}
              />
              Name on receipts
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={p.receivesMessages}
                onChange={(e) => setParent(i, { receivesMessages: e.target.checked })}
              />
              Gets messages
            </label>
          </div>
        </div>
      ))}
      {parents.length < 3 && (
        <div>
          <button
            type="button"
            className="link"
            onClick={() => setParents([...parents, emptyParent('guardian')])}
          >
            + Add a guardian
          </button>
        </div>
      )}

      <div>
        <button type="button" className="link" onClick={() => setMore(!more)}>
          {more
            ? '− Hide more details'
            : `+ More details (${identityOn ? 'Aadhaar, ' : ''}blood group, previous school)`}
        </button>
      </div>
      {more && (
        <div className="row">
          {identityOn && (
            <div className="field">
              <label htmlFor="aadhaar">Aadhaar (optional)</label>
              <input
                id="aadhaar"
                inputMode="numeric"
                autoComplete="off"
                value={f.aadhaar}
                onChange={set('aadhaar')}
              />
            </div>
          )}
          <div className="field">
            <label htmlFor="blood">Blood group</label>
            <select id="blood" value={f.bloodGroup} onChange={set('bloodGroup')}>
              <option value="">Not known</option>
              {['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map((b) => (
                <option key={b}>{b}</option>
              ))}
            </select>
          </div>
          <div className="field" style={{ flex: 2 }}>
            <label htmlFor="prev">Previous school</label>
            <input id="prev" value={f.previousSchool} onChange={set('previousSchool')} />
          </div>
        </div>
      )}
      {more && isAdmin && (
        <div className="field">
          <label htmlFor="health">
            Health concerns (only Admins and the class teacher see this)
          </label>
          <textarea id="health" rows={2} value={f.health} onChange={set('health')} />
        </div>
      )}

      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div className="actions">
        <Link to="/students">Cancel</Link>
        <button className="primary" disabled={busy || !f.firstName || !f.classId || !yearId}>
          Save student
        </button>
      </div>
    </form>
  );
}

/** One student: details, class, parents, health notes, and office actions. */
export function StudentProfilePage({ isAdmin, isOffice }: { isAdmin: boolean; isOffice: boolean }) {
  const { id } = useParams();
  const [s, setS] = useState<StudentProfile>();
  const [health, setHealth] = useState<string>();
  const [leaving, setLeaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [leave, setLeave] = useState({ status: 'left', leftOn: '', leftReason: '' });
  const [error, setError] = useState('');

  useEffect(() => {
    api<StudentProfile>('GET', `/v1/students/${id}`)
      .then(setS)
      .catch((err) => setError(errorText(err)));
  }, [id]);

  async function act(work: () => Promise<StudentProfile | void>) {
    setError('');
    try {
      const next = await work();
      if (next) setS(next);
    } catch (err) {
      setError(errorText(err));
    }
  }

  if (!s) {
    return <div className="card">{error ? <div className="error">{error}</div> : 'Loading…'}</div>;
  }

  const e = s.enrolment;
  return (
    <div className="card">
      <div className="hint">
        <Link to="/students">← Students</Link>
      </div>
      <h1>{fullName(s)}</h1>
      <div>
        Adm. no. {s.admissionNo}
        {e && (
          <>
            {' · '}
            {e.status === 'joining'
              ? `Joining ${e.className} in ${e.yearLabel}`
              : `Class ${place(e)}`}
            {e.rollNo ? ` · Roll ${e.rollNo}` : ''}
          </>
        )}
        {s.status !== 'active' && (
          <strong>
            {' · '}
            {s.status === 'transferred' ? 'Transferred' : 'Left'} on {s.leftOn}
          </strong>
        )}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h2>Details</h2>
        {isOffice && !editing && (
          <button className="link" onClick={() => setEditing(true)}>
            Edit details
          </button>
        )}
      </div>
      {editing ? (
        <EditStudent
          s={s}
          onCancel={() => setEditing(false)}
          onSaved={(next) => {
            setS(next);
            setEditing(false);
          }}
        />
      ) : (
        <table>
          <tbody>
            <tr>
              <th>Date of birth</th>
              <td>{s.dob ?? '—'}</td>
            </tr>
            <tr>
              <th>Gender</th>
              <td>{GENDER[s.gender ?? ''] ?? '—'}</td>
            </tr>
            <tr>
              <th>Address</th>
              <td>{s.address ?? '—'}</td>
            </tr>
            <tr>
              <th>Admitted on</th>
              <td>{s.admittedOn ?? '—'}</td>
            </tr>
            {s.sensitive &&
              Object.entries(s.sensitive)
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <tr key={k}>
                    <th>{LABELS[k] ?? k}</th>
                    <td>{v}</td>
                  </tr>
                ))}
          </tbody>
        </table>
      )}

      <h2>Parents</h2>
      <div className="table-wrap">
        <table>
          <tbody>
            {s.guardians.map((g) => (
              <tr key={g.id}>
                <td>
                  {g.name} ({RELATION[g.relation]}){g.isPrimary ? ' · name on receipts' : ''}
                </td>
                <td>{g.mobile}</td>
                <td>{g.receivesMessages ? 'Gets messages' : 'Messages off'}</td>
                <td>{g.appStatus === 'active' ? 'Uses the app' : 'Not signed in yet'}</td>
                {isOffice && (
                  <td style={{ textAlign: 'right' }}>
                    <button
                      className="link"
                      onClick={() =>
                        void act(() =>
                          api('PATCH', `/v1/students/${s.id}/guardians/${g.id}`, {
                            receivesMessages: !g.receivesMessages,
                          }),
                        )
                      }
                    >
                      {g.receivesMessages ? 'Turn messages off' : 'Turn messages on'}
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {isOffice && <StudentFees studentId={s.id} />}
      {isOffice && <StudentDocuments studentId={s.id} />}
      <StudentLeave studentId={s.id} canRecord={isAdmin || !isOffice} />

      {(s.canViewHealth || s.hasHealthNotes) && (
        <>
          <h2>Health concerns</h2>
          {!s.canViewHealth ? (
            <div className="hint">Recorded. Only Admins and the class teacher can see it.</div>
          ) : health === undefined ? (
            <div>
              <button
                className="secondary"
                onClick={() =>
                  void act(async () => {
                    const r = await api<{ notes: string }>('GET', `/v1/students/${s.id}/health`);
                    setHealth(r.notes);
                  })
                }
              >
                {s.hasHealthNotes ? 'Show health concerns' : 'Add health concerns'}
              </button>
              <div className="hint">Each time this is opened, it is noted in the activity log.</div>
            </div>
          ) : (
            <div className="field">
              <label htmlFor="hnotes">Visible to Admins and the class teacher only</label>
              <textarea
                id="hnotes"
                rows={3}
                value={health}
                onChange={(ev) => setHealth(ev.target.value)}
              />
              <div>
                <button
                  className="primary"
                  onClick={() =>
                    void act(async () => {
                      await api('PUT', `/v1/students/${s.id}/health`, { notes: health });
                      return api<StudentProfile>('GET', `/v1/students/${s.id}`);
                    })
                  }
                >
                  Save health concerns
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {isAdmin && s.status === 'active' && (
        <div style={{ borderTop: '1px solid var(--line-soft)', paddingTop: 14 }}>
          {!leaving ? (
            <button className="link" onClick={() => setLeaving(true)}>
              Student is leaving the school
            </button>
          ) : (
            <div className="row">
              <div className="field">
                <label htmlFor="lstatus">Reason</label>
                <select
                  id="lstatus"
                  value={leave.status}
                  onChange={(ev) => setLeave({ ...leave, status: ev.target.value })}
                >
                  <option value="left">Left</option>
                  <option value="transferred">Transferred (TC issued)</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="lon">Last day</label>
                <input
                  id="lon"
                  type="date"
                  value={leave.leftOn}
                  onChange={(ev) => setLeave({ ...leave, leftOn: ev.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="lwhy">Note (optional)</label>
                <input
                  id="lwhy"
                  value={leave.leftReason}
                  onChange={(ev) => setLeave({ ...leave, leftReason: ev.target.value })}
                />
              </div>
              <div className="field" style={{ justifyContent: 'flex-end' }}>
                <button
                  className="primary"
                  disabled={!leave.leftOn}
                  onClick={() =>
                    void act(async () => {
                      const next = await api<StudentProfile>(
                        'POST',
                        `/v1/students/${s.id}/status`,
                        {
                          status: leave.status,
                          leftOn: leave.leftOn,
                          ...(leave.leftReason ? { leftReason: leave.leftReason } : {}),
                        },
                      );
                      setLeaving(false);
                      return next;
                    })
                  }
                >
                  Mark as left
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

const GENDER: Record<string, string> = { male: 'Boy', female: 'Girl', other: 'Other' };

const LABELS: Record<string, string> = {
  aadhaar: 'Aadhaar',
  apaarId: 'APAAR ID',
  pen: 'PEN',
  bloodGroup: 'Blood group',
  religion: 'Religion',
  category: 'Category',
  previousSchool: 'Previous school',
  previousSchoolLocation: 'Previous school place',
  previousClass: 'Previous class',
  previousYear: 'Previous year',
  previousResult: 'Previous result',
};
