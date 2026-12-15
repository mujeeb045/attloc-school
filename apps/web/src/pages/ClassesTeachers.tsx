import { useEffect, useState, type FormEvent } from 'react';
import { api, errorText, type AcademicYear } from '../api';

interface SectionRow {
  id: string;
  className: string;
  name: string;
  classTeacherMembershipId: string | null;
}
interface Teacher {
  membershipId: string;
  name: string;
}
interface Subject {
  id: string;
  name: string;
  code: string | null;
  status: string;
}

/** Class teachers for each section and the school's subjects (FR-SET-03, FR-SET-04). */
export function ClassesTeachers() {
  const [year, setYear] = useState<AcademicYear | null>(null);
  const [sections, setSections] = useState<SectionRow[]>([]);
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [newSubject, setNewSubject] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');

  async function load() {
    const years = await api<AcademicYear[]>('GET', '/v1/academic-years');
    const cur = years.find((y) => y.isCurrent) ?? null;
    setYear(cur);
    const [t, s, secs] = await Promise.all([
      api<Teacher[]>('GET', '/v1/staff/teachers'),
      api<Subject[]>('GET', '/v1/subjects'),
      cur ? api<SectionRow[]>('GET', `/v1/sections?academicYearId=${cur.id}`) : Promise.resolve([]),
    ]);
    setTeachers(t);
    setSubjects(s);
    setSections(secs);
  }

  useEffect(() => {
    load().catch((err) => setError(errorText(err)));
  }, []);

  async function setClassTeacher(section: SectionRow, membershipId: string) {
    setError('');
    setSaved('');
    try {
      await api('PATCH', `/v1/sections/${section.id}`, {
        classTeacherMembershipId: membershipId || null,
      });
      setSections(
        sections.map((s) =>
          s.id === section.id ? { ...s, classTeacherMembershipId: membershipId || null } : s,
        ),
      );
      setSaved(`Saved class teacher for ${section.className} ${section.name}.`);
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function addSubject(e: FormEvent) {
    e.preventDefault();
    setError('');
    try {
      await api('POST', '/v1/subjects', { name: newSubject });
      setNewSubject('');
      setSubjects(await api<Subject[]>('GET', '/v1/subjects'));
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <>
      <div className="card">
        <h1>Class teachers {year ? year.label : ''}</h1>
        <div className="hint">
          The class teacher marks attendance and receives parents’ leave requests and concerns. Add
          teachers on the Staff page first.
        </div>
        {sections.length === 0 ? (
          <div className="hint">No sections yet. Add classes and sections in Setup.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Class and section</th>
                  <th>Class teacher</th>
                </tr>
              </thead>
              <tbody>
                {sections.map((s) => (
                  <tr key={s.id}>
                    <td>
                      {s.className} {s.name}
                    </td>
                    <td>
                      <select
                        aria-label={`Class teacher of ${s.className} ${s.name}`}
                        value={s.classTeacherMembershipId ?? ''}
                        onChange={(e) => void setClassTeacher(s, e.target.value)}
                        style={{ maxWidth: 320 }}
                      >
                        <option value="">Not assigned</option>
                        {teachers.map((t) => (
                          <option key={t.membershipId} value={t.membershipId}>
                            {t.name}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {saved && (
          <div className="ok" role="status">
            {saved}
          </div>
        )}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
      </div>
      <div className="card">
        <h2>Subjects</h2>
        <div>
          {subjects.length ? (
            subjects.map((s) => s.name).join(', ')
          ) : (
            <span className="hint">No subjects yet.</span>
          )}
        </div>
        <form className="row" onSubmit={addSubject}>
          <div className="field" style={{ flex: '2 1 220px' }}>
            <label htmlFor="subject">Add a subject</label>
            <input
              id="subject"
              placeholder="Mathematics, English, Telugu…"
              value={newSubject}
              onChange={(e) => setNewSubject(e.target.value)}
            />
          </div>
          <button className="secondary" disabled={!newSubject.trim()}>
            Add subject
          </button>
        </form>
      </div>
      {sections.length > 0 && subjects.length > 0 && (
        <SubjectTeachers
          sections={sections}
          teachers={teachers}
          subjects={subjects.filter((s) => s.status === 'active')}
        />
      )}
    </>
  );
}

interface SectionSubject {
  subjectId: string;
  teacherMembershipId: string | null;
}

/** Which subjects each section studies and who teaches them (FR-SET-04). */
function SubjectTeachers({
  sections,
  teachers,
  subjects,
}: {
  sections: SectionRow[];
  teachers: Teacher[];
  subjects: Subject[];
}) {
  const [sectionId, setSectionId] = useState(sections[0]!.id);
  const [rows, setRows] = useState<Record<string, SectionSubject>>({});
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setSaved('');
    api<SectionSubject[]>('GET', `/v1/sections/${sectionId}/subjects`)
      .then((list) => setRows(Object.fromEntries(list.map((r) => [r.subjectId, r]))))
      .catch((err) => setError(errorText(err)));
  }, [sectionId]);

  const current = sections.find((s) => s.id === sectionId);

  function toggle(subjectId: string, on: boolean) {
    const next = { ...rows };
    if (on) next[subjectId] = { subjectId, teacherMembershipId: null };
    else delete next[subjectId];
    setRows(next);
    setSaved('');
  }

  async function save() {
    setBusy(true);
    setError('');
    try {
      await api('PUT', `/v1/sections/${sectionId}/subjects`, { subjects: Object.values(rows) });
      setSaved(`Saved subjects for ${current?.className} ${current?.name}.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card">
      <h2>Subject teachers</h2>
      <div className="hint">Subject teachers can see the students of the sections they teach.</div>
      <div className="field" style={{ maxWidth: 320 }}>
        <label htmlFor="subj-section">Section</label>
        <select id="subj-section" value={sectionId} onChange={(e) => setSectionId(e.target.value)}>
          {sections.map((s) => (
            <option key={s.id} value={s.id}>
              {s.className} {s.name}
            </option>
          ))}
        </select>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Subject</th>
              <th>Taught</th>
              <th>Teacher</th>
            </tr>
          </thead>
          <tbody>
            {subjects.map((sub) => {
              const row = rows[sub.id];
              return (
                <tr key={sub.id}>
                  <td>{sub.name}</td>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`${sub.name} taught`}
                      checked={!!row}
                      onChange={(e) => toggle(sub.id, e.target.checked)}
                    />
                  </td>
                  <td>
                    <select
                      aria-label={`${sub.name} teacher`}
                      disabled={!row}
                      value={row?.teacherMembershipId ?? ''}
                      onChange={(e) => {
                        setRows({
                          ...rows,
                          [sub.id]: {
                            subjectId: sub.id,
                            teacherMembershipId: e.target.value || null,
                          },
                        });
                        setSaved('');
                      }}
                      style={{ maxWidth: 320 }}
                    >
                      <option value="">Not assigned</option>
                      {teachers.map((t) => (
                        <option key={t.membershipId} value={t.membershipId}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {saved && (
        <div className="ok" role="status">
          {saved}
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div>
        <button className="primary" disabled={busy} onClick={() => void save()}>
          Save subjects
        </button>
      </div>
    </div>
  );
}
