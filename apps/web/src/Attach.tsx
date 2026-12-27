import { useEffect, useState } from 'react';
import { apiOpenFile, BASE, currentSchool, errorText, uploadFile } from './api';

/* Attach a photo or PDF to what is being written, and open one that came with something. */

type Kind = 'attachment' | 'photo' | 'leave_document' | 'logo';

export function AttachPicker({
  kind,
  label,
  photosOnly = false,
  fileId,
  onChange,
}: {
  kind: Kind;
  label: string;
  photosOnly?: boolean;
  fileId: string | null;
  onChange: (fileId: string | null) => void;
}) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="field">
      {fileId ? (
        <p>
          Attached: {name || 'file'}{' '}
          <button
            type="button"
            className="link-like"
            onClick={() => {
              onChange(null);
              setName('');
            }}
          >
            Remove
          </button>
        </p>
      ) : (
        <label className="link-like">
          {busy ? 'Uploading…' : label}
          <input
            type="file"
            accept={photosOnly ? 'image/jpeg,image/png' : 'image/jpeg,image/png,application/pdf'}
            aria-label={label}
            style={{ display: 'none' }}
            disabled={busy}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              setError('');
              setBusy(true);
              try {
                onChange(await uploadFile(kind, file));
                setName(file.name);
              } catch (err) {
                setError(errorText(err));
              } finally {
                setBusy(false);
              }
            }}
          />
        </label>
      )}
      <span className="hint"> {photosOnly ? 'Photo' : 'Photo or PDF'}, up to 5 MB.</span>
      {error && <div className="error">{error}</div>}
    </div>
  );
}

export function OpenFile({ path, label }: { path: string; label: string }) {
  const [error, setError] = useState('');
  return (
    <>
      <button
        type="button"
        className="link-like"
        onClick={() => apiOpenFile(path).catch((err) => setError(errorText(err)))}
      >
        {label}
      </button>
      {error && <span className="error"> {error}</span>}
    </>
  );
}

/** The school's logo, or nothing when it has none. */
export function SchoolLogo({ version = '', height = 56 }: { version?: string; height?: number }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    let made: string | null = null;
    const headers: Record<string, string> = {};
    const school = currentSchool();
    if (school) headers['x-school-id'] = school;
    fetch(`${BASE}/v1/school/logo`, { headers, credentials: 'include' })
      .then(async (r) => {
        if (!r.ok || gone) return;
        made = URL.createObjectURL(await r.blob());
        setUrl(made);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [version]);
  return url ? <img src={url} alt="School logo" style={{ height, width: 'auto' }} /> : null;
}
