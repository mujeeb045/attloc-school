import { useEffect, useState } from 'react';
import { api, errorText } from '../api';

/* Messages (FR-NOT-01, 08): write a notice, see sent notices with who has read them,
   and the staff inbox. Notices go by app push and the in-app inbox, free on every plan. */

type Audience = 'school' | 'classes' | 'sections' | 'students' | 'all_staff' | 'teachers';
interface SectionOpt {
  id: string;
  name: string;
  classId: string;
  className: string;
}
interface Sent {
  id: string;
  title: string;
  audience: Audience;
  publishedAt: string;
  postedByName: string | null;
  recipientCount: number;
  readCount: number;
  pushedCount: number;
  noAppCount: number;
}
interface InboxItem {
  id: string;
  title: string;
  body: string;
  createdAt: string;
  postedByName: string | null;
  read: boolean;
}

const AUDIENCE: Record<Audience, string> = {
  school: 'Whole school (parents)',
  classes: 'Classes (parents)',
  sections: 'Sections (parents)',
  students: 'Chosen students (parents)',
  all_staff: 'All staff',
  teachers: 'Teachers',
};
const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  });

type Tab = 'write' | 'sent' | 'inbox';

export function MessagesPage() {
  const [tab, setTab] = useState<Tab>('write');
  const [key, setKey] = useState(0);
  return (
    <div className="card">
      <h1>Messages</h1>
      <nav className="tabs" aria-label="Messages">
        {(
          [
            ['write', 'Write a notice'],
            ['sent', 'Sent and read'],
            ['inbox', 'My inbox'],
          ] as [Tab, string][]
        ).map(([k, label]) => (
          <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
      </nav>
      <div style={{ marginTop: 12 }}>
        {tab === 'write' && (
          <WriteNotice
            onSent={() => {
              setKey((k) => k + 1);
              setTab('sent');
            }}
          />
        )}
        {tab === 'sent' && <SentList key={key} />}
        {tab === 'inbox' && <Inbox />}
      </div>
    </div>
  );
}

function WriteNotice({ onSent }: { onSent: () => void }) {
  const [opts, setOpts] = useState<{
    canSendToSchool: boolean;
    canSendToStaff: boolean;
    sections: SectionOpt[];
  } | null>(null);
  const [audience, setAudience] = useState<Audience>('sections');
  const [ids, setIds] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [people, setPeople] = useState<number | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<NonNullable<typeof opts>>('GET', '/v1/notices/audiences')
      .then((o) => {
        setOpts(o);
        if (o.canSendToSchool) setAudience('school');
      })
      .catch((err) => setError(errorText(err)));
  }, []);
  const classes = [
    ...new Map((opts?.sections ?? []).map((s) => [s.classId, s.className])).entries(),
  ];
  const payload = () => ({
    title,
    body,
    audience,
    audienceIds: audience === 'classes' || audience === 'sections' ? ids : [],
  });
  useEffect(() => {
    setPeople(null);
    if ((audience === 'classes' || audience === 'sections') && ids.length === 0) return;
    const t = setTimeout(() => {
      api<{ people: number }>('POST', '/v1/notices/preview', {
        ...payload(),
        title: 'Preview',
        body: 'Preview',
      })
        .then((r) => setPeople(r.people))
        .catch(() => undefined);
    }, 300);
    return () => clearTimeout(t);
  }, [audience, ids]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      await api('POST', '/v1/notices', payload());
      onSent();
    } catch (err) {
      setError(errorText(err));
    }
  }
  if (!opts) return error ? <div className="error">{error}</div> : null;
  const choices: Audience[] = [
    ...(opts.canSendToSchool ? (['school', 'classes'] as Audience[]) : []),
    'sections',
    ...(opts.canSendToStaff ? (['all_staff', 'teachers'] as Audience[]) : []),
  ];
  const toggle = (id: string) =>
    setIds((xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : [...xs, id]));
  return (
    <form onSubmit={send}>
      <div className="field">
        <label htmlFor="n-aud">Who gets it</label>
        <select
          id="n-aud"
          value={audience}
          onChange={(e) => {
            setAudience(e.target.value as Audience);
            setIds([]);
          }}
        >
          {choices.map((a) => (
            <option key={a} value={a}>
              {AUDIENCE[a]}
            </option>
          ))}
        </select>
      </div>
      {audience === 'classes' && (
        <div className="field" role="group" aria-label="Classes">
          {classes.map(([id, name]) => (
            <label key={id} style={{ marginRight: 16 }}>
              <input type="checkbox" checked={ids.includes(id)} onChange={() => toggle(id)} />{' '}
              {name}
            </label>
          ))}
        </div>
      )}
      {audience === 'sections' && (
        <div className="field" role="group" aria-label="Sections">
          {opts.sections.length === 0 && (
            <div className="hint">You do not teach any section yet.</div>
          )}
          {opts.sections.map((s) => (
            <label key={s.id} style={{ marginRight: 16 }}>
              <input type="checkbox" checked={ids.includes(s.id)} onChange={() => toggle(s.id)} />{' '}
              {s.className} {s.name}
            </label>
          ))}
        </div>
      )}
      <div className="field">
        <label htmlFor="n-title">Title</label>
        <input
          id="n-title"
          required
          minLength={3}
          maxLength={120}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="n-body">Message</label>
        <textarea
          id="n-body"
          required
          minLength={3}
          rows={6}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
        <div className="hint">To share a video, paste a YouTube or Google Drive link.</div>
      </div>
      <p>
        {people === null
          ? ' '
          : people === 0
            ? 'Nobody would get this yet: parents get notices once they are added with a mobile number.'
            : `Goes to ${people} ${people === 1 ? 'person' : 'people'} by app notification and inbox. Free.`}
      </p>
      {error && <div className="error">{error}</div>}
      <button className="primary" type="submit" disabled={!people}>
        Send notice
      </button>
    </form>
  );
}

