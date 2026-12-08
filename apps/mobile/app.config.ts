import fs from 'node:fs'
import path from 'node:path'
import type { ConfigContext, ExpoConfig } from 'expo/config'
import appJson from './app.json'

export default ({ config }: ConfigContext): ExpoConfig => {
  const base = appJson.expo as ExpoConfig
  const localGoogleServices = path.resolve(__dirname, 'google-services.json')
  const googleServicesFile =
    process.env.GOOGLE_SERVICES_JSON || (fs.existsSync(localGoogleServices) ? './google-services.json' : undefined)

  return {
    ...config,
    ...base,
    android: {
      ...base.android,
      ...(googleServicesFile ? { googleServicesFile } : {}),
    },
  }
}
