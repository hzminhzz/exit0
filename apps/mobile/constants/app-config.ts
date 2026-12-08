import { DappIdentity } from '@solana-mobile/seeker-connect-react-native'
import { createSolanaDevnet, createSolanaMainnet, SolanaCluster } from '@wallet-ui/react-native-kit'

const isDev = typeof __DEV__ !== 'undefined' && __DEV__
const isTest = typeof process !== 'undefined' && Boolean(process.env.VITEST || process.env.NODE_ENV === 'test')

const resolvedApiBaseUrl = (process.env.EXPO_PUBLIC_EXIT0_API_URL ?? (isDev ? 'http://127.0.0.1:8787' : '')).replace(
  /\/+$/,
  '',
)

if (!isDev && !isTest && !resolvedApiBaseUrl) {
  throw new Error('Missing EXPO_PUBLIC_EXIT0_API_URL in release build configuration')
}

const resolvedIdentityUri =
  process.env.EXPO_PUBLIC_EXIT0_IDENTITY_URI ??
  (resolvedApiBaseUrl.startsWith('https://') ? resolvedApiBaseUrl : 'https://exit0.app')

export class AppConfig {
  static identity: DappIdentity = {
    name: 'Exit0',
    uri: resolvedIdentityUri,
    icon: 'favicon.ico',
  }
  static apiBaseUrl: string = resolvedApiBaseUrl
  static networks: SolanaCluster[] = [
    createSolanaMainnet({
      url: process.env.EXPO_PUBLIC_SOLANA_RPC_URL ?? 'https://api.mainnet-beta.solana.com',
    }),
    createSolanaDevnet({ url: 'https://api.devnet.solana.com' }),
  ]
}
