import { formatRupees } from '@attloc/shared';

/** Placeholder shell. Sign-in and the school office screens arrive with WBS 1.4.1 and 1.4.2. */
export function App() {
  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 24 }}>
      <h1>Attloc</h1>
      <p>School office web app. Build in progress.</p>
      <p>
        Money check: <span data-testid="money">{formatRupees(1_200_000)}</span>
      </p>
    </main>
  );
}
