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
        <div className="hint">
          Choosing subject teachers for each section comes in the next update.
        </div>
      </div>
    </>
  );
}
