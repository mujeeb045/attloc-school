import { useEffect, useState } from 'react';
import { api, errorText } from '../api';
import { useSession } from '../session';
import { formatDate } from './Fees';

interface Person {
  id: string;
  status: 'held' | 'inviting' | 'exhausted' | 'opted_out';
  sentCount: number;
  lastSentAt: string | null;
  nextOn: string | null;
  name: string;
  mobile: string;
  children: string | null;
}
interface Data {
  counts: { joined: number; inviting: number; held: number; exhausted: number; optedOut: number };
  maxInvites: number;
  people: Person[];
}

const STATUS: Record<Person['status'], string> = {
  held: 'Held (not sent)',
  inviting: 'Being invited',
  exhausted: 'All reminders sent',
  opted_out: 'Asked to stop',
};

/**
 * Settings > Parent app invitations (FR-NOT-11): parents not on the app get a WhatsApp
 * invitation and up to three reminders, paid by Attloc. Held ones can be sent from here.
 */
export function InvitesPage() {
  const [d, setD] = useState<Data | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const isAdmin = useSession().roles.includes('admin');
  const load = () =>
    api<Data>('GET', '/v1/parent-invites')
      .then(setD)
      .catch((err) => setError(errorText(err)));
  useEffect(() => {
    void load();
  }, []);
  if (!d) return <div className="card">{error || 'Loading…'}</div>;
  const canSend = (p: Person) => p.status === 'held' || p.status === 'exhausted';
  const sendable = d.people.filter(canSend);
  async function send(ids: string[]) {
    setError('');
    setMsg('');
    try {
      const r = await api<{ sent: number }>('POST', '/v1/parent-invites/send', { ids });
      setMsg(`${r.sent} ${r.sent === 1 ? 'invitation' : 'invitations'} sent.`);
      setChosen([]);
      await load();
    } catch (err) {
      setError(errorText(err));
    }
  }
  const total =
    d.counts.joined + d.counts.inviting + d.counts.held + d.counts.exhausted + d.counts.optedOut;
  return (
    <div className="card">
      <h1>Parent app invitations</h1>
      <p className="hint">
        Parents who have not signed in to the app get a WhatsApp invitation and up to{' '}
        {d.maxInvites - 1} reminders (after 3, 7 and 14 days). Attloc pays for these on every plan;
        they use none of your credits. Parents can stop them with the link in the message. Turn them
        off or hold them in Messages &gt; Automatic alerts.
      </p>
      <p>
        {d.counts.joined} of {total} parent numbers are on the app · {d.counts.inviting} being
        invited · {d.counts.held} held · {d.counts.exhausted + d.counts.optedOut} reminders done or
        stopped
      </p>
      {msg && (
        <div className="notice" role="status">
          {msg}
        </div>
      )}
      {error && <div className="error">{error}</div>}
      {isAdmin && sendable.length > 0 && (
        <p>
          <button
            className="primary"
            disabled={chosen.length === 0}
            onClick={() => void send(chosen)}
          >
            Send to {chosen.length} chosen
          </button>{' '}
          {d.counts.held > 0 && (
            <button
              className="secondary"
              onClick={() =>
                void send(d.people.filter((p) => p.status === 'held').map((p) => p.id))
              }
            >
              Send all {d.counts.held} held
            </button>
          )}
        </p>
      )}
      {d.people.length === 0 ? (
        <div className="hint">Every parent number is on the app.</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {isAdmin && <th />}
                <th>Parent</th>
                <th>Children</th>
                <th>Status</th>
                <th>Sent</th>
                <th>Next</th>
              </tr>
            </thead>
            <tbody>
              {d.people.map((p) => (
                <tr key={p.id}>
                  {isAdmin && (
                    <td>
                      {canSend(p) && (
                        <input
                          type="checkbox"
                          aria-label={`Choose ${p.name}`}
                          checked={chosen.includes(p.id)}
                          onChange={() =>
                            setChosen((xs) =>
                              xs.includes(p.id) ? xs.filter((x) => x !== p.id) : [...xs, p.id],
                            )
                          }
                        />
                      )}
                    </td>
                  )}
                  <td>
                    {p.name}
                    <div className="hint">{p.mobile}</div>
                  </td>
                  <td>{p.children ?? ''}</td>
                  <td>{STATUS[p.status]}</td>
                  <td>
                    {p.sentCount} of {d.maxInvites}
                  </td>
                  <td>{p.nextOn ? formatDate(p.nextOn) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** The stop link in an invitation: works without signing in. */
export function StopInvites() {
  const token = new URLSearchParams(window.location.search).get('t') ?? '';
  const [state, setState] = useState<'ask' | 'done' | 'error'>('ask');
  async function stop() {
    try {
      await api('POST', '/v1/public/invites/stop', { token });
      setState('done');
    } catch {
      setState('error');
    }
  }
  return (
    <div className="page narrow">
      <div className="card">
        <h1>Stop app invitations</h1>
        {state === 'ask' && (
          <>
            <p>Your school will not send you any more invitations to install the Attloc app.</p>
            <button className="primary" disabled={!token} onClick={() => void stop()}>
              Stop invitations
            </button>
          </>
        )}
        {state === 'done' && (
          <p role="status">
            Done. You will get no more invitations. You can still install the app and sign in with
            your mobile number at any time.
          </p>
        )}
        {state === 'error' && (
          <div className="error">This link is not valid. Please contact your school.</div>
        )}
      </div>
    </div>
  );
}
