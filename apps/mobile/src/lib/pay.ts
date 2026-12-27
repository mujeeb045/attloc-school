import * as LocalAuthentication from 'expo-local-authentication';
import { Platform } from 'react-native';

/*
 * Online fee payment in the app (FR-FEE-10, CHG-14). Before paying, the parent confirms it is
 * them: fingerprint, face or the phone's own lock where the phone has one, otherwise their
 * Attloc PIN (checked by the server, same tries and lockout as sign-in).
 */

export type Method = 'upi' | 'card' | 'netbanking';

export const METHOD: Record<Method, string> = {
  upi: 'UPI',
  card: 'Debit or credit card',
  netbanking: 'Net banking',
};

export interface PayInfo {
  available: boolean;
  reason: string | null;
  /** Direct UPI to the school (the way parents pay at launch). */
  upi?: { available: boolean; reason: string | null; payeeName: string };
  feeBearer: 'school' | 'parents' | 'parents_cards_only';
  ratesBps: Record<Method, number>;
  dues: { id: string; label: string; dueOn: string; outstandingPaise: number }[];
}

export interface Started {
  orderId: string;
  amountPaise: number;
  convenienceFeePaise: number;
  totalPaise: number;
  checkout: Record<string, string | number>;
}

/** Charges the parent pays for this way of paying (same rule as the server). */
export function chargeFor(info: PayInfo, amountPaise: number, m: Method) {
  if (info.feeBearer === 'school') return 0;
  if (info.feeBearer === 'parents_cards_only' && m === 'upi') return 0;
  return Math.round((amountPaise * info.ratesBps[m]) / 10_000);
}

/**
 * 'ok' when the phone confirmed the person, 'pin' when the phone has no lock to ask (the
 * screen then asks for the Attloc PIN), 'cancelled' when they backed out.
 */
export async function confirmOnPhone(): Promise<'ok' | 'pin' | 'cancelled'> {
  if (Platform.OS === 'web') return 'pin';
  const level = await LocalAuthentication.getEnrolledLevelAsync();
  if (level === LocalAuthentication.SecurityLevel.NONE) return 'pin';
  const r = await LocalAuthentication.authenticateAsync({
    promptMessage: 'Confirm it is you to pay',
    cancelLabel: 'Cancel',
  });
  if (r.success) return 'ok';
  return r.error === 'not_enrolled' || r.error === 'passcode_not_set' ? 'pin' : 'cancelled';
}

/** Razorpay's standard checkout in a page of its own; results come back by postMessage. */
export function checkoutPage(p: {
  key: string;
  orderId: string;
  totalPaise: number;
  method: Method;
}): string {
  const options = JSON.stringify({
    key: p.key,
    order_id: p.orderId,
    amount: p.totalPaise,
    currency: 'INR',
    name: 'Attloc',
    prefill: { method: p.method },
    theme: { color: '#0B6E99' },
  }).replace(/</g, '\\u003c'); // never closes the script tag early
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<script src="https://checkout.razorpay.com/v1/checkout.js"></script></head><body>
<script>
  const send = (m) => window.ReactNativeWebView.postMessage(JSON.stringify(m));
  const o = ${options};
  o.handler = (r) => send({ type: 'paid', id: r.razorpay_payment_id, signature: r.razorpay_signature });
  o.modal = { ondismiss: () => send({ type: 'closed' }) };
  try {
    const rzp = new Razorpay(o);
    rzp.on('payment.failed', (r) => send({ type: 'failed', reason: (r.error && r.error.description) || '' }));
    rzp.open();
  } catch (e) { send({ type: 'closed' }); }
</script></body></html>`;
}
