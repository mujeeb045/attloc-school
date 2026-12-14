import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, errorText, type SchoolClass } from '../api';

/* Admission enquiries (FR-STU-08, CHG-18): list, new enquiry, and one enquiry. */

const STATUS: Record<string, string> = {
  new: 'Not sent yet',
  with_principal: 'With principal',
  more_info: 'More information needed',
  approved: 'Approved – ready to admit',
  admitted: 'Admitted',
  not_joining: 'Not joining',
};

const HEARD: Record<string, string> = {
  friend: 'Friend or relative',
  sibling: 'Brother or sister here',
  website: 'Website',
  social_media: 'Social media',
  banner: 'Banner or pamphlet',
  walk_in: 'Walked in',
  phone: 'Phone call',
  other: 'Other',
};

interface Row {
  id: string;
  enquiryNo: string;
  parentName: string;
  mobile: string;
  status: string;
  followUpOn: string | null;
  createdAt: string;
  children: { name: string; className: string; studentId: string | null }[];
}

interface Detail {
  id: string;
  enquiryNo: string;
  parentName: string;
  relation: string;
  mobile: string;
  altMobile: string | null;
  email: string | null;
  area: string | null;
  transportNeeded: boolean;
  heardFrom: string | null;
  followUpOn: string | null;
  notes: string | null;
  status: string;
  decisionNote: string | null;
  children: {
    id: string;
    name: string;
    dob: string | null;
    className: string;
    currentSchool: string | null;
    studentId: string | null;
  }[];
  events: { action: string; note: string | null; at: string; by: string | null }[];
  canDecide: boolean;
}

