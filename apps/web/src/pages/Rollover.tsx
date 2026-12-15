import { useEffect, useMemo, useState } from 'react';
import { api, errorText } from '../api';

interface RolloverOverview {
  fromYear: { id: string; label: string; endsOn: string };
  years: { id: string; label: string; startsOn: string }[];
  toYearId: string | null;
  rollover: {
    id: string;
    status: 'draft' | 'scheduled' | 'started';
    startsOn: string;
    startedAt: string | null;
    undoUntil: string | null;
    plan: { classMap: Record<string, string | null>; repeat: string[]; leave: string[] };
    canUndo: boolean;
  } | null;
  classes: {
    id: string;
    name: string;
    students: number;
    proposedTo: string | null;
    newSections: string[];
  }[];
  students: {
    id: string;
    firstName: string;
    lastName: string | null;
    admissionNo: string | null;
    classId: string;
    sectionName: string | null;
  }[];
  joiningNextYear: number;
}

type Choice = 'up' | 'repeat' | 'leave';
const LEAVES = '__leaves__';

function formatDate(iso: string): string {
  return new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/** Year rollover (FR-SET-06): move students to next year's classes, with undo for 7 days. */
export function Rollover() {
  const [o, setO] = useState<RolloverOverview | null>(null);
  const [toYearId, setToYearId] = useState('');
  const [classMap, setClassMap] = useState<Record<string, string | null>>({});
  const [choice, setChoice] = useState<Record<string, Choice>>({});
  const [showClass, setShowClass] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState<'' | 'confirm' | 'undo'>('');
  const [dirty, setDirty] = useState(false);

  function take(next: RolloverOverview) {
    setO(next);
    setToYearId(next.toYearId ?? '');
    const plan = next.rollover?.plan;
    const map: Record<string, string | null> = {};
    for (const c of next.classes) {
      map[c.id] = plan && c.id in plan.classMap ? (plan.classMap[c.id] ?? null) : c.proposedTo;
    }
    setClassMap(map);
    const ch: Record<string, Choice> = {};
    for (const id of plan?.repeat ?? []) ch[id] = 'repeat';
    for (const id of plan?.leave ?? []) ch[id] = 'leave';
    setChoice(ch);
    setShowClass((s) => s || next.classes.find((c) => c.students > 0)?.id || '');
    setDirty(false);
    setSure('');
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNote('');
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    api<RolloverOverview>('GET', '/v1/rollover')
      .then(take)
      .catch((err) => setError(errorText(err)));
  }, []);

  const summary = useMemo(() => {
    const s = { up: 0, repeat: 0, leave: 0, finish: 0 };
    for (const st of o?.students ?? []) {
      const c = choice[st.id];
      if (c === 'repeat') s.repeat += 1;
      else if (c === 'leave') s.leave += 1;
      else if (!classMap[st.classId]) s.finish += 1;
      else s.up += 1;
    }
    return s;
  }, [o, choice, classMap]);

  if (!o) {
    return <div className="card">{error || 'Loading…'}</div>;
  }

  const className = (id: string | null | undefined) =>
    o.classes.find((c) => c.id === id)?.name ?? '';
  const toYear = o.years.find((y) => y.id === toYearId);
  const r = o.rollover;

  if (r?.status === 'started') {
    return (
      <div className="card">
        <h1>Move to next year</h1>
        <div className="ok">
          Students moved from {o.fromYear.label} on {formatDate(r.startedAt ?? r.startsOn)}.
        </div>
        {r.canUndo && r.undoUntil ? (
          <>
            <div className="hint">
              You can undo this until {formatDate(r.undoUntil)}. Undo puts every student back in
              last year&apos;s class and makes {o.fromYear.label} the current year again.
            </div>
            {error && (
              <div className="error" role="alert">
                {error}
              </div>
            )}
            <div className="actions">
              {sure === 'undo' ? (
                <>
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => take(await api('POST', '/v1/rollover/undo', {})))
                    }
                  >
                    Yes, undo the move
                  </button>
                  <button className="secondary" onClick={() => setSure('')}>
                    Keep it
                  </button>
                </>
              ) : (
                <button className="secondary" onClick={() => setSure('undo')}>
                  Undo the move
                </button>
              )}
            </div>
          </>
        ) : (
          <div className="hint">The 7 days to undo have passed.</div>
        )}
      </div>
    );
  }

  if (o.years.length === 0) {
    const next = Number(o.fromYear.label.slice(0, 4)) + 1;
    return (
      <div className="card">
        <h1>Move to next year</h1>
        <div>First add the next academic year.</div>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="actions">
          <button
            className="primary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await api('POST', '/v1/academic-years', { startYear: next });
                take(await api('GET', '/v1/rollover'));
              })
            }
          >
            Add {next}-{String(next + 1).slice(2)}
          </button>
        </div>
        <div className="hint">It starts on 1 April. You can change the dates in Setup.</div>
      </div>
    );
  }

  const missingSections = o.classes.filter(
    (c) =>
      c.students > 0 &&
      classMap[c.id] &&
      !o.classes.find((t) => t.id === classMap[c.id])?.newSections.length,
  );
  const shown = o.students.filter((s) => s.classId === showClass);

  function edit<T>(set: (v: T) => void, v: T) {
    set(v);
    setDirty(true);
    setSure('');
  }

  async function save(): Promise<RolloverOverview> {
    const repeat = Object.keys(choice).filter((id) => choice[id] === 'repeat');
    const leave = Object.keys(choice).filter((id) => choice[id] === 'leave');
    return api<RolloverOverview>('PUT', '/v1/rollover', { toYearId, classMap, repeat, leave });
  }

  return (
    <div className="card">
      <h1>Move to next year</h1>
      <div className="hint">
        Plan where each class goes in the new year. Once you confirm, students move on the new
        year&apos;s first day (at once if it has already begun). You can undo it for 7 days.
      </div>

      <div className="row">
        <div className="field">
          <label>From</label>
          <div>{o.fromYear.label}</div>
        </div>
        <div className="field">
          <label htmlFor="to-year">To</label>
          <select
            id="to-year"
            value={toYearId}
            onChange={(e) => {
              const id = e.target.value;
              void run(async () => {
                setToYearId(id);
                const next = await api<RolloverOverview>('GET', `/v1/rollover?toYearId=${id}`);
                setO(next);
                setDirty(true);
              });
            }}
          >
            {o.years.map((y) => (
              <option key={y.id} value={y.id}>
                {y.label} (starts {formatDate(y.startsOn)})
              </option>
            ))}
          </select>
        </div>
      </div>

      <h2>Classes</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Class now</th>
              <th>Students</th>
              <th>Goes to</th>
              <th>Sections next year</th>
            </tr>
          </thead>
          <tbody>
            {o.classes.map((c) => {
              const target = o.classes.find((t) => t.id === classMap[c.id]);
              return (
                <tr key={c.id}>
                  <td>{c.name}</td>
                  <td>{c.students}</td>
                  <td>
                    <select
                      aria-label={`Class ${c.name} goes to`}
                      value={classMap[c.id] ?? LEAVES}
                      onChange={(e) =>
                        edit(setClassMap, {
                          ...classMap,
                          [c.id]: e.target.value === LEAVES ? null : e.target.value,
                        })
                      }
                    >
                      {o.classes.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                      <option value={LEAVES}>Leaves school (final class)</option>
                    </select>
                  </td>
                  <td>
                    {target
                      ? target.newSections.length
                        ? target.newSections.join(', ')
                        : 'None yet'
                      : '-'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {missingSections.length > 0 && (
        <div className="hint">
          Some classes have no sections in {toYear?.label} yet. Students still move, and you can put
          them in a section later.{' '}
          <button
            className="link"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const res = await api<{ copied: number; overview: RolloverOverview }>(
                  'POST',
                  '/v1/rollover/copy-sections',
                  { toYearId },
                );
                setO(res.overview);
                setNote(
                  `Copied ${res.copied} sections. Class teachers can be set in Classes and teachers.`,
                );
              })
            }
          >
            Copy this year&apos;s sections
          </button>
        </div>
      )}

      <h2>Students who repeat or leave</h2>
      <div className="hint">Everyone moves with their class unless you choose otherwise here.</div>
      <div className="field">
        <label htmlFor="show-class">Class</label>
        <select id="show-class" value={showClass} onChange={(e) => setShowClass(e.target.value)}>
          {o.classes
            .filter((c) => c.students > 0)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.students})
              </option>
            ))}
        </select>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Student</th>
              <th>Adm. no</th>
              <th>Section</th>
              <th>Next year</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((s) => (
              <tr key={s.id}>
                <td>
                  {s.firstName} {s.lastName ?? ''}
                </td>
                <td>{s.admissionNo ?? ''}</td>
                <td>{s.sectionName ?? ''}</td>
                <td>
                  <select
                    aria-label={`${s.firstName} next year`}
                    value={choice[s.id] ?? 'up'}
                    onChange={(e) =>
                      edit(setChoice, { ...choice, [s.id]: e.target.value as Choice })
                    }
                  >
                    <option value="up">
                      {classMap[s.classId]
                        ? `Moves to ${className(classMap[s.classId])}`
                        : 'Leaves (final class)'}
                    </option>
                    <option value="repeat">Repeats {className(s.classId)}</option>
                    <option value="leave">Leaves the school</option>
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Summary</h2>
      <ul>
        <li>{summary.up} move up a class</li>
        <li>{summary.repeat} repeat their class</li>
        <li>
          {summary.leave + summary.finish} leave ({summary.finish} finishing the final class)
        </li>
        <li>
          {o.joiningNextYear} new admissions joining in {toYear?.label}
        </li>
      </ul>

      {r?.status === 'scheduled' && !dirty && (
        <div className="ok">
          Confirmed. Students move on {formatDate(r.startsOn)} just after midnight. Changing the
          plan puts it back to a draft.
        </div>
      )}
      {note && <div className="ok">{note}</div>}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div className="actions">
        <button
          className="secondary"
          disabled={busy || !toYearId}
          onClick={() =>
            void run(async () => {
              take(await save());
              setNote('Plan saved as a draft.');
            })
          }
        >
          Save draft
        </button>
        {sure === 'confirm' ? (
          <>
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await save();
                  take(await api('POST', '/v1/rollover/confirm', {}));
                })
              }
            >
              Yes, move {o.students.length} students
              {toYear && toYear.startsOn > new Date().toISOString().slice(0, 10)
                ? ` on ${formatDate(toYear.startsOn)}`
                : ' now'}
            </button>
            <button className="secondary" onClick={() => setSure('')}>
              Not yet
            </button>
          </>
        ) : (
          (r?.status !== 'scheduled' || dirty) && (
            <button
              className="primary"
              disabled={busy || !toYearId}
              onClick={() => setSure('confirm')}
            >
              Confirm plan
            </button>
          )
        )}
      </div>
    </div>
  );
}
