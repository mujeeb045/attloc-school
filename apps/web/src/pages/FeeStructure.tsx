import { useEffect, useState } from 'react';
import { expandInstalments, formatRupees, parseRupees, type FeeFrequency } from '@attloc/shared';
import { api, errorText, type AcademicYear } from '../api';

/* Fee structure per class and year (FR-FEE-01, 02, 04 late fee). Office staff. */

interface FeeHead {
  id: string;
  name: string;
  kind: string;
  status: string;
}
interface ClassRow {
  classId: string;
  className: string;
  structureId: string | null;
  status: 'draft' | 'published' | null;
  totalPaise: number;
}
interface Item {
  feeHeadId: string;
  headName?: string;
  frequency: FeeFrequency;
  appliesTo: 'all' | 'new_admissions' | 'opted_in';
  instalmentLabel: string;
  dueOn: string;
  amountPaise: number;
}
interface Structure {
  id: string;
  name: string;
  status: 'draft' | 'published';
  items: Item[];
  lateFee: {
    kind: 'fixed' | 'per_day';
    amountPaise: number;
    graceDays: number;
    maxPaise: number | null;
  } | null;
  studentsBilled: number;
  canUnpublish: boolean;
}

const FREQUENCY: Record<FeeFrequency, string> = {
  one_time: 'One time',
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  term: 'Term (3 a year)',
  half_yearly: 'Half-yearly',
  annual: 'Annual',
};
const APPLIES: Record<Item['appliesTo'], string> = {
  all: 'Every student',
  new_admissions: 'New admissions only',
  opted_in: 'Only students who opt in',
};

const rupees = (p: number) => formatRupees(p);
const toPaise = (s: string): number | null => {
  try {
    const v = parseRupees(s);
    return v >= 0 ? v : null;
  } catch {
    return null;
  }
};

