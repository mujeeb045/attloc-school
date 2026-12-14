import { useEffect, useState, type FormEvent } from 'react';
import { api, errorText } from '../api';

interface DocType {
  id: string;
  name: string;
  isSensitive: boolean;
  isRequired: boolean;
  status: 'active' | 'off';
}

/** Settings: the admission papers checklist each student profile shows (CHG-17). Admin only. */
export function DocumentTypes() {
  const [types, setTypes] = useState<DocType[] | null>(null);
  const [form, setForm] = useState({ name: '', isSensitive: false, isRequired: false });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    setTypes(await api<DocType[]>('GET', '/v1/document-types'));
  }

  useEffect(() => {
    load().catch((err) => setError(errorText(err)));
  }, []);

  async function change(t: DocType, patch: Partial<DocType>) {
    setError('');
    setTypes((list) => list && list.map((x) => (x.id === t.id ? { ...x, ...patch } : x)));
    try {
      await api('PATCH', `/v1/document-types/${t.id}`, patch);
    } catch (err) {
      setError(errorText(err));
      await load().catch(() => undefined);
    }
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('POST', '/v1/document-types', form);
      setForm({ name: '', isSensitive: false, isRequired: false });
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (!types) return <div className="card">{error || 'Loading…'}</div>;

  return (
    <div className="card">
      <h1>Admission papers</h1>
      <div className="hint">
        The checklist on every student&apos;s profile. Scans of private papers (such as Aadhaar)
        open for Admins only, and every opening is logged. Switching a paper off hides it for new
        students; papers already received stay on the profile.
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Paper</th>
              <th>Must have</th>
              <th>Private (Admins only)</th>
              <th>In use</th>
            </tr>
          </thead>
          <tbody>
            {types.map((t) => (
              <tr key={t.id}>
                <td>{t.name}</td>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`${t.name} must have`}
                    checked={t.isRequired}
                    onChange={(e) => void change(t, { isRequired: e.target.checked })}
                  />
                </td>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`${t.name} private`}
                    checked={t.isSensitive}
                    onChange={(e) => void change(t, { isSensitive: e.target.checked })}
                  />
                </td>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`${t.name} in use`}
                    checked={t.status === 'active'}
                    onChange={(e) =>
                      void change(t, { status: e.target.checked ? 'active' : 'off' })
                    }
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Add a paper</h2>
      <form onSubmit={add}>
        <div className="field">
          <label htmlFor="doc-name">Name</label>
          <input
            id="doc-name"
            maxLength={80}
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={form.isRequired}
            onChange={(e) => setForm({ ...form, isRequired: e.target.checked })}
          />
          Must have for every admission
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={form.isSensitive}
            onChange={(e) => setForm({ ...form, isSensitive: e.target.checked })}
          />
          Private: scans open for Admins only
        </label>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div>
          <button className="primary" disabled={busy || !form.name.trim()}>
            Add paper
          </button>
        </div>
      </form>
    </div>
  );
}
