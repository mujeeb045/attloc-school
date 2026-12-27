import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, errorText, tabFromUrl } from '../api';
import { useSession } from '../session';
import { AttachPicker, OpenFile } from '../Attach';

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
  whatsappCount: number;
  urgent: boolean;
}
interface InboxItem {
  id: string;
  title: string;
  body: string;
  createdAt: string;
  postedByName: string | null;
  noticeId: string | null;
  hasAttachment: boolean;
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

type Tab = 'write' | 'sent' | 'inbox' | 'concerns' | 'settings';

export function MessagesPage() {
  const { roles } = useSession();
  const isAdmin = roles.includes('admin');
  const [tab, setTab] = useState<Tab>(() =>
    tabFromUrl(['write', 'sent', 'inbox', 'concerns', 'settings'], 'write'),
  );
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
            ...(isAdmin || roles.includes('teacher') ? [['concerns', 'Parent concerns']] : []),
            ...(isAdmin ? [['settings', 'Automatic alerts']] : []),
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
        {tab === 'concerns' && <Concerns />}
        {tab === 'settings' && <AlertSettings />}
      </div>
    </div>
  );
}

const CHANNEL = { push: 'App', whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email' } as const;
const SKIPPED: Record<string, string> = {
  opted_out: 'Not sent: parent turned this off',
  no_credits: 'Not sent: no credits left',
  not_pro: 'Not sent: Pro plan needed',
  no_mobile: 'Not sent: no mobile number',
  no_email: 'Not sent: no email address',
};
function statusText(status: string, error: string | null) {
  if (status === 'queued') return 'Sending';
  if (status === 'no_app') return 'No app yet (sees it in the inbox once signed in)';
  if (status === 'failed') return 'Failed';
  if (status === 'skipped') return SKIPPED[error ?? ''] ?? 'Not sent';
  return 'Sent';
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
  const [paid, setPaid] = useState<{ pro: boolean; parents: number; credits: number } | null>(null);
  const [urgent, setUrgent] = useState(false);
  const [whatsapp, setWhatsapp] = useState(false);
  const [attachment, setAttachment] = useState<string | null>(null);
  const [error, setError] = useState('');
  const { roles } = useSession();
  const isAdmin = roles.includes('admin');
  const toStaff = audience === 'all_staff' || audience === 'teachers';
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
    urgent: urgent && !toStaff,
    whatsapp: whatsapp && !toStaff,
  });
  useEffect(() => {
    setPeople(null);
    if ((audience === 'classes' || audience === 'sections') && ids.length === 0) return;
    const t = setTimeout(() => {
      api<{ people: number; pro: boolean; parents: number; credits: number }>(
        'POST',
        '/v1/notices/preview',
        { ...payload(), title: 'Preview', body: 'Preview', urgent: false, whatsapp: false },
      )
        .then((r) => {
          setPeople(r.people);
          setPaid(r);
        })
        .catch(() => undefined);
    }, 300);
    return () => clearTimeout(t);
  }, [audience, ids]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      await api('POST', '/v1/notices', {
        ...payload(),
        ...(attachment ? { attachmentFileId: attachment } : {}),
      });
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
      <AttachPicker
        kind="attachment"
        label="Attach a photo or PDF"
        fileId={attachment}
        onChange={setAttachment}
      />
      {!toStaff && paid?.pro && (
        <div className="field" role="group" aria-label="Paid options">
          {isAdmin && (
            <label style={{ display: 'block' }}>
              <input type="checkbox" checked={urgent} onChange={() => setUrgent(!urgent)} /> Urgent:
              parents who have not read it in 10 minutes get it on WhatsApp (or SMS)
            </label>
          )}
          <label style={{ display: 'block' }}>
            <input type="checkbox" checked={whatsapp} onChange={() => setWhatsapp(!whatsapp)} />{' '}
            Also send on WhatsApp now ({paid.parents} {paid.parents === 1 ? 'credit' : 'credits'};
            the school has {paid.credits})
          </label>
          <div className="hint">Parents who turned WhatsApp off are skipped and cost nothing.</div>
        </div>
      )}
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
        channel: 'push' | 'whatsapp' | 'sms' | 'email';
        status: string;
        error: string | null;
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
                    {n.urgent && <span className="badge">Urgent</span>} {n.title}
                    {n.postedByName && <div className="hint">by {n.postedByName}</div>}
                    {n.whatsappCount > 0 && (
                      <div className="hint">{n.whatsappCount} on WhatsApp</div>
                    )}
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
                  <th>How</th>
                  <th>Status</th>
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
                    <td>{CHANNEL[p.channel]}</td>
                    <td>{statusText(p.status, p.error)}</td>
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
          {open === i.id && i.hasAttachment && i.noticeId && (
            <OpenFile path={`/v1/notices/${i.noticeId}/attachment`} label="Open attachment" />
          )}
        </li>
      ))}
    </ul>
  );
}

