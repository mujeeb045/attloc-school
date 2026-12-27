import { HELP, SUPPORT } from '@attloc/shared';
import { Linking, Text, View } from 'react-native';
import { useSession } from '../lib/session';
import { Button, Card, H2, Screen } from '../lib/ui';

/** In-app help and Attloc's support contact (FR-DAT-03). */
export default function Help() {
  const { roles } = useSession();
  const who =
    roles.includes('admin') || roles.includes('accountant')
      ? 'office'
      : roles.includes('teacher')
        ? 'teacher'
        : 'parent';
  return (
    <Screen>
      {HELP[who].map((h) => (
        <Card key={h.q}>
          <Text style={{ fontWeight: '600' }}>{h.q}</Text>
          <Text>{h.a}</Text>
        </Card>
      ))}
      <Card>
        <H2>Contact Attloc</H2>
        <Text>For problems with the app:</Text>
        <View style={{ gap: 8, marginTop: 8 }}>
          <Button
            kind="secondary"
            title={`WhatsApp ${SUPPORT.phoneDisplay}`}
            onPress={() => void Linking.openURL(SUPPORT.whatsappLink)}
          />
          <Button
            kind="secondary"
            title={`Email ${SUPPORT.email}`}
            onPress={() => void Linking.openURL(`mailto:${SUPPORT.email}`)}
          />
        </View>
      </Card>
    </Screen>
  );
}