export function FeeStructure() {
  const [years, setYears] = useState<AcademicYear[]>([]);
  const [yearId, setYearId] = useState('');
  const [classes, setClasses] = useState<ClassRow[]>([]);
  const [heads, setHeads] = useState<FeeHead[]>([]);
  const [classId, setClassId] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([
      api<AcademicYear[]>('GET', '/v1/academic-years'),
      api<FeeHead[]>('GET', '/v1/fee-heads'),
    ])
      .then(([ys, hs]) => {
        const open = ys.filter((y) => y.status !== 'closed');
        setYears(open);
        setYearId((open.find((y) => y.isCurrent) ?? open[0])?.id ?? '');
        setHeads(hs);
      })
      .catch((err) => setError(errorText(err)));
  }, []);

  async function loadClasses(id = yearId) {
    if (!id) return;
    setClasses(await api<ClassRow[]>('GET', `/v1/fee-structures?academicYearId=${id}`));
  }

  useEffect(() => {
    loadClasses().catch((err) => setError(errorText(err)));
    setClassId('');
  }, [yearId]);

  const year = years.find((y) => y.id === yearId);

  return (
    <>
      <div className="card">
        <h1>Fee structure</h1>
        <div className="hint">
          Set each class&apos;s fees for the year. Publishing a class bills every student in it, and
          students added later are billed when they join.
        </div>
        <div className="field" style={{ maxWidth: 320 }}>
          <label htmlFor="fee-year">Year</label>
          <select id="fee-year" value={yearId} onChange={(e) => setYearId(e.target.value)}>
            {years.map((y) => (
              <option key={y.id} value={y.id}>
                {y.label}
              </option>
            ))}
          </select>
        </div>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Class</th>
                <th>Fees a year (every student)</th>
                <th>State</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {classes.map((c) => (
                <tr key={c.classId}>
                  <td>{c.className}</td>
                  <td>{c.structureId ? rupees(c.totalPaise) : '-'}</td>
                  <td>
                    {c.status === 'published'
                      ? 'Published'
                      : c.status === 'draft'
                        ? 'Draft'
                        : 'Not set'}
                  </td>
                  <td>
                    <button className="link" onClick={() => setClassId(c.classId)}>
                      {c.structureId ? 'Open' : 'Set fees'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {classId && year && (
        <StructureEditor
          key={`${yearId}-${classId}`}
          year={year}
          classRow={classes.find((c) => c.classId === classId)!}
          classes={classes}
          heads={heads}
          onHeads={setHeads}
          onSaved={() => void loadClasses()}
        />
      )}
    </>
  );
}

function StructureEditor({
  year,
  classRow,
  classes,
  heads,
  onHeads,
  onSaved,
}: {
  year: AcademicYear;
  classRow: ClassRow;
  classes: ClassRow[];
  heads: FeeHead[];
  onHeads: (h: FeeHead[]) => void;
  onSaved: () => void;
}) {
  const [s, setS] = useState<Structure | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [late, setLate] = useState({ on: false, kind: 'fixed', amount: '', grace: '0', max: '' });
  const [add, setAdd] = useState({
    feeHeadId: heads[0]?.id ?? '',
    frequency: 'term' as FeeFrequency,
    appliesTo: 'all' as Item['appliesTo'],
    firstDue: year.startsOn,
    amount: '',
  });
  const [newHead, setNewHead] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [sure, setSure] = useState(false);

  function take(st: Structure | null) {
    setS(st);
    setItems(st?.items ?? []);
    setLate(
      st?.lateFee
        ? {
            on: true,
            kind: st.lateFee.kind,
            amount: String(st.lateFee.amountPaise / 100),
            grace: String(st.lateFee.graceDays),
            max: st.lateFee.maxPaise != null ? String(st.lateFee.maxPaise / 100) : '',
          }
        : { on: false, kind: 'fixed', amount: '', grace: '0', max: '' },
    );
    setSure(false);
  }

  useEffect(() => {
    if (classRow.structureId) {
      api<Structure>('GET', `/v1/fee-structures/${classRow.structureId}`)
        .then(take)
        .catch((err) => setError(errorText(err)));
    } else take(null);
  }, [classRow.structureId]);

  const locked = s?.status === 'published';
  const headName = (id: string) => heads.find((h) => h.id === id)?.name ?? '';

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

  function addFee() {
    const amountPaise = toPaise(add.amount);
    if (!add.feeHeadId || amountPaise == null || amountPaise === 0) {
      setError('Choose a fee and enter its amount for each instalment.');
      return;
    }
    setError('');
    const rows = expandInstalments(add.frequency, add.firstDue, year.endsOn).map((i) => ({
      feeHeadId: add.feeHeadId,
      frequency: add.frequency,
      appliesTo: add.appliesTo,
      instalmentLabel: i.label,
      dueOn: i.dueOn,
      amountPaise,
    }));
    setItems([...items, ...rows]);
    setAdd({ ...add, amount: '' });
  }

  async function copyFrom(otherId: string) {
    const other = classes.find((c) => c.classId === otherId);
    if (!other?.structureId) return;
    const st = await api<Structure>('GET', `/v1/fee-structures/${other.structureId}`);
    setItems(st.items.map(({ headName: _h, ...i }) => i));
    if (st.lateFee) {
      setLate({
        on: true,
        kind: st.lateFee.kind,
        amount: String(st.lateFee.amountPaise / 100),
        grace: String(st.lateFee.graceDays),
        max: st.lateFee.maxPaise != null ? String(st.lateFee.maxPaise / 100) : '',
      });
    }
    setNote(`Copied the fees of class ${other.className}. Change anything, then save.`);
  }

  function body() {
    const amount = toPaise(late.amount);
    return {
      academicYearId: year.id,
      classId: classRow.classId,
      items: items.map(({ headName: _h, ...i }) => i),
      lateFee:
        late.on && amount
          ? {
              kind: late.kind,
              amountPaise: amount,
              graceDays: Number(late.grace) || 0,
              maxPaise: late.max ? toPaise(late.max) : null,
            }
          : null,
    };
  }

  const yearTotal = items
    .filter((i) => i.appliesTo === 'all')
    .reduce((t, i) => t + i.amountPaise, 0);

  return (
    <div className="card">
      <h2>
        Class {classRow.className} fees, {year.label}
      </h2>
      {locked ? (
        <div className="ok">
          Published. {s!.studentsBilled} students are billed.{' '}
          {s!.canUnpublish
            ? 'To change it, unpublish first: their dues are cancelled and created again when you publish.'
            : 'Fees have been paid against it, so change a student’s fees on their profile (concession) instead.'}
        </div>
      ) : (
        classes.some((c) => c.structureId && c.classId !== classRow.classId) && (
          <div className="field" style={{ maxWidth: 320 }}>
            <label htmlFor="copy-from">Copy from another class</label>
            <select
              id="copy-from"
              value=""
              onChange={(e) => void run(() => copyFrom(e.target.value))}
            >
              <option value="">Choose a class</option>
              {classes
                .filter((c) => c.structureId && c.classId !== classRow.classId)
                .map((c) => (
                  <option key={c.classId} value={c.classId}>
                    {c.className}
                  </option>
                ))}
            </select>
          </div>
        )
      )}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Fee</th>
              <th>Instalment</th>
              <th>Due on</th>
              <th>Amount</th>
              <th>Who pays</th>
              {!locked && <th />}
            </tr>
          </thead>
          <tbody>
            {items.length === 0 && (
              <tr>
                <td colSpan={6} className="hint">
                  No fees yet. Add them below.
                </td>
              </tr>
            )}
            {items.map((i, n) => (
              <tr key={n}>
                <td>{i.headName ?? headName(i.feeHeadId)}</td>
                <td>{i.instalmentLabel || FREQUENCY[i.frequency]}</td>
                <td>
                  {locked ? (
                    i.dueOn
                  ) : (
                    <input
                      type="date"
                      aria-label={`Due date ${n + 1}`}
                      min={year.startsOn}
                      max={year.endsOn}
                      value={i.dueOn}
                      onChange={(e) =>
                        setItems(
                          items.map((x, k) => (k === n ? { ...x, dueOn: e.target.value } : x)),
                        )
                      }
                    />
                  )}
                </td>
                <td>
                  {locked ? (
                    rupees(i.amountPaise)
                  ) : (
                    <input
                      aria-label={`Amount ${n + 1}`}
                      inputMode="decimal"
                      style={{ maxWidth: 140 }}
                      defaultValue={String(i.amountPaise / 100)}
                      onBlur={(e) => {
                        const v = toPaise(e.target.value);
                        if (v != null)
                          setItems(items.map((x, k) => (k === n ? { ...x, amountPaise: v } : x)));
                      }}
                    />
                  )}
                </td>
                <td>{APPLIES[i.appliesTo]}</td>
                {!locked && (
                  <td>
                    <button
                      className="link"
                      onClick={() => setItems(items.filter((_, k) => k !== n))}
                    >
                      Remove
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div>
        <strong>Every student pays {rupees(yearTotal)} a year</strong>
        <span className="hint"> (plus any new-admission and optional fees)</span>
      </div>

      {!locked && (
        <>
          <h2>Add a fee</h2>
          <div className="row">
            <div className="field">
              <label htmlFor="add-head">Fee</label>
              <select
                id="add-head"
                value={add.feeHeadId}
                onChange={(e) => setAdd({ ...add, feeHeadId: e.target.value })}
              >
                {heads
                  .filter((h) => h.status === 'active')
                  .map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name}
                    </option>
                  ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="add-freq">How often</label>
              <select
                id="add-freq"
                value={add.frequency}
                onChange={(e) => setAdd({ ...add, frequency: e.target.value as FeeFrequency })}
              >
                {Object.entries(FREQUENCY).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="add-first">First due date</label>
              <input
                id="add-first"
                type="date"
                min={year.startsOn}
                max={year.endsOn}
                value={add.firstDue}
                onChange={(e) => setAdd({ ...add, firstDue: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="add-amount">Amount each time (₹)</label>
              <input
                id="add-amount"
                inputMode="decimal"
                value={add.amount}
                onChange={(e) => setAdd({ ...add, amount: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="add-who">Who pays</label>
              <select
                id="add-who"
                value={add.appliesTo}
                onChange={(e) => setAdd({ ...add, appliesTo: e.target.value as Item['appliesTo'] })}
              >
                {Object.entries(APPLIES).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="actions" style={{ justifyContent: 'flex-start' }}>
            <button className="secondary" onClick={addFee}>
              Add fee
            </button>
          </div>
          <div className="row">
            <div className="field">
              <label htmlFor="new-head">A fee that is not listed</label>
              <input
                id="new-head"
                placeholder="Lab fee, Books, Uniform…"
                value={newHead}
                onChange={(e) => setNewHead(e.target.value)}
              />
            </div>
            <button
              className="secondary"
              disabled={!newHead.trim() || busy}
              onClick={() =>
                void run(async () => {
                  const h = await api<FeeHead>('POST', '/v1/fee-heads', { name: newHead });
                  onHeads([...heads, h]);
                  setAdd({ ...add, feeHeadId: h.id });
                  setNewHead('');
                })
              }
            >
              Add to list
            </button>
          </div>

          <h2>Late fee</h2>
          <label className="check">
            <input
              type="checkbox"
              checked={late.on}
              onChange={(e) => setLate({ ...late, on: e.target.checked })}
            />
            Charge a late fee when a fee is not paid on time
          </label>
          {late.on && (
            <div className="row">
              <div className="field">
                <label htmlFor="late-kind">Charge</label>
                <select
                  id="late-kind"
                  value={late.kind}
                  onChange={(e) => setLate({ ...late, kind: e.target.value })}
                >
                  <option value="fixed">A fixed amount, once</option>
                  <option value="per_day">An amount for each day late</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="late-amount">Amount (₹)</label>
                <input
                  id="late-amount"
                  inputMode="decimal"
                  value={late.amount}
                  onChange={(e) => setLate({ ...late, amount: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="late-grace">Days of grace</label>
                <input
                  id="late-grace"
                  inputMode="numeric"
                  value={late.grace}
                  onChange={(e) => setLate({ ...late, grace: e.target.value })}
                />
              </div>
              {late.kind === 'per_day' && (
                <div className="field">
                  <label htmlFor="late-max">Most it can reach (₹)</label>
                  <input
                    id="late-max"
                    inputMode="decimal"
                    value={late.max}
                    onChange={(e) => setLate({ ...late, max: e.target.value })}
                  />
                </div>
              )}
            </div>
          )}
        </>
      )}
      {locked && s?.lateFee && (
        <div className="hint">
          Late fee: {rupees(s.lateFee.amountPaise)}
          {s.lateFee.kind === 'per_day' ? ' a day' : ' once'} after {s.lateFee.graceDays} days
          {s.lateFee.maxPaise != null ? `, at most ${rupees(s.lateFee.maxPaise)}` : ''}.
        </div>
      )}

      {note && <div className="ok">{note}</div>}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div className="actions" style={{ justifyContent: 'flex-start', gap: 12 }}>
        {!locked && (
          <>
            <button
              className="secondary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  take(await api<Structure>('PUT', '/v1/fee-structures', body()));
                  setNote('Saved as a draft. Students are not billed until you publish.');
                  onSaved();
                })
              }
            >
              Save draft
            </button>
            {sure ? (
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const saved = await api<Structure>('PUT', '/v1/fee-structures', body());
                    const res = await api<Structure & { duesCreated: number }>(
                      'POST',
                      `/v1/fee-structures/${saved.id}/publish`,
                      {},
                    );
                    take(res);
                    setNote(`Published. ${res.studentsBilled} students billed.`);
                    onSaved();
                  })
                }
              >
                Yes, bill class {classRow.className}
              </button>
            ) : (
              <button
                className="primary"
                disabled={busy || items.length === 0}
                onClick={() => setSure(true)}
              >
                Publish
              </button>
            )}
          </>
        )}
        {locked && s?.canUnpublish && (
          <button
            className="secondary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                take(await api<Structure>('POST', `/v1/fee-structures/${s.id}/unpublish`, {}));
                setNote('Back to draft. The dues it made have been cancelled.');
                onSaved();
              })
            }
          >
            Unpublish to change
          </button>
        )}
      </div>
    </div>
  );
}
