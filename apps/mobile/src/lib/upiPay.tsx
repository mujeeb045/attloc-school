import * as Clipboard from 'expo-clipboard';
import { useEffect, useState } from 'react';
import { Image, Linking, Text, View } from 'react-native';
import { cleanUpiRef, formatRupees, UPI_REF } from '@attloc/shared';
import { api, errorText, formatDate } from './api';
import { PhotoPicker } from './files';
import { Button, Card, ErrorText, Field, H2, Muted, Screen } from './ui';

/*
 * Direct UPI fee payment (decided 27 Dec 2026): the parent pays the school's own UPI ID
 * from their UPI app, then gives the reference number or a screenshot. The school checks its
 * bank and confirms; the receipt follows.
 */

interface Due {
  id: string;
  label: string;
  dueOn: string;
  outstandingPaise: number;
}
interface UpiRequest {
  amountPaise: number;
  upiId: string;
  payeeName: string;
  link: string;
  qrPng: string;
}
interface Claim {
  id: string;
  createdAt: string;
  amountPaise: number;
  status: 'waiting' | 'confirmed' | 'rejected';
  rejectReason: string | null;
}

export function UpiPay({ studentId, dues }: { studentId: string; dues: Due[] }) {
  const [chosen, setChosen] = useState<string[]>(dues.map((d) => d.id));
  const [req, setReq] = useState<UpiRequest | null>(null);
  const [ref, setRef] = useState('');
  const [shot, setShot] = useState<string | null>(null);
  const [claims, setClaims] = useState<Claim[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = () =>
    api<{ claims: Claim[] }>('GET', `/v1/parent/children/${studentId}/upi-claims`)
      .then((r) => setClaims(r.claims))
      .catch(() => undefined);
  useEffect(() => {
    void load();
  }, [studentId]);

  async function run(fn: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  const waiting = claims.find((c) => c.status === 'waiting');
  const amount = dues
    .filter((d) => chosen.includes(d.id))
    .reduce((t, d) => t + d.outstandingPaise, 0);
  const refOk = ref === '' || UPI_REF.test(cleanUpiRef(ref));

  const status = claims.slice(0, 3).map((c) => (
    <Muted key={c.id}>
      {formatRupees(c.amountPaise)} by UPI on {formatDate(c.createdAt.slice(0, 10))}:{' '}
      {c.status === 'waiting'
        ? 'waiting for the school to check.'
        : c.status === 'confirmed'
          ? 'confirmed. The receipt is under Fees.'
          : `not confirmed: ${c.rejectReason}. Please contact the school.`}
    </Muted>
  ));

  if (waiting) {
    return (
      <Screen>
        <Card>
          <H2>Pay by UPI</H2>
          {status}
        </Card>
      </Screen>
    );
  }

  if (!req) {
    return (
      <Screen>
        <Card>
          <H2>Fees to pay</H2>
          {status}
          {dues.map((d) => (
            <Button
              key={d.id}
              kind="secondary"
              title={`${chosen.includes(d.id) ? '✓ ' : ''}${d.label} · due ${formatDate(d.dueOn)} · ${formatRupees(d.outstandingPaise)}`}
              onPress={() =>
                setChosen((xs) =>
                  xs.includes(d.id) ? xs.filter((x) => x !== d.id) : [...xs, d.id],
                )
              }
            />
          ))}
          <ErrorText>{error}</ErrorText>
          <Button
            title={`Pay ${formatRupees(amount)} by UPI`}
            disabled={busy || amount === 0}
            onPress={() =>
              void run(async () =>
                setReq(
                  await api<UpiRequest>('POST', `/v1/parent/children/${studentId}/upi`, {
                    dueIds: chosen,
                  }),
                ),
              )
            }
          />
        </Card>
      </Screen>
    );
  }

  return (
    <Screen>
      <Card>
        <H2>
          Pay {formatRupees(req.amountPaise)} to {req.payeeName}
        </H2>
        <Button
          title="Open my UPI app"
          onPress={() =>
            void Linking.openURL(req.link).catch(() =>
              setError(
                'No UPI app opened. Scan the QR code from another phone, or pay to the UPI ID.',
              ),
            )
          }
        />
        <Muted>Or scan this QR code from another phone, or pay to the UPI ID below.</Muted>
        <View style={{ alignItems: 'center' }}>
          <Image
            source={{ uri: req.qrPng }}
            style={{ width: 220, height: 220 }}
            accessibilityLabel={`UPI QR code to pay ${formatRupees(req.amountPaise)}`}
          />
        </View>
        <Text selectable style={{ textAlign: 'center' }}>
          UPI ID: {req.upiId}
        </Text>
        <Button
          kind="link"
          title={copied ? 'Copied' : 'Copy UPI ID'}
          onPress={() => void Clipboard.setStringAsync(req.upiId).then(() => setCopied(true))}
        />
      </Card>
      <Card>
        <H2>After paying</H2>
        <Field
          label="UPI reference number (12 digits, in your UPI app)"
          keyboardType="number-pad"
          value={ref}
          onChangeText={setRef}
          maxLength={16}
        />
        {!refOk && <ErrorText>The UPI reference number has 12 digits.</ErrorText>}
        <PhotoPicker kind="photo" label="Or add a screenshot" fileId={shot} onChange={setShot} />
        <ErrorText>{error}</ErrorText>
        <Button
          title="I have paid"
          disabled={busy || !refOk || (!ref && !shot)}
          onPress={() =>
            void run(async () => {
              await api('POST', `/v1/parent/children/${studentId}/upi-claims`, {
                dueIds: chosen,
                ...(ref ? { upiRef: ref } : {}),
                ...(shot ? { screenshotFileId: shot } : {}),
              });
              setReq(null);
              setRef('');
              setShot(null);
              await load();
            })
          }
        />
        <Button kind="secondary" title="Back" onPress={() => setReq(null)} />
        <Muted>The school checks its bank, then the receipt appears under Fees.</Muted>
      </Card>
    </Screen>
  );
}