interface Settings {
  isPro?: boolean;
  absenceAlertOn: boolean;
  feeRemindersOn: boolean;
  absenceEscalateWhatsapp: boolean;
  whatsappReceiptsOn: boolean;
  appInvitesOn: boolean;
  inviteOnAddStudent: boolean;
  feeReminders: {
    daysBefore: number;
    onDueDate: boolean;
    firstDaysAfter: number;
    repeatEveryDays: number;
    repeatMax: number;
  };
}

function AlertSettings() {
  const [s, setS] = useState<Settings | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    api<Settings>('GET', '/v1/message-settings')
      .then(setS)
      .catch((err) => setError(errorText(err)));
  }, []);
  if (!s) return error ? <div className="error">{error}</div> : null;
  const rule = (k: keyof Settings['feeReminders'], v: number | boolean) =>
    setS({ ...s, feeReminders: { ...s.feeReminders, [k]: v } });
  const num = (
    k: 'daysBefore' | 'firstDaysAfter' | 'repeatEveryDays' | 'repeatMax',
    label: string,
  ) => (
    <div className="field" style={{ maxWidth: 260 }}>
      <label htmlFor={`fr-${k}`}>{label}</label>
      <input
        id={`fr-${k}`}
        type="number"
        min={0}
        max={60}
        value={s.feeReminders[k]}
        onChange={(e) => rule(k, Number(e.target.value))}
      />
    </div>
  );
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSaved(false);
    try {
      setS(await api<Settings>('PUT', '/v1/message-settings', s));
      setSaved(true);
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <form onSubmit={save}>
      <p className="hint">
        These go by app notification and inbox. Automatic alerts and reminders are part of Pro.
      </p>
      {!s.isPro && (
        <div className="notice">
          Your school is on the Free plan, so these are not being sent.{' '}
          <Link to="/settings/plan">See plans</Link>
        </div>
      )}
      <h2>Absence alerts</h2>
      <label>
        <input
          type="checkbox"
          checked={s.absenceAlertOn}
          onChange={(e) => setS({ ...s, absenceAlertOn: e.target.checked })}
        />{' '}
        Tell parents when their child is marked absent today
      </label>
      {s.absenceAlertOn && (
        <label style={{ display: 'block', marginTop: 8 }}>
          <input
            type="checkbox"
            checked={s.absenceEscalateWhatsapp}
            onChange={(e) => setS({ ...s, absenceEscalateWhatsapp: e.target.checked })}
          />{' '}
          If a parent has no app or has not seen the alert in 10 minutes, send it on WhatsApp (one
          credit each)
        </label>
      )}
      <h2>Payment confirmations</h2>
      <label>
        <input
          type="checkbox"
          checked={s.whatsappReceiptsOn}
          onChange={(e) => setS({ ...s, whatsappReceiptsOn: e.target.checked })}
        />{' '}
        Send the receipt on WhatsApp to parents who have no app or have not seen it in 10 minutes
        (one credit each)
      </label>
      <h2>App invitations</h2>
      <label style={{ display: 'block' }}>
        <input
          type="checkbox"
          checked={s.appInvitesOn}
          onChange={(e) => setS({ ...s, appInvitesOn: e.target.checked })}
        />{' '}
        Invite parents who are not on the app yet (WhatsApp, up to 3 reminders, paid by Attloc on
        every plan)
      </label>
      {s.appInvitesOn && (
        <label style={{ display: 'block', marginTop: 8 }}>
          <input
            type="checkbox"
            checked={s.inviteOnAddStudent}
            onChange={(e) => setS({ ...s, inviteOnAddStudent: e.target.checked })}
          />{' '}
          Send as soon as a parent is added (untick to hold them and send from{' '}
          <Link to="/settings/invites">App invitations</Link>)
        </label>
      )}
      <h2>Fee reminders</h2>
      <label>
        <input
          type="checkbox"
          checked={s.feeRemindersOn}
          onChange={(e) => setS({ ...s, feeRemindersOn: e.target.checked })}
        />{' '}
        Remind parents about fees due (at 9 am, one message a day per parent)
      </label>
      {s.feeRemindersOn && (
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 8 }}>
          {num('daysBefore', 'Days before the due date (0 = none)')}
          <div className="field">
            <label>
              <input
                type="checkbox"
                checked={s.feeReminders.onDueDate}
                onChange={(e) => rule('onDueDate', e.target.checked)}
              />{' '}
              On the due date
            </label>
          </div>
          {num('firstDaysAfter', 'First reminder, days after (0 = none)')}
          {num('repeatEveryDays', 'Then every … days')}
          {num('repeatMax', 'At most … more times')}
        </div>
      )}
      <p className="hint">
        No reminders on Sundays, Saturdays off or student holidays; they go on the next school day.
        Paid dues are never reminded.
      </p>
      {error && <div className="error">{error}</div>}
      {saved && <div>Saved.</div>}
      <button className="primary" type="submit">
        Save
      </button>
    </form>
  );
}

