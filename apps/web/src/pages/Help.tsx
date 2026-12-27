import { HELP, SUPPORT } from '@attloc/shared';
import { useSession } from '../session';

/** In-app help and Attloc's support contact (FR-DAT-03). */
export function Help() {
  const { roles } = useSession();
  const who =
    roles.includes('admin') || roles.includes('accountant')
      ? 'office'
      : roles.includes('teacher')
        ? 'teacher'
        : 'parent';
  return (
    <div className="card">
      <h1>Help</h1>
      {HELP[who].map((h) => (
        <div key={h.q} style={{ marginBottom: 12 }}>
          <strong>{h.q}</strong>
          <p style={{ margin: '4px 0 0' }}>{h.a}</p>
        </div>
      ))}
      <h2>Contact Attloc</h2>
      <p>
        For problems with the app or website:{' '}
        <a href={SUPPORT.whatsappLink} target="_blank" rel="noreferrer">
          WhatsApp {SUPPORT.phoneDisplay}
        </a>{' '}
        or email <a href={`mailto:${SUPPORT.email}`}>{SUPPORT.email}</a>.
      </p>
    </div>
  );
}
