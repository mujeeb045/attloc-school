import { Redirect } from 'expo-router';
import { Text } from 'react-native';
import { useSession } from '../lib/session';
import { Button, Card, H1, Loading, Muted, Screen } from '../lib/ui';

/** Start: sign in, choose a school, then the screens for the role. */
export default function Start() {
  const { loading, me, schoolId, roles, pickSchool, signOut } = useSession();
  if (loading) return <Loading />;
  if (!me) return <Redirect href="/sign-in" />;
  if (!schoolId) {
    return (
      <Screen>
        <H1>Choose a school</H1>
        {me.memberships.length === 0 && (
          <Card>
            <Text>Your number is not linked to a school yet. Please ask the school office.</Text>
          </Card>
        )}
        {me.memberships.map((m) => (
          <Button
            key={m.schoolId}
            kind="secondary"
            title={`${m.schoolName} · ${m.roles.join(', ')}`}
            onPress={() => void pickSchool(m.schoolId)}
          />
        ))}
        <Button kind="link" title="Sign out" onPress={() => void signOut()} />
      </Screen>
    );
  }
  if (roles.includes('parent') && roles.every((r) => r === 'parent')) {
    return <Redirect href="/children" />;
  }
  return (
    <Screen>
      <H1>Staff screens are coming</H1>
      <Muted>Teacher screens arrive in the next update. Use the Attloc website meanwhile.</Muted>
      <Button kind="link" title="Sign out" onPress={() => void signOut()} />
    </Screen>
  );
}
