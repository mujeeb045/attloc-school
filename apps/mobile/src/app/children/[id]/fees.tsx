import { router, useLocalSearchParams } from 'expo-router';
import { Text, View } from 'react-native';
import { formatRupees } from '@attloc/shared';
import { formatDate } from '../../../lib/api';
import { useLoad } from '../../../lib/parent';
import { Button, Card, colors, ErrorText, H2, Loading, Muted, Screen } from '../../../lib/ui';

interface Fees {
  balancePaise: number;
  overduePaise: number;
  dues: {
    id: string;
    label: string;
    dueOn: string;
    yearLabel: string;
    amountPaise: number;
    lateFeePaise: number;
    outstandingPaise: number;
  }[];
  payments: {
    id: string;
    paidOn: string;
    amountPaise: number;
    status: string;
    receiptNo: string | null;
  }[];
}

/** Dues and payments with receipt numbers; Pay online opens the pay screen (FR-FEE-10). */
export default function FeesScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data: f, error } = useLoad<Fees>(`/v1/parent/children/${id}/fees`);
  return (
    <Screen>
      <ErrorText>{error}</ErrorText>
      {!f && !error && <Loading />}
      {f && (
        <>
          <Card>
            <Muted>Balance</Muted>
            <Text style={{ fontSize: 26, fontWeight: '700' }}>
              {formatRupees(Math.max(0, f.balancePaise))}
            </Text>
            {f.overduePaise > 0 && (
              <Text style={{ color: colors.error }}>{formatRupees(f.overduePaise)} overdue</Text>
            )}
            {f.dues.some((d) => d.outstandingPaise > 0) && (
              <Button title="Pay online" onPress={() => router.push(`/children/${id}/pay`)} />
            )}
            <Muted>You can also pay at the school office.</Muted>
          </Card>
          <Card>
            <H2>Dues</H2>
            {f.dues.length === 0 && <Muted>No fees billed yet.</Muted>}
            {f.dues.map((d) => (
              <View
                key={d.id}
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  paddingVertical: 6,
                }}
              >
                <View style={{ flex: 1 }}>
                  <Text>{d.label}</Text>
                  <Muted>
                    Due {formatDate(d.dueOn)} · {d.yearLabel}
                  </Muted>
                </View>
                <Text style={{ fontWeight: '600' }}>
                  {d.outstandingPaise > 0 ? formatRupees(d.outstandingPaise) : 'Paid'}
                </Text>
              </View>
            ))}
          </Card>
          <Card>
            <H2>Payments</H2>
            {f.payments.length === 0 && <Muted>No payments yet.</Muted>}
            {f.payments.map((p) => (
              <View key={p.id} style={{ paddingVertical: 6 }}>
                <Text>
                  {formatDate(p.paidOn)} · {formatRupees(p.amountPaise)}
                  {p.status === 'cancelled' ? ' · cancelled' : ''}
                </Text>
                {p.receiptNo && <Muted>Receipt {p.receiptNo}</Muted>}
              </View>
            ))}
          </Card>
        </>
      )}
    </Screen>
  );
}
