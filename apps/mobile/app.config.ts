import { existsSync } from 'node:fs';
import type { ConfigContext, ExpoConfig } from 'expo/config';

/*
 * app.json holds the settings; this adds the Firebase file for push notifications.
 * google-services.json is not kept in the repository: on EAS it is a file environment
 * variable named GOOGLE_SERVICES_JSON (the build gets its path). For a local build, put the
 * file next to this one; it is git-ignored. Without it the app still builds, with no push.
 */
export default ({ config }: ConfigContext): ExpoConfig => {
  const file =
    process.env.GOOGLE_SERVICES_JSON ||
    (existsSync(`${__dirname}/google-services.json`) ? './google-services.json' : undefined);
  return {
    ...(config as ExpoConfig),
    android: { ...config.android, ...(file ? { googleServicesFile: file } : {}) },
  };
};
