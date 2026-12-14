import { StatusBar } from 'expo-status-bar';
import { StyleSheet, Text, View } from 'react-native';
import { formatRupees } from '@attloc/shared';

/** Placeholder shell. Parent and teacher screens arrive with WBS 1.4.9. */
export default function App() {
  return (
    <View style={styles.container}>
      <Text style={styles.title}>Attloc</Text>
      <Text>Parent and teacher app. Build in progress.</Text>
      <Text>Money check: {formatRupees(1_200_000)}</Text>
      <StatusBar style="auto" />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  title: { fontSize: 24, fontWeight: '600' },
});
