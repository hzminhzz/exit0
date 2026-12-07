import { DappIdentity } from '@solana-mobile/seeker-connect-react-native'
import { createSolanaDevnet, createSolanaMainnet, SolanaCluster } from '@wallet-ui/react-native-kit'

const isDev = typeof __DEV__ !== 'undefined' && __DEV__

const resolvedApiBaseUrl = (process.env.EXPO_PUBLIC_EXIT0_API_URL ?? (isDev ? 'http://127.0.0.1:8787' : '')).replace(
  /\/+$/,
  '',
)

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