export interface ConcernRow {
  id: string;
  studentName: string;
  className: string | null;
  sectionName: string | null;
  category: string;
  title: string;
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  raisedByName: string | null;
  createdAt: string;
  replyDueAt: string;
  firstReplyAt: string | null;
  escalatedAt: string | null;
}
interface ConcernFull extends ConcernRow {
  description: string;
  hasPhoto: boolean;
  youAre: 'admin' | 'teacher' | 'parent';
  messages: {
    id: string;
    authorRole: 'parent' | 'teacher' | 'admin' | 'system';
    authorName: string | null;
    body: string;
    isInternalNote: boolean;
    createdAt: string;
  }[];
}
export const CONCERN_STATUS: Record<ConcernRow['status'], string> = {
  open: 'Open',
  in_progress: 'In progress',
  resolved: 'Resolved',
  closed: 'Closed',
};
export const CATEGORY: Record<string, string> = {
  academics: 'Studies',
  behaviour: 'Behaviour',
  bullying: 'Bullying',
  health: 'Health',
  transport: 'Transport',
  fees: 'Fees',
  facilities: 'Facilities',
  other: 'Other',
};

function Concerns() {
  const [show, setShow] = useState<'active' | 'all'>('active');
  const [rows, setRows] = useState<ConcernRow[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ concerns: ConcernRow[] }>('GET', `/v1/concerns?status=${show}`)
      .then((r) => setRows(r.concerns))
      .catch((err) => setError(errorText(err)));
  }, [show, key]);
  if (open) {
    return (
      <ConcernThread
        id={open}
        onBack={() => {
          setOpen(null);
          setKey((k) => k + 1);
        }}
      />
    );
  }
  return (
    <>
      <div className="segmented" role="group" aria-label="Show" style={{ marginBottom: 12 }}>
        <button
          className={show === 'active' ? 'on choice' : 'choice'}
          onClick={() => setShow('active')}
        >
          Not closed
        </button>
        <button className={show === 'all' ? 'on choice' : 'choice'} onClick={() => setShow('all')}>
          All
        </button>
      </div>
      <p className="hint">
        Parents raise concerns in the app. They go to the class teacher; if nobody replies within 48
        hours (Sundays not counted) the Admins get them too.
      </p>
      {error && <div className="error">{error}</div>}
      {rows && rows.length === 0 && <div className="hint">No concerns.</div>}
      {rows && rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Concern</th>
                <th>Child</th>
                <th>Raised</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <td>
                    <button className="link" onClick={() => setOpen(c.id)}>
                      {c.title}
                    </button>
                    <div className="hint">{CATEGORY[c.category]}</div>
                  </td>
                  <td>
                    {c.studentName}
                    <div className="hint">
                      {c.className} {c.sectionName}
                    </div>
                  </td>
                  <td>
                    {when(c.createdAt)}
                    <div className="hint">by {c.raisedByName}</div>
                  </td>
                  <td>
                    {CONCERN_STATUS[c.status]}
                    {!c.firstReplyAt && c.status === 'open' && (
                      <div className={c.escalatedAt ? 'error' : 'hint'}>
                        {c.escalatedAt
                          ? 'No reply yet: sent to Admins'
                          : `Reply by ${when(c.replyDueAt)}`}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function ConcernThread({
  id,
  onBack,
  asParent = false,
}: {
  id: string;
  onBack: () => void;
  asParent?: boolean;
}) {
  const [c, setC] = useState<ConcernFull | null>(null);
  const [body, setBody] = useState('');
  const [internal, setInternal] = useState(false);
  const [key, setKey] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    api<ConcernFull>('GET', `/v1/concerns/${id}`)
      .then(setC)
      .catch((err) => setError(errorText(err)));
  }, [id, key]);
  async function run(fn: () => Promise<unknown>) {
    setError('');
    try {
      await fn();
      setKey((k) => k + 1);
    } catch (err) {
      setError(errorText(err));
    }
  }
  if (!c) return error ? <div className="error">{error}</div> : null;
  return (
    <>
      <button className="link" onClick={onBack}>
        ← All concerns
      </button>
      <h2>{c.title}</h2>
      <div className="hint">
        {CATEGORY[c.category]} · {c.studentName} ({c.className} {c.sectionName}) · raised by{' '}
        {c.raisedByName} on {when(c.createdAt)} · {CONCERN_STATUS[c.status]}
      </div>
      <p style={{ whiteSpace: 'pre-wrap' }}>{c.description}</p>
      {c.hasPhoto && <OpenFile path={`/v1/concerns/${id}/photo`} label="Open the photo" />}
      <ul className="inbox">
        {c.messages.map((m) => (
          <li key={m.id} className={m.isInternalNote ? 'note' : ''}>
            <strong>
              {m.authorRole === 'system' ? 'Attloc' : m.authorName}
              {m.isInternalNote && ' (staff note, parent does not see it)'}
            </strong>
            <span className="hint"> · {when(m.createdAt)}</span>
            <p style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0' }}>{m.body}</p>
          </li>
        ))}
      </ul>
      {error && <div className="error">{error}</div>}
      {asParent && c.status === 'resolved' && (
        <div className="notice">
          The school marked this resolved. Reply if it is not, or{' '}
          <button
            className="link"
            onClick={() => run(() => api('POST', `/v1/concerns/${id}/status`, { status: 'open' }))}
          >
            reopen it
          </button>
          .
        </div>
      )}
      {c.status !== 'closed' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await api('POST', `/v1/concerns/${id}/messages`, { body, internal });
              setBody('');
              setInternal(false);
            });
          }}
        >
          <div className="field">
            <label htmlFor="c-reply">Reply</label>
            <textarea
              id="c-reply"
              rows={3}
              required
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </div>
          {!asParent && (
            <label>
              <input
                type="checkbox"
                checked={internal}
                onChange={(e) => setInternal(e.target.checked)}
              />{' '}
              Staff note only (the parent will not see it)
            </label>
          )}
          <div style={{ marginTop: 8 }}>
            <button className="primary" type="submit">
              {internal ? 'Add note' : 'Send reply'}
            </button>{' '}
            {!asParent && c.status !== 'resolved' && (
              <button
                type="button"
                onClick={() =>
                  run(() => api('POST', `/v1/concerns/${id}/status`, { status: 'resolved' }))
                }
              >
                Mark resolved
              </button>
            )}{' '}
            <button
              type="button"
              className="link"
              onClick={() =>
                run(() => api('POST', `/v1/concerns/${id}/status`, { status: 'closed' }))
              }
            >
              Close
            </button>
          </div>
        </form>
      )}
    </>
  );
}
