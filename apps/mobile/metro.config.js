const { getDefaultConfig } = require('expo/metro-config')
const path = require('path')

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname)

// Cache transforms per project; the machine-wide Metro cache can serve stale transforms from other projects.
config.cacheStores = ({ FileStore }) => [
  new FileStore({ root: path.join(__dirname, 'node_modules', '.cache', 'metro') }),
]

// Defer JS module evaluation until first access for faster Android cold start.
const prevGetTransformOptions = config.transformer?.getTransformOptions
config.transformer = {
  ...config.transformer,
  getTransformOptions: async (...args) => {
    const base = prevGetTransformOptions ? await prevGetTransformOptions(...args) : {}
    return {
      ...base,
      transform: {
        experimentalImportSupport: false,
        ...base?.transform,
        inlineRequires: true,
      },
    }
  },
}

module.exports = config