export function EnquiryList() {
  const [status, setStatus] = useState('open');
  const [q, setQ] = useState('');
  const [data, setData] = useState<{ canDecide: boolean; enquiries: Row[] }>();
  const [error, setError] = useState('');

  useEffect(() => {
    const params = new URLSearchParams({ status });
    if (q.trim()) params.set('q', q.trim());
    const t = setTimeout(() => {
      api<{ canDecide: boolean; enquiries: Row[] }>('GET', `/v1/enquiries?${params}`)
        .then(setData)
        .catch((err) => setError(errorText(err)));
    }, 250);
    return () => clearTimeout(t);
  }, [status, q]);

  const waiting = data?.enquiries.filter((e) => e.status === 'with_principal').length ?? 0;

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h1>Admission enquiries</h1>
        <Link className="button primary" to="/enquiries/new">
          New enquiry
        </Link>
      </div>
      {data?.canDecide && waiting > 0 && (
        <div className="ok">
          {waiting} {waiting === 1 ? 'enquiry waits' : 'enquiries wait'} for your decision.
        </div>
      )}
      <div className="row">
        <div className="field" style={{ flex: 2 }}>
          <label htmlFor="eq">Search</label>
          <input
            id="eq"
            placeholder="Parent, child, mobile or ENQ number"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="es">Show</label>
          <select id="es" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="open">Open enquiries</option>
            <option value="with_principal">With principal</option>
            <option value="approved">Approved</option>
            <option value="admitted">Admitted</option>
            <option value="not_joining">Not joining</option>
            <option value="all">All</option>
          </select>
        </div>
      </div>
      {error && <div className="error">{error}</div>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>No.</th>
              <th>Child</th>
              <th>Parent</th>
              <th>Mobile</th>
              <th>Status</th>
              <th>Follow up</th>
            </tr>
          </thead>
          <tbody>
            {data?.enquiries.map((e) => (
              <tr key={e.id}>
                <td>
                  <Link to={`/enquiries/${e.id}`}>{e.enquiryNo}</Link>
                </td>
                <td>{e.children.map((c) => `${c.name} (${c.className})`).join(', ')}</td>
                <td>{e.parentName}</td>
                <td>{e.mobile}</td>
                <td>{STATUS[e.status]}</td>
                <td>{e.followUpOn ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data && data.enquiries.length === 0 && <div className="hint">No enquiries here.</div>}
    </div>
  );
}

export function NewEnquiry() {
  const navigate = useNavigate();
  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [f, setF] = useState({
    parentName: '',
    relation: 'father',
    mobile: '',
    area: '',
    heardFrom: '',
    followUpOn: '',
    notes: '',
    transportNeeded: false,
    consent: false,
  });
  const [children, setChildren] = useState([{ name: '', dob: '', classId: '', currentSchool: '' }]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api<SchoolClass[]>('GET', '/v1/classes').then(setClasses);
  }, []);

  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: e.target.value });

  async function save(e: FormEvent, send: boolean) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const opt = (v: string) => (v.trim() ? v.trim() : undefined);
    try {
      const created = await api<{ id: string }>('POST', '/v1/enquiries', {
        parentName: f.parentName,
        relation: f.relation,
        mobile: f.mobile,
        area: opt(f.area),
        heardFrom: opt(f.heardFrom),
        followUpOn: opt(f.followUpOn),
        notes: opt(f.notes),
        transportNeeded: f.transportNeeded,
        consent: f.consent,
        send,
        children: children.map((c) => ({
          name: c.name,
          dob: opt(c.dob),
          classId: c.classId,
          currentSchool: opt(c.currentSchool),
        })),
      });
      navigate(`/enquiries/${created.id}`, { replace: true });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const ready = f.parentName && f.mobile && f.consent && children.every((c) => c.name && c.classId);

  return (
    <form className="card" onSubmit={(e) => void save(e, true)}>
      <div className="hint">
        <Link to="/enquiries">← Enquiries</Link>
      </div>
      <h1>New admission enquiry</h1>
      <h2>Child</h2>
      {children.map((c, i) => (
        <div className="row" key={i}>
          <div className="field">
            <label htmlFor={`cn${i}`}>Child’s name</label>
            <input
              id={`cn${i}`}
              value={c.name}
              onChange={(e) =>
                setChildren(children.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))
              }
            />
          </div>
          <div className="field">
            <label htmlFor={`cd${i}`}>Date of birth</label>
            <input
              id={`cd${i}`}
              type="date"
              value={c.dob}
              onChange={(e) =>
                setChildren(children.map((x, j) => (j === i ? { ...x, dob: e.target.value } : x)))
              }
            />
          </div>
          <div className="field">
            <label htmlFor={`cc${i}`}>Class wanted</label>
            <select
              id={`cc${i}`}
              value={c.classId}
              onChange={(e) =>
                setChildren(
                  children.map((x, j) => (j === i ? { ...x, classId: e.target.value } : x)),
                )
              }
            >
              <option value="">Choose…</option>
              {classes.map((cl) => (
                <option key={cl.id} value={cl.id}>
                  {cl.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`cs${i}`}>Current school</label>
            <input
              id={`cs${i}`}
              value={c.currentSchool}
              onChange={(e) =>
                setChildren(
                  children.map((x, j) => (j === i ? { ...x, currentSchool: e.target.value } : x)),
                )
              }
            />
          </div>
        </div>
      ))}
      {children.length < 5 && (
        <div>
          <button
            type="button"
            className="link"
            onClick={() =>
              setChildren([...children, { name: '', dob: '', classId: '', currentSchool: '' }])
            }
          >
            + Another child in the same family
          </button>
        </div>
      )}
      <h2>Parent</h2>
      <div className="row">
        <div className="field">
          <label htmlFor="pn">Parent’s name</label>
          <input id="pn" value={f.parentName} onChange={set('parentName')} />
        </div>
        <div className="field" style={{ maxWidth: 150 }}>
          <label htmlFor="pr">Relation</label>
          <select id="pr" value={f.relation} onChange={set('relation')}>
            <option value="father">Father</option>
            <option value="mother">Mother</option>
            <option value="guardian">Guardian</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="pm">Mobile</label>
          <input id="pm" inputMode="tel" value={f.mobile} onChange={set('mobile')} />
        </div>
        <div className="field">
          <label htmlFor="pa">Area</label>
          <input id="pa" value={f.area} onChange={set('area')} />
        </div>
      </div>
      <div className="row">
        <div className="field">
          <label htmlFor="hf">How they heard of us</label>
          <select id="hf" value={f.heardFrom} onChange={set('heardFrom')}>
            <option value="">Choose…</option>
            {Object.entries(HEARD).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="fu">Follow up on</label>
          <input id="fu" type="date" value={f.followUpOn} onChange={set('followUpOn')} />
        </div>
        <div className="field" style={{ flex: 2 }}>
          <label htmlFor="nt">Notes</label>
          <input id="nt" value={f.notes} onChange={set('notes')} />
        </div>
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={f.transportNeeded}
          onChange={(e) => setF({ ...f, transportNeeded: e.target.checked })}
        />
        Needs school transport
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={f.consent}
          onChange={(e) => setF({ ...f, consent: e.target.checked })}
        />
        The parent agreed that the school keeps these details for the admission. They are removed
        after 12 months if the child does not join.
      </label>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div className="actions">
        <button
          type="button"
          className="secondary"
          disabled={busy || !ready}
          onClick={(e) => void save(e, false)}
        >
          Save, send later
        </button>
        <button className="primary" disabled={busy || !ready}>
          Save and send to principal
        </button>
      </div>
    </form>
  );
}

export function EnquiryPage() {
  const { id } = useParams();
  const [e, setE] = useState<Detail>();
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Detail>('GET', `/v1/enquiries/${id}`)
      .then(setE)
      .catch((err) => setError(errorText(err)));
  }, [id]);

  async function act(path: string, body: object) {
    setBusy(true);
    setError('');
    try {
      setE(await api<Detail>('POST', `/v1/enquiries/${id}/${path}`, body));
      setNote('');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (!e)
    return <div className="card">{error ? <div className="error">{error}</div> : 'Loading…'}</div>;

  const closed = e.status === 'admitted' || e.status === 'not_joining';
  const canDecideNow = e.canDecide && (e.status === 'with_principal' || e.status === 'more_info');

  return (
    <div className="card">
      <div className="hint">
        <Link to="/enquiries">← Enquiries</Link>
      </div>
      <h1>
        {e.enquiryNo} · {e.children.map((c) => c.name).join(', ')}
      </h1>
      <div>
        <strong>{STATUS[e.status]}</strong>
        {e.decisionNote ? ` · “${e.decisionNote}”` : ''}
      </div>
      <table>
        <tbody>
          <tr>
            <th>Parent</th>
            <td>
              {e.parentName} ({e.relation}) · {e.mobile}
              {e.area ? ` · ${e.area}` : ''}
            </td>
          </tr>
          <tr>
            <th>Heard of us</th>
            <td>{e.heardFrom ? HEARD[e.heardFrom] : '—'}</td>
          </tr>
          <tr>
            <th>Transport</th>
            <td>{e.transportNeeded ? 'Needed' : 'Not needed'}</td>
          </tr>
          {e.notes && (
            <tr>
              <th>Notes</th>
              <td>{e.notes}</td>
            </tr>
          )}
        </tbody>
      </table>

      <h2>Children</h2>
      <div className="table-wrap">
        <table>
          <tbody>
            {e.children.map((c) => (
              <tr key={c.id}>
                <td>{c.name}</td>
                <td>Class {c.className}</td>
                <td>{c.dob ?? ''}</td>
                <td>{c.currentSchool ?? ''}</td>
                <td style={{ textAlign: 'right' }}>
                  {c.studentId ? (
                    <Link to={`/students/${c.studentId}`}>Admitted – open profile</Link>
                  ) : e.status === 'approved' ? (
                    <Link className="button primary" to={`/students/new?enquiryChild=${c.id}`}>
                      Admit
                    </Link>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {!closed && (
        <>
          <div className="field">
            <label htmlFor="note">
              {canDecideNow ? 'Note for the office (needed to ask for more)' : 'Add a note'}
            </label>
            <input id="note" value={note} onChange={(ev) => setNote(ev.target.value)} />
          </div>
          <div
            className="actions"
            style={{ justifyContent: 'flex-start', gap: 12, flexWrap: 'wrap' }}
          >
            {canDecideNow && (
              <>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    void act('decide', { decision: 'approved', ...(note ? { note } : {}) })
                  }
                >
                  Approve admission
                </button>
                <button
                  className="secondary"
                  disabled={busy || !note}
                  onClick={() => void act('decide', { decision: 'more_info', note })}
                >
                  Ask for more information
                </button>
              </>
            )}
            {(e.status === 'new' || e.status === 'more_info') && (
              <button
                className="primary"
                disabled={busy}
                onClick={() => void act('send', note ? { note } : {})}
              >
                Send to principal
              </button>
            )}
            <button
              className="secondary"
              disabled={busy || !note}
              onClick={() => void act('notes', { note })}
            >
              Add note
            </button>
            <button
              className="link"
              disabled={busy}
              onClick={() =>
                void act('decide', { decision: 'not_joining', ...(note ? { note } : {}) })
              }
            >
              Mark as not joining
            </button>
          </div>
        </>
      )}

      <h2>History</h2>
      <ul>
        {e.events.map((ev, i) => (
          <li key={i}>
            {new Date(ev.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} ·{' '}
            {EVENT[ev.action] ?? ev.action}
            {ev.by ? ` by ${ev.by}` : ''}
            {ev.note ? `: ${ev.note}` : ''}
          </li>
        ))}
      </ul>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

const EVENT: Record<string, string> = {
  created: 'Enquiry recorded',
  sent: 'Sent to principal',
  approved: 'Approved',
  more_info: 'More information asked',
  not_joining: 'Marked not joining',
  note: 'Note',
  admitted: 'Admitted',
};
