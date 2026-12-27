import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router';
import {
  api,
  errorText,
  type AcademicYear,
  type School,
  type SchoolClass,
  type Section,
} from '../api';
import { BOARDS, SATURDAY_RULES, STANDARD_CLASSES, STATES } from './options';
import { AttachPicker, SchoolLogo } from '../Attach';

const STEPS = [
  { path: '/setup/profile', label: '1. School profile' },
  { path: '/setup/year', label: '2. Academic year' },
  { path: '/setup/classes', label: '3. Classes and sections' },
];
const LATER = ['4. Fee structure', '5. Import students', '6. Invite staff and parents'];

function SetupShell({ children }: { children: ReactNode }) {
  return (
    <div className="page">
      <div className="topbar">
        <div className="title">Attloc · Set up your school</div>
        <div className="hint">Progress is saved after each step</div>
      </div>
      <div className="layout">
        <ol className="steps" aria-label="Setup steps">
          {STEPS.map((s) => (
            <li key={s.path}>
              <NavLink to={s.path} className={({ isActive }) => (isActive ? 'active' : '')}>
                {s.label}
              </NavLink>
            </li>
          ))}
          {LATER.map((l) => (
            <li key={l}>
              <span
                className="steps-later"
                style={{ display: 'block', padding: 12, color: 'var(--muted)' }}
              >
                {l} · coming soon
              </span>
            </li>
          ))}
        </ol>
        <div className="main">{children}</div>
      </div>
    </div>
  );
}

function useSaving() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return { error, busy, run };
}

