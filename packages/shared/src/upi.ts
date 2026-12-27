/*
 * Direct UPI fee payment (decided 27 Dec 2026): parents pay the school's own UPI ID and the
 * office confirms by hand. These helpers are shared by the API, web and Android app.
 */

/** A UPI ID (VPA) such as school@okaxis or 9876543210@ybl. */
export const UPI_ID = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/;

/** The UPI reference number (UTR) a UPI app shows after paying: 12 digits. */
export const UPI_REF = /^\d{12}$/;

/** Spaces and dashes people copy along with the reference are dropped. */
export const cleanUpiRef = (s: string) => s.replace(/[\s-]/g, '');

/**
 * The standard UPI payment link (NPCI "upi://pay"). Opened on a phone it starts the parent's
 * UPI app with the amount and note filled in; as a QR code any UPI app can scan it.
 */
export function upiPayLink(p: {
  upiId: string;
  payeeName: string;
  amountPaise: number;
  note: string;
}): string {
  const q = new URLSearchParams({
    pa: p.upiId,
    pn: p.payeeName.slice(0, 50),
    am: (p.amountPaise / 100).toFixed(2),
    cu: 'INR',
    tn: p.note.replace(/[^\w .\-/]/g, '').slice(0, 50),
  });
  return `upi://pay?${q.toString().replace(/\+/g, '%20')}`;
}
