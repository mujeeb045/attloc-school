import { CameraView, useCameraPermissions } from 'expo-camera';
import Constants from 'expo-constants';
import { useEffect, useRef, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { api, errorText } from '../lib/api';
import { makeKey, saveDeviceId, signScan, storedDeviceId } from '../lib/checkin';
import { useLoad } from '../lib/parent';
import { useSession } from '../lib/session';
import { Button, Card, colors, ErrorText, Field, Loading, Muted, Screen } from '../lib/ui';

interface Mine {
  staffMemberId: string | null;
  device: { id: string; status: 'pending_approval' | 'approved' | 'rejected' } | null;
  today: { status: string; inAt: string | null; outAt: string | null; lateMinutes: number } | null;
}

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  });

/** Staff check-in by QR (FR-ATT-09): register this phone once, then scan the office screen. */
export default function CheckIn() {
  const { schoolId } = useSession();
  const { data, error, reload } = useLoad<Mine>('/v1/checkin/me');
  const [thisPhone, setThisPhone] = useState<string | null | undefined>(undefined);
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [fail, setFail] = useState('');
  const [typed, setTyped] = useState('');
  const [permission, askPermission] = useCameraPermissions();
  const handled = useRef(false);

  useEffect(() => {
    if (schoolId) void storedDeviceId(schoolId).then(setThisPhone);
  }, [schoolId]);

  async function register() {
    if (!schoolId) return;
    setBusy(true);
    setFail('');
    try {
      const publicKey = await makeKey(schoolId);
      const out = await api<{ id: string }>('POST', '/v1/checkin/devices', {
        publicKey,
        deviceName: Constants.deviceName ?? undefined,
      });
      await saveDeviceId(schoolId, out.id);
      setThisPhone(out.id);
      await reload();
    } catch (err) {
      setFail(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function scanned(text: string) {
    if (handled.current || !schoolId || !data?.staffMemberId || !data.device) return;
    handled.current = true;
    setScanning(false);
    setBusy(true);
    setFail('');
    setMsg('');
    try {
      const signature = await signScan(schoolId, text, data.staffMemberId);
      if (!signature) throw new Error('Your fingerprint or screen lock was not confirmed.');
      const out = await api<{ kind: 'in' | 'out'; record: Mine['today'] }>(
        'POST',
        '/v1/checkin/scan',
        { text, deviceId: data.device.id, signature },
      );
      setMsg(
        out.kind === 'in'
          ? `Checked in at ${time(out.record!.inAt!)}${out.record!.status === 'late' ? ` (late by ${out.record!.lateMinutes} min)` : ''}.`
          : `Checked out at ${time(out.record!.outAt!)}.`,
      );
      await reload();
    } catch (err) {
      setFail(err instanceof Error && !('status' in err) ? err.message : errorText(err));
    } finally {
      setBusy(false);
    }
  }

  function startScan() {
    handled.current = false;
    setMsg('');
    setFail('');
    setScanning(true);
  }

  if (!data || thisPhone === undefined) {
    return (
      <Screen>
        <ErrorText>{error}</ErrorText>
        {!error && <Loading />}
      </Screen>
    );
  }
  if (!data.staffMemberId) {
    return (
      <Screen>
        <Card>
          <Text>Your staff record was not found. Ask an Admin.</Text>
        </Card>
      </Screen>
    );
  }

  const dev = data.device;
  const mine = dev && dev.id === thisPhone;
  const today = data.today;

  return (
    <Screen>
      <Card>
        {today?.inAt ? (
          <>
            <Text style={{ color: colors.ok, fontWeight: '600' }}>
              In at {time(today.inAt)}
              {today.status === 'late' ? ` · late by ${today.lateMinutes} min` : ''}
            </Text>
            <Muted>
              {today.outAt
                ? `Out at ${time(today.outAt)}`
                : 'Scan again when you leave to check out.'}
            </Muted>
          </>
        ) : today ? (
          <Text>Today: {today.status.replace('_', ' ')}</Text>
        ) : (
          <Text>Not checked in today.</Text>
        )}
      </Card>

      {msg ? <Text style={{ color: colors.ok, marginVertical: 8 }}>{msg}</Text> : null}
      <ErrorText>{fail}</ErrorText>

      {!dev || dev.status === 'rejected' || !mine ? (
        <Card>
          <Text style={{ marginBottom: 8 }}>
            {dev?.status === 'rejected'
              ? 'The Admin did not approve your last phone. Register this phone again, or speak to the office.'
              : dev && !mine
                ? 'Another phone is registered for your check-in. Register this one instead? The Admin must approve it again.'
                : 'Register this phone once. After an Admin approves it, you check in by scanning the code on the office screen.'}
          </Text>
          <Muted>Your fingerprint or screen lock is asked at every scan. Set one up first.</Muted>
          <View style={{ height: 8 }} />
          <Button
            title={busy ? 'Registering…' : 'Register this phone'}
            disabled={busy}
            onPress={register}
          />
        </Card>
      ) : dev.status === 'pending_approval' ? (
        <Card>
          <Text>Waiting for an Admin to approve this phone.</Text>
          <View style={{ height: 8 }} />
          <Button kind="secondary" title="Check again" onPress={() => void reload()} />
        </Card>
      ) : scanning ? (
        Platform.OS === 'web' ? (
          // The browser build is only for screen checks: paste the code text instead.
          <Card>
            <Field label="Code text" value={typed} onChangeText={setTyped} autoCapitalize="none" />
            <Button title="Use this code" onPress={() => void scanned(typed.trim())} />
          </Card>
        ) : !permission?.granted ? (
          <Card>
            <Text style={{ marginBottom: 8 }}>
              Attloc needs the camera to read the check-in code.
            </Text>
            <Button title="Allow camera" onPress={() => void askPermission()} />
          </Card>
        ) : (
          <View style={{ height: 360, borderRadius: 12, overflow: 'hidden', marginVertical: 8 }}>
            <CameraView
              style={{ flex: 1 }}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              onBarcodeScanned={(r) => void scanned(r.data)}
            />
          </View>
        )
      ) : (
        <Button
          title={
            busy
              ? 'Checking…'
              : today?.inAt && !today.outAt
                ? 'Scan to check out'
                : 'Scan to check in'
          }
          disabled={busy || !!today?.outAt}
          onPress={startScan}
        />
      )}
      {scanning && <Button kind="secondary" title="Cancel" onPress={() => setScanning(false)} />}
    </Screen>
  );
}
