import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { formatRupees } from '@attloc/shared';
import { api, errorText, formatDate } from '../../../lib/api';
import {
  chargeFor,
  checkoutPage,
  confirmOnPhone,
  METHOD,
  type Method,
  type PayInfo,
  type Started,
} from '../../../lib/pay';
import { Button, Card, ErrorText, Field, H2, Loading, Muted, Screen } from '../../../lib/ui';
import { UpiPay } from '../../../lib/upiPay';

/** Pay fees online (FR-FEE-10/11, CHG-14 confirm before paying, CHG-19 charges). */
export default function PayScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [info, setInfo] = useState<PayInfo | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [method, setMethod] = useState<Method>('upi');
  const [askPin, setAskPin] = useState(false);
  const [pin, setPin] = useState('');
  const [order, setOrder] = useState<Started | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<PayInfo>('GET', `/v1/parent/children/${id}/pay`)
      .then((i) => {
        setInfo(i);
        setChosen(i.dues.map((d) => d.id));
      })
      .catch((err) => setError(errorText(err)));
  }, [id]);

  async function start() {
    setError('');
    setBusy(true);
    try {
      const s = await api<Started>('POST', `/v1/parent/children/${id}/pay`, {
        dueIds: chosen,
        method,
      });
      setOrder(s);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function confirmThenPay() {
    setError('');
    const r = await confirmOnPhone();
    if (r === 'ok') return start();
    if (r === 'pin') return setAskPin(true);
  }

  async function payWithPin() {
    setError('');
    try {
      await api('POST', '/v1/auth/confirm', { secret: pin });
      setPin('');
      setAskPin(false);
      await start();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function confirmPaid(gatewayPaymentId: string, signature: string) {
    try {
      const r = await api<{ receiptNo?: string | null; error: string | null }>(
        'POST',
        '/v1/parent/payments/confirm',
        { orderId: order!.orderId, gatewayPaymentId, signature },
      );
      setDone(
        r.receiptNo
          ? `Paid. Receipt ${r.receiptNo}.`
          : (r.error ?? 'Paid. The school will confirm the receipt.'),
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setOrder(null);
    }
  }

  async function testPay(outcome: 'pay' | 'fail') {
    const r = await api<{ paymentId?: string; signature?: string }>(
      'POST',
      `/v1/parent/test-gateway/${order!.orderId}`,
      { outcome },
    );
    if (outcome === 'fail' || !r.paymentId) return setOrder(null);
    await confirmPaid(r.paymentId, r.signature!);
  }

  // Razorpay's checkout fills the screen while it is open.
  if (order && order.checkout.gateway === 'razorpay') {
    return (
      <WebView
        originWhitelist={['*']}
        source={{
          html: checkoutPage({
            key: String(order.checkout.key),
            orderId: order.orderId,
            totalPaise: order.totalPaise,
            method,
          }),
          baseUrl: 'https://checkout.razorpay.com',
        }}
        // UPI apps open outside the app; the checkout waits for them.
        onShouldStartLoadWithRequest={(r) => {
          if (/^(https?|about|data|blob):/.test(r.url)) return true;
          void Linking.openURL(r.url).catch(() => undefined);
          return false;
        }}
        onMessage={(e) => {
          const m = JSON.parse(e.nativeEvent.data) as {
            type: 'paid' | 'closed' | 'failed';
            id?: string;
            signature?: string;
            reason?: string;
          };
          if (m.type === 'paid') void confirmPaid(m.id!, m.signature!);
          else {
            if (m.type === 'failed') setError(m.reason || 'The payment did not go through.');
            setOrder(null);
          }
        }}
      />
    );
  }

  if (done) {
    return (
      <Screen>
        <Card>
          <H2>{done}</H2>
          <Button title="Back to fees" onPress={() => router.back()} />
        </Card>
      </Screen>
    );
  }

  if (!info) {
    return <Screen>{error ? <ErrorText>{error}</ErrorText> : <Loading />}</Screen>;
  }
  // At launch parents pay the school's UPI ID directly; the gateway is switched off.
  if (info.upi?.available && info.dues.length > 0)
    return <UpiPay studentId={id} dues={info.dues} />;
  if (!info.available || info.dues.length === 0) {
    return (
      <Screen>
        <Card>
          <Muted>
            {info.dues.length === 0
              ? 'Nothing to pay right now.'
              : (info.upi?.reason ?? info.reason ?? 'Pay at the school office.')}
          </Muted>
        </Card>
      </Screen>
    );
  }

  const amount = info.dues
    .filter((d) => chosen.includes(d.id))
    .reduce((t, d) => t + d.outstandingPaise, 0);
  const extra = chargeFor(info, amount, method);

  if (order) {
    return (
      <Screen>
        <Card>
          <H2>Test payment</H2>
          <Muted>
            This is a test checkout: no money moves. The real one opens once the school&apos;s
            payment account is set up.
          </Muted>
          <Text style={{ fontSize: 22, fontWeight: '700' }}>{formatRupees(order.totalPaise)}</Text>
          <ErrorText>{error}</ErrorText>
          <Button title="Pay" onPress={() => void testPay('pay')} />
          <Button title="Cancel" kind="secondary" onPress={() => void testPay('fail')} />
        </Card>
      </Screen>
    );
  }

  return (
    <Screen>
      <Card>
        <H2>Fees to pay</H2>
        {info.dues.map((d) => (
          <Button
            key={d.id}
            kind="secondary"
            title={`${chosen.includes(d.id) ? '✓ ' : ''}${d.label} · due ${formatDate(d.dueOn)} · ${formatRupees(d.outstandingPaise)}`}
            onPress={() =>
              setChosen((xs) => (xs.includes(d.id) ? xs.filter((x) => x !== d.id) : [...xs, d.id]))
            }
          />
        ))}
      </Card>
      <Card>
        <H2>Pay by</H2>
        {(Object.keys(METHOD) as Method[]).map((m) => {
          const c = chargeFor(info, amount, m);
          return (
            <Button
              key={m}
              kind="secondary"
              title={`${method === m ? '✓ ' : ''}${METHOD[m]}${c > 0 ? ` (+${formatRupees(c)} charges)` : ''}`}
              onPress={() => setMethod(m)}
            />
          );
        })}
        {extra > 0 && (
          <Muted>
            The school passes on the payment charges for this way of paying: {formatRupees(extra)}.
            They are not part of the fees.
          </Muted>
        )}
      </Card>
      <View>
        <ErrorText>{error}</ErrorText>
        {askPin ? (
          <Card>
            <Muted>Your phone has no screen lock, so confirm with your Attloc PIN.</Muted>
            <Field
              label="Attloc PIN or password"
              value={pin}
              onChangeText={setPin}
              secureTextEntry
            />
            <Button
              title={`Confirm and pay ${formatRupees(amount + extra)}`}
              disabled={busy || !pin}
              onPress={() => void payWithPin()}
            />
          </Card>
        ) : (
          <Button
            title={`Pay ${formatRupees(amount + extra)}`}
            disabled={busy || amount === 0}
            onPress={() => void confirmThenPay()}
          />
        )}
      </View>
    </Screen>
  );
}
