import { useCallback, useEffect, useState } from 'react';
import { api, errorText } from '../api';

export interface ConsentInfo {
  notice: { version: string; title: string; body: string } | null;
  needed: boolean;
  children: { studentId: string; name: string; agreed: boolean }[];
  whatsapp: boolean;
  sms: boolean;
}

export function useConsent(schoolId: string | null) {
  const [info, setInfo] = useState<ConsentInfo | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(() => {
    if (!schoolId) return;
    api<ConsentInfo>('GET', '/v1/parent/consent').then(setInfo, (e) => setError(errorText(e)));
  }, [schoolId]);
  useEffect(reload, [reload]);
  return { info, error, reload };
}

function Notice({ notice }: { notice: NonNullable<ConsentInfo['notice']> }) {
  return (
    <div className="notice-text">
      <h2>{notice.title}</h2>
      {notice.body.split('\n\n').map((para, i) => (
        <p key={i}>{para}</p>
      ))}
    </div>
  );
}

/** First use (CR-01, CR-02): read the notice, agree for each child, choose WhatsApp and SMS. */
export function ConsentForm({ info, onDone }: { info: ConsentInfo; onDone: () => void }) {
  const [whatsapp, setWhatsapp] = useState(true);
  const [sms, setSms] = useState(true);
  const [agree, setAgree] = useState(false);
  const [error, setError] = useState('');
  if (!info.notice) return null;
  const notice = info.notice;
  async function submit() {
    setError('');
    try {
      await api('POST', '/v1/parent/consent', { noticeVersion: notice.version, whatsapp, sms });
      onDone();
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <div className="card">
      <h1>Before you start</h1>
      <div className="hint">
        For {info.children.map((c) => c.name).join(', ')}. Please read how the school uses your
        family&apos;s information.
      </div>
      <Notice notice={notice} />
      <label className="check">
        <input type="checkbox" checked={whatsapp} onChange={(e) => setWhatsapp(e.target.checked)} />
        Send me school messages on WhatsApp when the app can&apos;t reach me (optional)
      </label>
      <label className="check">
        <input type="checkbox" checked={sms} onChange={(e) => setSms(e.target.checked)} />
        Send me urgent messages by SMS (optional)
      </label>
      <label className="check">
        <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />I am
        the parent or guardian of these children and I agree
      </label>
      {error && <div className="error">{error}</div>}
      <button disabled={!agree} onClick={() => void submit()}>
        I agree
      </button>
    </div>
  );
}

/** Parent privacy settings (FR-DAT-04): the notice, optional channels, how to ask the school. */
export function PrivacySettings({ info, onChange }: { info: ConsentInfo; onChange: () => void }) {
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  async function save(next: { whatsapp: boolean; sms: boolean }) {
    setError('');
    setSaved('');
    try {
      await api('PUT', '/v1/parent/consent/choices', next);
      setSaved('Saved.');
      onChange();
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <div className="card">
      <h1>Privacy</h1>
      <h2>Messages</h2>
      <label className="check">
        <input
          type="checkbox"
          checked={info.whatsapp}
          onChange={(e) => void save({ whatsapp: e.target.checked, sms: info.sms })}
        />
        WhatsApp messages from the school
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={info.sms}
          onChange={(e) => void save({ whatsapp: info.whatsapp, sms: e.target.checked })}
        />
        Urgent messages by SMS
      </label>
      <div className="hint">App notifications always stay on while you use the app.</div>
      {saved && <div className="hint">{saved}</div>}
      {error && <div className="error">{error}</div>}
      <h2>Your information</h2>
      <div>
        To see a copy of your family&apos;s information, correct something, or have it deleted,
        please ask the school office. The school answers these requests.
      </div>
      {info.notice && (
        <details>
          <summary>Read the privacy notice you agreed to</summary>
          <Notice notice={info.notice} />
        </details>
      )}
    </div>
  );
}