/** Step 1: school profile (FR-SET-01). */
export function SetupProfile() {
  const navigate = useNavigate();
  const [school, setSchool] = useState<School | null>(null);
  const [logoVersion, setLogoVersion] = useState('');
  const { error, busy, run } = useSaving();

  useEffect(() => {
    void run(async () => setSchool(await api<School>('GET', '/v1/school')));
  }, []);

  if (!school)
    return (
      <SetupShell>
        {error ? <div className="error">{error}</div> : <div className="card">Loading…</div>}
      </SetupShell>
    );

  const set = (k: keyof School) => (v: string) => setSchool({ ...school, [k]: v || null });
  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const { id: _id, ...fields } = school;
      await api('PATCH', '/v1/school', fields);
      navigate('/setup/year');
    });
  };

  return (
    <SetupShell>
      <form className="card" onSubmit={save}>
        <h1>School profile</h1>
        <div className="field">
          <label>Logo (shown on receipts)</label>
          <SchoolLogo version={logoVersion} />
          <AttachPicker
            kind="logo"
            photosOnly
            label="Upload the school logo"
            fileId={null}
            onChange={(fileId) => {
              if (!fileId) return;
              void run(async () => {
                await api('PATCH', '/v1/school', { logoFileId: fileId });
                setLogoVersion(fileId);
              });
            }}
          />
        </div>
        <div className="hint">These details appear on receipts and in the parent app.</div>
        <div className="row">
          <div className="field">
            <label htmlFor="name">School name</label>
            <input id="name" value={school.name} onChange={(e) => set('name')(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="board">Board</label>
            <select id="board" value={school.board} onChange={(e) => set('board')(e.target.value)}>
              {BOARDS.map((b) => (
                <option key={b.value} value={b.value}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="row">
          <div className="field">
            <label htmlFor="boardName">Board name (for State or Other)</label>
            <input
              id="boardName"
              value={school.boardName ?? ''}
              onChange={(e) => set('boardName')(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="affiliationNo">Affiliation number</label>
            <input
              id="affiliationNo"
              value={school.affiliationNo ?? ''}
              onChange={(e) => set('affiliationNo')(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="udise">UDISE code</label>
            <input
              id="udise"
              inputMode="numeric"
              value={school.udiseCode ?? ''}
              onChange={(e) => set('udiseCode')(e.target.value)}
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor="address">Address</label>
          <input
            id="address"
            value={school.address ?? ''}
            onChange={(e) => set('address')(e.target.value)}
          />
        </div>
        <div className="row">
          <div className="field">
            <label htmlFor="city">City</label>
            <input
              id="city"
              value={school.city ?? ''}
              onChange={(e) => set('city')(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="state">State</label>
            <select
              id="state"
              value={school.state ?? ''}
              onChange={(e) => set('state')(e.target.value)}
            >
              <option value="">Choose…</option>
              {STATES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="pincode">PIN code</label>
            <input
              id="pincode"
              inputMode="numeric"
              value={school.pincode ?? ''}
              onChange={(e) => set('pincode')(e.target.value)}
            />
          </div>
        </div>
        <div className="row">
          <div className="field">
            <label htmlFor="phone">Office phone</label>
            <input
              id="phone"
              value={school.phone ?? ''}
              onChange={(e) => set('phone')(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="email">Office email</label>
            <input
              id="email"
              type="email"
              value={school.email ?? ''}
              onChange={(e) => set('email')(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="classLabel">Your school calls a class</label>
            <select
              id="classLabel"
              value={school.classLabel}
              onChange={(e) => set('classLabel')(e.target.value)}
            >
              <option value="class">Class</option>
              <option value="std">Std</option>
              <option value="grade">Grade</option>
            </select>
          </div>
        </div>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="actions">
          <span />
          <button className="primary" disabled={busy}>
            Save and continue
          </button>
        </div>
      </form>
    </SetupShell>
  );
}

/** India's academic year starts in April by default: before June, offer this year; after, next. */
function suggestedStartYear(today = new Date()): number {
  return today.getMonth() >= 5 ? today.getFullYear() + 1 : today.getFullYear();
}

/** Step 2: academic year (FR-SET-02). */
export function SetupYear() {
  const navigate = useNavigate();
  const [years, setYears] = useState<AcademicYear[] | null>(null);
  const [startYear, setStartYear] = useState(suggestedStartYear());
  const [startsOn, setStartsOn] = useState('');
  const [endsOn, setEndsOn] = useState('');
  const [saturdayRule, setSaturdayRule] = useState('all_working');
  const [schoolStartTime, setSchoolStartTime] = useState('08:30');
  const { error, busy, run } = useSaving();

  useEffect(() => {
    void run(async () => {
      const list = await api<AcademicYear[]>('GET', '/v1/academic-years');
      setYears(list);
      const current = list.find((y) => y.isCurrent);
      if (current) {
        setStartsOn(current.startsOn);
        setEndsOn(current.endsOn);
        setSaturdayRule(current.saturdayRule);
        setSchoolStartTime(current.schoolStartTime?.slice(0, 5) ?? '08:30');
      }
    });
  }, []);

  const current = years?.find((y) => y.isCurrent);
  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const settings = { saturdayRule, schoolStartTime: schoolStartTime || null };
      if (current) {
        await api('PATCH', `/v1/academic-years/${current.id}`, { startsOn, endsOn, ...settings });
      } else {
        await api('POST', '/v1/academic-years', {
          startYear,
          ...(startsOn ? { startsOn } : {}),
          ...(endsOn ? { endsOn } : {}),
          ...settings,
        });
      }
      navigate('/setup/classes');
    });
  };

  return (
    <SetupShell>
      <form className="card" onSubmit={save}>
        <h1>{current ? `Academic year ${current.label}` : 'Your academic year'}</h1>
        <div className="hint">Most schools run April to March. You can change the dates.</div>
        {!current && (
          <div className="field" style={{ maxWidth: 240 }}>
            <label htmlFor="startYear">Year</label>
            <select
              id="startYear"
              value={startYear}
              onChange={(e) => setStartYear(Number(e.target.value))}
            >
              {[0, 1].map((d) => {
                const y = suggestedStartYear() - 1 + d;
                return (
                  <option key={y} value={y}>
                    {y}-{String((y + 1) % 100).padStart(2, '0')}
                  </option>
                );
              })}
            </select>
          </div>
        )}
        <div className="row">
          <div className="field">
            <label htmlFor="startsOn">Starts on</label>
            <input
              id="startsOn"
              type="date"
              value={startsOn || `${startYear}-04-01`}
              onChange={(e) => setStartsOn(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="endsOn">Ends on</label>
            <input
              id="endsOn"
              type="date"
              value={endsOn || `${startYear + 1}-03-31`}
              onChange={(e) => setEndsOn(e.target.value)}
            />
          </div>
        </div>
        <div className="row">
          <div className="field">
            <label htmlFor="saturday">Saturdays</label>
            <select
              id="saturday"
              value={saturdayRule}
              onChange={(e) => setSaturdayRule(e.target.value)}
            >
              {SATURDAY_RULES.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="startTime">School starts at</label>
            <input
              id="startTime"
              type="time"
              value={schoolStartTime}
              onChange={(e) => setSchoolStartTime(e.target.value)}
            />
          </div>
        </div>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="actions">
          <button type="button" className="secondary" onClick={() => navigate('/setup/profile')}>
            Back
          </button>
          <button className="primary" disabled={busy}>
            Save and continue
          </button>
        </div>
      </form>
    </SetupShell>
  );
}

/** "A, B" or "A-C" or "3" (three sections) into section names. */
export function parseSections(input: string): string[] {
  const text = input.trim().toUpperCase();
  if (!text) return [];
  if (/^\d+$/.test(text)) {
    const n = Math.min(Number(text), 26);
    return Array.from({ length: n }, (_, i) => String.fromCharCode(65 + i));
  }
  const range = /^([A-Z])\s*-\s*([A-Z])$/.exec(text);
  if (range) {
    const [a, b] = [range[1]!.charCodeAt(0), range[2]!.charCodeAt(0)];
    return Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => String.fromCharCode(a + i));
  }
  return [...new Set(text.split(/[,\s]+/).filter(Boolean))];
}

interface ClassRow {
  name: string;
  on: boolean;
  sections: string;
  existing?: SchoolClass;
  existingSections: string[];
}

/** Step 3: classes and sections for the current year (FR-SET-03). */
export function SetupClasses() {
  const navigate = useNavigate();
  const [year, setYear] = useState<AcademicYear | null>(null);
  const [rows, setRows] = useState<ClassRow[] | null>(null);
  const [custom, setCustom] = useState('');
  const { error, busy, run } = useSaving();

  useEffect(() => {
    void run(async () => {
      const [years, classes] = await Promise.all([
        api<AcademicYear[]>('GET', '/v1/academic-years'),
        api<SchoolClass[]>('GET', '/v1/classes'),
      ]);
      const cur = years.find((y) => y.isCurrent) ?? null;
      setYear(cur);
      const sections = cur
        ? await api<Section[]>('GET', `/v1/sections?academicYearId=${cur.id}`)
        : [];
      const names = [
        ...STANDARD_CLASSES,
        ...classes.map((c) => c.name).filter((n) => !STANDARD_CLASSES.includes(n)),
      ];
      setRows(
        names.map((name) => {
          const existing = classes.find((c) => c.name === name);
          const existingSections = sections
            .filter((s) => s.classId === existing?.id)
            .map((s) => s.name);
          return {
            name,
            on: Boolean(existing),
            sections: existingSections.length ? existingSections.join(', ') : 'A',
            existing,
            existingSections,
          };
        }),
      );
    });
  }, []);

  const update = (i: number, patch: Partial<ClassRow>) =>
    setRows(rows!.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const addCustom = () => {
    const name = custom.trim();
    if (!name || rows!.some((r) => r.name.toLowerCase() === name.toLowerCase())) return;
    setRows([...rows!, { name, on: true, sections: 'A', existingSections: [] }]);
    setCustom('');
  };

  const chosen = rows?.filter((r) => r.on) ?? [];
  const sectionCount = chosen.reduce((n, r) => n + parseSections(r.sections).length, 0);

  const save = () =>
    run(async () => {
      if (!year) throw new Error('Set up the academic year first.');
      const toCreate = chosen.filter((r) => !r.existing).map((r) => r.name);
      const created = toCreate.length
        ? await api<SchoolClass[]>('POST', '/v1/classes', { names: toCreate })
        : [];
      for (const r of chosen) {
        const cls = r.existing ?? created.find((c) => c.name === r.name);
        if (!cls) continue;
        for (const name of parseSections(r.sections)) {
          if (r.existingSections.includes(name)) continue;
          await api('POST', '/v1/sections', { academicYearId: year.id, classId: cls.id, name });
        }
      }
      navigate('/home');
    });

  if (!rows)
    return (
      <SetupShell>
        {error ? <div className="error">{error}</div> : <div className="card">Loading…</div>}
      </SetupShell>
    );
  if (!year) {
    return (
      <SetupShell>
        <div className="card">
          <h1>Classes and sections</h1>
          <div>Please set up the academic year first.</div>
          <button className="primary" onClick={() => navigate('/setup/year')}>
            Go to academic year
          </button>
        </div>
      </SetupShell>
    );
  }

  return (
    <SetupShell>
      <div className="card">
        <h1>Which classes does your school have?</h1>
        <div className="hint">
          Tick the classes, then type their sections for {year.label}: “A, B”, “A-D” or a number
          like 3. You can change this later.
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Class</th>
                <th>Sections</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.name}>
                  <td>
                    <label className="check" style={{ alignItems: 'center' }}>
                      <input
                        type="checkbox"
                        checked={r.on}
                        disabled={Boolean(r.existing)}
                        onChange={(e) => update(i, { on: e.target.checked })}
                        aria-label={`Offer ${r.name}`}
                      />
                      {r.name}
                    </label>
                  </td>
                  <td>
                    {r.on ? (
                      <input
                        aria-label={`Sections of ${r.name}`}
                        value={r.sections}
                        onChange={(e) => update(i, { sections: e.target.value })}
                        style={{ maxWidth: 200 }}
                      />
                    ) : (
                      <span className="hint">Not offered</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="row">
          <div className="field" style={{ flex: '2 1 220px' }}>
            <label htmlFor="custom">Add a class with your own name</label>
            <input
              id="custom"
              placeholder="For example: Play group, Class 11 Science"
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
            />
          </div>
          <button type="button" className="secondary" onClick={addCustom}>
            Add class
          </button>
        </div>
        <div className="hint">
          {chosen.length} classes and {sectionCount} sections. Classes already saved stay; you can
          rename or archive them in Settings.
        </div>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="actions">
          <button type="button" className="secondary" onClick={() => navigate('/setup/year')}>
            Back
          </button>
          <button
            className="primary"
            disabled={busy || chosen.length === 0}
            onClick={() => void save()}
          >
            Save and finish
          </button>
        </div>
      </div>
    </SetupShell>
  );
}