function SentList() {
  const [rows, setRows] = useState<Sent[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [report, setReport] = useState<
    | {
        name: string;
        mobile: string;
        studentName: string | null;
        status: string;
        readAt: string | null;
      }[]
    | null
  >(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ notices: Sent[] }>('GET', '/v1/notices')
      .then((r) => setRows(r.notices))
      .catch((err) => setError(errorText(err)));
  }, []);
  useEffect(() => {
    setReport(null);
    if (!open) return;
    api<{ people: NonNullable<typeof report> }>('GET', `/v1/notices/${open}/report`)
      .then((r) => setReport(r.people))
      .catch((err) => setError(errorText(err)));
  }, [open]);
  if (error) return <div className="error">{error}</div>;
  if (rows && rows.length === 0) return <div className="hint">No notices sent yet.</div>;
  return (
    <>
      {rows && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Notice</th>
                <th>To</th>
                <th>Sent</th>
                <th>People</th>
                <th>Read</th>
                <th>No app yet</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((n) => (
                <tr key={n.id}>
                  <td>
                    {n.title}
                    {n.postedByName && <div className="hint">by {n.postedByName}</div>}
                  </td>
                  <td>{AUDIENCE[n.audience]}</td>
                  <td>{when(n.publishedAt)}</td>
                  <td>{n.recipientCount}</td>
                  <td>{n.readCount}</td>
                  <td>{n.noAppCount || ''}</td>
                  <td>
                    <button className="link" onClick={() => setOpen(open === n.id ? null : n.id)}>
                      {open === n.id ? 'Hide' : 'Who'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {report && (
        <>
          <h2>Who got it</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Child</th>
                  <th>App notification</th>
                  <th>Read</th>
                </tr>
              </thead>
              <tbody>
                {report.map((p, i) => (
                  <tr key={i}>
                    <td>
                      {p.name}
                      <div className="hint">{p.mobile}</div>
                    </td>
                    <td>{p.studentName ?? ''}</td>
                    <td>
                      {p.status === 'queued'
                        ? 'Sending'
                        : p.status === 'no_app'
                          ? 'No app yet (sees it in the inbox once signed in)'
                          : p.status === 'failed'
                            ? 'Failed'
                            : 'Sent'}
                    </td>
                    <td>{p.readAt ? when(p.readAt) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

export function Inbox() {
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ items: InboxItem[] }>('GET', '/v1/inbox')
      .then((r) => setItems(r.items))
      .catch((err) => setError(errorText(err)));
  }, []);
  async function show(i: InboxItem) {
    setOpen(open === i.id ? null : i.id);
    if (!i.read) {
      await api('POST', `/v1/inbox/${i.id}/read`).catch(() => undefined);
      setItems((xs) => xs?.map((x) => (x.id === i.id ? { ...x, read: true } : x)) ?? null);
    }
  }
  if (error) return <div className="error">{error}</div>;
  if (items && items.length === 0) return <div className="hint">Nothing in your inbox.</div>;
  return (
    <ul className="inbox">
      {items?.map((i) => (
        <li key={i.id} className={i.read ? '' : 'unread'}>
          <button className="link" onClick={() => show(i)}>
            {i.title}
          </button>
          <span className="hint">
            {' '}
            · {when(i.createdAt)}
            {i.postedByName && ` · ${i.postedByName}`}
          </span>
          {open === i.id && <p style={{ whiteSpace: 'pre-wrap' }}>{i.body}</p>}
        </li>
      ))}
    </ul>
  );
}
