import type { ConfigContext, ExpoConfig } from 'expo/config';

/*
 * app.json holds the settings; this adds the Firebase file for push notifications.
 * google-services.json is not kept in the repository: on EAS it is a file environment
 * variable named GOOGLE_SERVICES_JSON (the build gets its path). For a local build, put the
 * file next to this one (git ignores it) and run with GOOGLE_SERVICES_JSON=./google-services.json.
 * Without it the app still builds, with no push.
 */
export default ({ config }: ConfigContext): ExpoConfig => {
  const file = process.env.GOOGLE_SERVICES_JSON;
  return {
    ...(config as ExpoConfig),
    android: { ...config.android, ...(file ? { googleServicesFile: file } : {}) },
  };
};
