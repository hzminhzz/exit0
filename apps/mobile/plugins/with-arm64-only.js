const { withAndroidManifest, withDangerousMod, withGradleProperties } = require('expo/config-plugins')
const fs = require('fs')
const path = require('path')

const GRADLE_OVERRIDES = {
  reactNativeArchitectures: 'arm64-v8a',
  'android.enableMinifyInReleaseBuilds': 'true',
  'android.enableShrinkResourcesInReleaseBuilds': 'true',
  'expo.gif.enabled': 'false',
  'expo.webp.enabled': 'false',
  'expo.webp.animated': 'false',
}

const REMOVED_PERMISSIONS = ['android.permission.READ_EXTERNAL_STORAGE', 'android.permission.WRITE_EXTERNAL_STORAGE']

const KEEP_XML = `<?xml version="1.0" encoding="utf-8"?>
<resources xmlns:tools="http://schemas.android.com/tools"
    tools:keep="@raw/exit0_siren" />
`

module.exports = function withArm64Only(config) {
  config = withGradleProperties(config, (cfg) => {
    const keys = new Set(Object.keys(GRADLE_OVERRIDES))
    cfg.modResults = cfg.modResults.filter((item) => !(item.type === 'property' && keys.has(item.key)))
    for (const [key, value] of Object.entries(GRADLE_OVERRIDES)) {
      cfg.modResults.push({ type: 'property', key, value })
    }
    return cfg
  })

  config = withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest
    manifest.$ = manifest.$ || {}
    if (!manifest.$['xmlns:tools']) {
      manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools'
    }

    const app = manifest.application?.[0]
    if (app) {
      app.$ = app.$ || {}
      app.$['android:allowBackup'] = 'false'
    }

    manifest['uses-permission'] = manifest['uses-permission'] || []
    for (const perm of REMOVED_PERMISSIONS) {
      manifest['uses-permission'] = manifest['uses-permission'].filter((entry) => entry?.$?.['android:name'] !== perm)
      manifest['uses-permission'].push({
        $: {
          'android:name': perm,
          'tools:node': 'remove',
        },
      })
    }

    return cfg
  })

  // Prevent Android R8 resource shrinking from stripping the dynamically referenced siren WAV
  config = withDangerousMod(config, [
    'android',
    async (cfg) => {
      const rawDir = path.join(cfg.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res', 'raw')
      fs.mkdirSync(rawDir, { recursive: true })
      fs.writeFileSync(path.join(rawDir, 'exit0_keep.xml'), KEEP_XML, 'utf8')
      return cfg
    },
  ])

  return config
}
