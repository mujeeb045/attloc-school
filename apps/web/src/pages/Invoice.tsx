import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { formatRupees } from '@attloc/shared';
import { api, errorText } from '../api';
import { formatDate } from './Fees';

export interface InvoiceData {
  id: string;
  kind: 'subscription' | 'credits' | 'credit_note';
  invoiceNo: string;
  description: string;
  listPricePaise: number;
  discountPaise: number;
  prorataCreditPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  seller: {
    name: string;
    address: string;
    state: string;
    gstin: string | null;
    sac: string;
    /** Missing on invoices issued before this switch existed: those carried GST. */
    gstRegistered?: boolean;
    /** From CHG-20 the price includes GST; older invoices added it on top. */
    gstIncluded?: boolean;
  };
  buyer: { name: string; address: string; gstin: string | null; state: string | null };
  placeOfSupply: string | null;
  issuedOn: string;
  dueOn: string;
  paidOn: string | null;
  status: 'issued' | 'paid' | 'cancelled';
}

export const invoiceStatus = (i: InvoiceData, today = new Date().toISOString().slice(0, 10)) =>
  i.kind === 'credit_note'
    ? `Credit note ${formatDate(i.issuedOn)}`
    : i.status === 'paid'
      ? `Paid ${formatDate(i.paidOn!)}`
      : i.status === 'cancelled'
        ? 'Cancelled'
        : i.dueOn < today
          ? `Overdue since ${formatDate(i.dueOn)}`
          : `Due ${formatDate(i.dueOn)}`;

const amount = (label: string, paise: number, strong = false) => (
  <tr>
    <td>{strong ? <strong>{label}</strong> : label}</td>
    <td style={{ textAlign: 'right' }}>
      {strong ? <strong>{formatRupees(paise)}</strong> : formatRupees(paise)}
    </td>
  </tr>
);

/** Printable tax invoice from Attloc to the school (FR-BIL-03). */
export function InvoiceView({ path, back }: { path: string; back: string }) {
  const { id } = useParams();
  const [inv, setInv] = useState<InvoiceData | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<InvoiceData>('GET', `${path}/${id}`)
      .then(setInv)
      .catch((err) => setError(errorText(err)));
  }, [id, path]);
  if (!inv) return <div className="card">{error || 'Loading…'}</div>;
  const rate = (p: number) => (p > 0 ? p : null);
  const withGst = inv.seller.gstRegistered ?? true;
  const included = withGst && (inv.seller.gstIncluded ?? false);
  return (
    <>
      <div className="card no-print">
        <div className="actions" style={{ justifyContent: 'flex-start', gap: 12 }}>
          <button className="primary" onClick={() => window.print()}>
            Print or save as PDF
          </button>
          <Link className="button" to={back}>
            Back
          </Link>
        </div>
      </div>
      <div className="card receipt">
        <div className="receipt-head">
          <div>
            <h1>{inv.seller.name}</h1>
            <div className="hint">
              {[inv.seller.address, inv.seller.state].filter(Boolean).join(', ')}
              {inv.seller.gstin ? ` · GSTIN ${inv.seller.gstin}` : ''}
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <strong>
              {inv.kind === 'credit_note' ? 'Credit note' : withGst ? 'Tax invoice' : 'Invoice'}
            </strong>
            <div>No. {inv.invoiceNo}</div>
            <div>{formatDate(inv.issuedOn)}</div>
          </div>
        </div>
        <table>
          <tbody>
            <tr>
              <th>Billed to</th>
              <td>
                {inv.buyer.name}
                {inv.buyer.address ? `, ${inv.buyer.address}` : ''}
                {inv.buyer.gstin ? ` · GSTIN ${inv.buyer.gstin}` : ''}
              </td>
            </tr>
            <tr>
              <th>Place of supply</th>
              <td>{inv.placeOfSupply ?? '—'}</td>
            </tr>
            <tr>
              <th>Status</th>
              <td>{invoiceStatus(inv)}</td>
            </tr>
          </tbody>
        </table>
        <table>
          <thead>
            <tr>
              <th>{withGst ? `Description (SAC ${inv.seller.sac})` : 'Description'}</th>
              <th style={{ textAlign: 'right' }}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {amount(inv.description, inv.listPricePaise)}
            {inv.discountPaise > 0 && amount('Less: offer', -inv.discountPaise)}
            {inv.prorataCreditPaise > 0 &&
              amount('Less: unused days of the earlier plan', -inv.prorataCreditPaise)}
            {included ? (
              <>
                {amount('Total (GST included)', inv.totalPaise, true)}
                {withGst && amount('Of which taxable value', inv.taxablePaise)}
                {rate(inv.cgstPaise) !== null && amount('Of which CGST 9%', inv.cgstPaise)}
                {rate(inv.sgstPaise) !== null && amount('Of which SGST 9%', inv.sgstPaise)}
                {rate(inv.igstPaise) !== null && amount('Of which IGST 18%', inv.igstPaise)}
              </>
            ) : (
              <>
                {withGst && amount('Taxable value', inv.taxablePaise)}
                {rate(inv.cgstPaise) !== null && amount('CGST 9%', inv.cgstPaise)}
                {rate(inv.sgstPaise) !== null && amount('SGST 9%', inv.sgstPaise)}
                {rate(inv.igstPaise) !== null && amount('IGST 18%', inv.igstPaise)}
                {amount('Total', inv.totalPaise, true)}
              </>
            )}
          </tbody>
        </table>
        {!withGst && (
          <div className="hint">
            {inv.seller.name} is not registered under GST, so no GST is charged on this invoice.
          </div>
        )}
      </div>
    </>
  );
}
