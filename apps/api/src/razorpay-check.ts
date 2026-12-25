/* eslint-disable no-console -- a command-line check that reports to the terminal */
import { RazorpayGateway } from '@attloc/db';

/*
 * Tries the Razorpay keys in this machine's environment against Razorpay's API: makes a ₹1
 * order and reads it back. Run with test keys (rzp_test_...) only; no money moves until
 * someone pays the order. Usage: pnpm --filter @attloc/api razorpay:check
 */

const keyId = process.env.RAZORPAY_KEY_ID;
const keySecret = process.env.RAZORPAY_KEY_SECRET;
if (!keyId || !keySecret) {
  console.error('Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET first.');
  process.exit(1);
}
if (!keyId.startsWith('rzp_test_')) {
  console.error('This check only runs with test keys (rzp_test_...).');
  process.exit(1);
}

const g = new RazorpayGateway({ keyId, keySecret, webhookSecret: null });
const order = await g.createOrder({
  amountPaise: 100,
  receipt: `attloc-check-${Date.now()}`,
  notes: { purpose: 'key check' },
  accountId: null,
});
const res = await fetch(`https://api.razorpay.com/v1/orders/${order.orderId}`, {
  headers: { authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}` },
});
const back = (await res.json()) as { id?: string; status?: string; amount?: number };
console.log(
  `Order ${back.id ?? order.orderId}: status ${back.status}, amount ${back.amount} paise`,
);
process.exit(res.ok ? 0 : 1);
