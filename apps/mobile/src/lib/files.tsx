import * as ImagePicker from 'expo-image-picker';
import { useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { api, ApiError, authHeaders, BASE, errorText } from './api';
import { Button, ErrorText, Muted } from './ui';

/*
 * Photos parents attach (a concern photo, a leave note) and files that came with something
 * (a notice's attachment). Opening one asks the server for a 5-minute link and hands it to
 * the phone's own viewer, so PDFs work too.
 */

type Kind = 'photo' | 'leave_document';

async function uploadPhoto(kind: Kind, asset: ImagePicker.ImagePickerAsset): Promise<string> {
  const blob = await (await fetch(asset.uri)).blob();
  const type = asset.mimeType === 'image/png' ? 'image/png' : 'image/jpeg';
  let res: Response;
  try {
    res = await fetch(`${BASE}/v1/uploads?kind=${kind}`, {
      method: 'POST',
      headers: {
        ...authHeaders(),
        'content-type': type,
        'x-file-name': encodeURIComponent(asset.fileName ?? 'photo.jpg'),
      },
      body: blob,
    });
  } catch {
    throw new ApiError(0, 'offline', 'Could not reach Attloc. Check your internet and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(
      res.status,
      data.error ?? 'error',
      res.status === 413
        ? 'The photo is too big (5 MB at most).'
        : (data.message ?? 'Upload failed.'),
    );
  }
  return (data as { fileId: string }).fileId;
}

/** Choose a photo from the gallery or take one; uploads it and reports the file id. */
export function PhotoPicker({
  kind,
  label,
  fileId,
  onChange,
}: {
  kind: Kind;
  label: string;
  fileId: string | null;
  onChange: (fileId: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function pick(camera: boolean) {
    setError('');
    const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.6 };
    if (camera) {
      const p = await ImagePicker.requestCameraPermissionsAsync();
      if (!p.granted) return setError('Allow the camera in your phone settings to take a photo.');
    }
    const r = camera
      ? await ImagePicker.launchCameraAsync(options)
      : await ImagePicker.launchImageLibraryAsync(options);
    if (r.canceled || !r.assets[0]) return;
    setBusy(true);
    try {
      onChange(await uploadPhoto(kind, r.assets[0]));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={{ marginVertical: 6 }}>
      {fileId ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text>Photo attached</Text>
          <Button kind="link" title="Remove" onPress={() => onChange(null)} />
        </View>
      ) : (
        <>
          <Muted>{label}</Muted>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button
              kind="secondary"
              title={busy ? 'Uploading…' : 'Choose a photo'}
              disabled={busy}
              onPress={() => void pick(false)}
            />
            <Button
              kind="secondary"
              title="Take a photo"
              disabled={busy}
              onPress={() => void pick(true)}
            />
          </View>
        </>
      )}
      <ErrorText>{error}</ErrorText>
    </View>
  );
}

/** A link-style button that opens a file in the phone's viewer. */
export function OpenFile({ path, label }: { path: string; label: string }) {
  const [error, setError] = useState('');
  return (
    <View>
      <Button
        kind="link"
        title={label}
        onPress={async () => {
          setError('');
          try {
            const r = await api<{ url: string }>('GET', `${path}?link=1`);
            await Linking.openURL(`${BASE}${r.url}`);
          } catch (err) {
            setError(errorText(err));
          }
        }}
      />
      <ErrorText>{error}</ErrorText>
    </View>
  );
}
