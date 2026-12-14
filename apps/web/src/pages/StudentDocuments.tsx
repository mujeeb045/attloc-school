import { useEffect, useState } from 'react';
import { api, apiOpenFile, apiUpload, errorText } from '../api';

/* Admission documents on the student profile (FR-STU-10, CHG-17). Office staff only. */

interface Doc {
  typeId: string;
  name: string;
  isSensitive: boolean;
  isRequired: boolean;
  received: boolean;
  receivedOn: string | null;
  hasFile: boolean;
  canOpen: boolean;
  fileName: string | null;
}

export function StudentDocuments({ studentId }: { studentId: string }) {
  const [docs, setDocs] = useState<Doc[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  const load = () =>
    api<Doc[]>('GET', `/v1/students/${studentId}/documents`)
      .then(setDocs)
      .catch((err) => setError(errorText(err)));
  useEffect(() => {
    void load();
  }, [studentId]);

  async function act(typeId: string, work: () => Promise<unknown>, reload = true) {
    setBusy(typeId);
    setError('');
    try {
      await work();
      if (reload) await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy('');
    }
  }

  const missing = docs.filter((d) => d.isRequired && !d.received).length;

  return (
    <>
      <h2>Admission documents</h2>
      {missing > 0 && (
        <div className="hint">
          {missing} required {missing === 1 ? 'paper is' : 'papers are'} still to come.
        </div>
      )}
      <div className="table-wrap">
        <table>
          <tbody>
            {docs.map((d) => (
              <tr key={d.typeId}>
                <td>
                  <label className="check">
                    <input
                      type="checkbox"
                      aria-label={`${d.name} received`}
                      checked={d.received}
                      disabled={busy === d.typeId}
                      onChange={(e) =>
                        void act(d.typeId, () =>
                          api('PUT', `/v1/students/${studentId}/documents/${d.typeId}`, {
                            received: e.target.checked,
                          }),
                        )
                      }
                    />
                    {d.name}
                    {d.isRequired ? ' *' : ''}
                  </label>
                </td>
                <td className="hint">
                  {d.received ? `Received ${d.receivedOn ?? ''}` : 'Not yet'}
                </td>
                <td>
                  {d.hasFile &&
                    (d.canOpen ? (
                      <button
                        className="link"
                        onClick={() =>
                          void act(
                            d.typeId,
                            () =>
                              apiOpenFile(`/v1/students/${studentId}/documents/${d.typeId}/file`),
                            false,
                          )
                        }
                      >
                        Open scan
                      </button>
                    ) : (
                      <span className="hint">Scan kept (Admins only)</span>
                    ))}
                </td>
                <td style={{ textAlign: 'right' }}>
                  <label className="link-like">
                    {d.hasFile ? 'Replace scan' : 'Upload scan'}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,application/pdf"
                      aria-label={`Upload ${d.name}`}
                      style={{ display: 'none' }}
                      disabled={busy === d.typeId}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) {
                          void act(d.typeId, () =>
                            apiUpload(`/v1/students/${studentId}/documents/${d.typeId}/file`, file),
                          );
                        }
                      }}
                    />
                  </label>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="hint">
        * required. Aadhaar and caste papers are kept encrypted and only Admins can open them; each
        opening is noted in the activity log. Photos or PDFs up to 5 MB.
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
    </>
  );
}
