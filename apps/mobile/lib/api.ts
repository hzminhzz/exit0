import AsyncStorage from '@react-native-async-storage/async-storage'
import type { SeekerSignInPayload, SeekerSignInResult } from '@solana-mobile/seeker-connect-react-native'
import { AppState } from 'react-native'
import { AppConfig } from '@/constants/app-config'
import { EXIT0_WALLET_ADDRESS_KEY } from '@/widgets/widget-task-handler'

export const EXIT0_SESSION_KEY = 'exit0:session:v1'

export type SafeHarborTarget = 'Usdc' | 'Usdy' | 'Gldx' | 'Xaut0'
export type ShieldStatus = 'Green' | 'Amber' | 'Red' | 'Ejecting' | 'Ejected'
export type AlarmState = 'Silent' | 'Banner' | 'Siren'
export type PortfolioMode = 'live' | 'synthetic' | 'shadow'

export interface Exit0Session {
  readonly token: string
  readonly expiresAt: number
  readonly wallet: string
  readonly seekerVerified: boolean
  readonly sgtMints: ReadonlyArray<string>
  readonly sgtCheckDegraded?: boolean
  readonly watchCap: number
}

export interface WalletShieldSummary {
  readonly status: 'GREEN' | 'AMBER' | 'RED' | 'EJECTING' | 'EJECTED'
  readonly pnl24hUsd: string
  readonly totalValueUsd: number
  readonly riskiestSymbol: string
  readonly riskiestRawSymbol?: string | null
  readonly riskiestMint: string | null
  readonly riskiestStatus?: ShieldStatus
  readonly riskiestIsDrill?: boolean
  readonly riskiestIsSimulated?: boolean
  readonly riskiestSimMode?: 'synthetic' | 'shadow' | null
  readonly riskiestDetail: string
  readonly updatedLabel: string
  readonly updatedAt: number
  readonly attribution: string
  readonly disclaimer: string
}

export interface PositionShieldItem {
  readonly wallet: string
  readonly mint: string
  readonly symbol: string
  readonly name: string
  readonly imageUrl?: string | null
  readonly decimals: number
  readonly balanceRaw: string
  readonly balanceUi: number
  readonly valueUsd: number
  readonly priceChange24h: number
  readonly epoch: number
  readonly status: ShieldStatus
  readonly alarm?: AlarmState
  readonly alarmAckAt?: number
  readonly pushCount?: number
  readonly lastTrigger: string
  readonly alertCount: number
  readonly ejectTarget: string
  readonly quoteExpiresAt: number
  readonly sessionUncertain: boolean
  readonly reserveUsd: number
  readonly reasons: ReadonlyArray<string>
  readonly token2022Flags: ReadonlyArray<string>
  readonly isDrill: boolean
  readonly isSimulated?: boolean
  readonly simMode?: 'synthetic' | 'shadow'
}

export interface ActiveSirenInfo {
  readonly mint: string
  readonly symbol: string
  readonly reason: string
  readonly isDrill: boolean
  readonly isSimulated: boolean
  readonly simMode?: 'synthetic' | 'shadow'
  readonly pushCount: number
}

export interface WalletPositionsResponse {
  readonly wallet: string
  readonly portfolioMode?: PortfolioMode
  readonly shadowWallet?: string | null
  readonly seekerVerified: boolean
  readonly watchCap: number
  readonly summary: WalletShieldSummary
  readonly activeSiren?: ActiveSirenInfo | null
  readonly positions: ReadonlyArray<PositionShieldItem>
  readonly safeHarbors: ReadonlyArray<{
    readonly mint: string
    readonly symbol: string
    readonly name?: string
    readonly balance_ui: number
    readonly value_usd: number
    readonly image_url?: string | null
  }>
  readonly attribution: string
  readonly disclaimer: string
}

export interface HolderChartPoint {
  readonly ts: number
  readonly count: number
}

export interface TokenScanResponse {
  readonly mint: string
  readonly resolvedFromPool: string | null
  readonly name: string
  readonly symbol: string
  readonly imageUrl: string | null
  readonly verdict: 'Green' | 'Amber' | 'Red'
  readonly trigger: string
  readonly score: number
  readonly exempt: boolean
  readonly reasons: ReadonlyArray<string>
  readonly coingecko: {
    readonly coingeckoCoinId: string | null
    readonly gtScore: number | null
    readonly gtScoreCreation?: number | null
    readonly holdersCount: number | null
    readonly holderDrawdownPct?: number | null
    readonly frozenSybilHolders?: boolean
    readonly tradeDustPct?: number | null
    readonly clipBotDetected?: boolean
    readonly top10HolderPct: number | null
    readonly priceUsd: number
    readonly priceChangeM5Pct?: number
    readonly priceChangeM15Pct?: number
    readonly priceChange24hPct: number
    readonly h24VolumeUsd?: number
    readonly m5Buys?: number
    readonly m5Sells?: number
    readonly h1Buys?: number
    readonly h1Sells?: number
    readonly h24Buys?: number
    readonly h24Sells?: number
    readonly m5VolumeUsd?: number
    readonly holdersSeries?: ReadonlyArray<HolderChartPoint>
    readonly primaryPoolAddress: string | null
    readonly primaryPoolReserveUsd: number
    readonly totalReserveUsd: number
  }
  readonly token2022Audit: {
    readonly program: 'spl-token' | 'token-2022' | 'unknown'
    readonly decimals: number
    readonly mintAuthority: string | null
    readonly freezeAuthority: string | null
    readonly permanentDelegate: string | null
    readonly transferHookProgram: string | null
    readonly transferFeeBps: number
    readonly transferFeeAuthority: string | null
    readonly pausable: boolean
    readonly paused: boolean
    readonly defaultAccountStateFrozen: boolean
    readonly mintCloseAuthority: string | null
    readonly flags: ReadonlyArray<string>
  } | null
  readonly attribution: string
  readonly disclaimer: string
}

export interface EjectQuoteResponse {
  readonly mint: string
  readonly inputMint: string
  readonly outputMint: string
  readonly inputSymbol?: string
  readonly outputSymbol?: string
  readonly inputDecimals?: number
  readonly outputDecimals?: number
  readonly target: SafeHarborTarget
  readonly slippageBps: number
  readonly inAmount: string
  readonly outAmount: string
  readonly minOutAmount: string
  readonly priceImpactPct: number
  readonly routeCount: number
  readonly isDrillSim: boolean
  readonly attribution: string
}

export interface EjectPrepareResponse {
  readonly mint: string
  readonly target: SafeHarborTarget
  readonly epoch: number
  readonly status: ShieldStatus
  readonly quoteExpiresAt: number
  readonly swapTransactionBase64: string
  readonly lastValidBlockHeight: number
  readonly simulation: { readonly ok: boolean; readonly err: unknown; readonly unitsConsumed: number }
  readonly isDrillSim: boolean
  readonly simBadge?: string
  readonly preview: {
    readonly inAmount: string
    readonly outAmount: string
    readonly minOutAmount: string
    readonly priceImpactPct: number
    readonly slippageBps: number
  }
  readonly attribution: string
}

export interface EjectSubmitResponse {
  readonly status: ShieldStatus
  readonly signature?: string
  readonly confirmed?: boolean
  readonly pending?: boolean
  readonly reconciling?: boolean
  readonly simulatedDrill?: boolean
  readonly badge?: string
  readonly error?: unknown
  readonly message?: string
  readonly attribution: string
}

interface NonceResponse {
  readonly payload: {
    readonly chainId: 'solana:mainnet'
    readonly domain: string
    readonly uri: string
    readonly version: '1'
    readonly nonce: string
    readonly issuedAt: string
    readonly expirationTime: string
    readonly statement: string
  }
}

function apiUrl(path: string): string {
  if (!AppConfig.apiBaseUrl) {
    throw new Error('Exit0 API URL is not configured')
  }
  return `${AppConfig.apiBaseUrl}${path}`
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitForAppActive(timeoutMs = 4000): Promise<void> {
  // Zero artificial delay when already in foreground!
  if (AppState.currentState === 'active') return
  await new Promise<void>((resolve) => {
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      sub.remove()
      resolve()
    }
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') done()
    })
    const timer = setTimeout(done, timeoutMs)
  })
  // Brief settle window only when returning from background (Android 15 netpolicy flip)
  await delayMs(250)
}

function isTransientNetworkError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  const lower = msg.toLowerCase()
  return (
    lower.includes('network request failed') ||
    lower.includes('unknownhostexception') ||
    lower.includes('failed to fetch') ||
    lower.includes('fetch failed') ||
    lower.includes('unable to resolve host') ||
    lower.includes('eai_again') ||
    lower.includes('timeout')
  )
}

async function apiJson<T>(path: string, init?: RequestInit, token?: string): Promise<T> {
  const headers: Record<string, string> = {
    accept: 'application/json',
    ...(init?.body ? { 'content-type': 'application/json' } : {}),
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  }
  const res = await fetch(apiUrl(path), { ...init, headers })
  const data = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`)
  }
  return data
}

async function apiJsonWithForegroundRetry<T>(path: string, init?: RequestInit, token?: string): Promise<T> {
  const delays = [0, 400, 900, 1600]
  let lastErr: unknown
  for (let i = 0; i < delays.length; i += 1) {
    if (i === 0) {
      await waitForAppActive(4000)
    } else {
      await delayMs(delays[i]!)
      if (AppState.currentState !== 'active') {
        await waitForAppActive(2000)
      }
    }
    try {
      return await apiJson<T>(path, init, token)
    } catch (err) {
      lastErr = err
      if (!isTransientNetworkError(err) || i === delays.length - 1) {
        throw err
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Network request failed')
}

export async function loadSavedSession(): Promise<Exit0Session | null> {
  try {
    const raw = await AsyncStorage.getItem(EXIT0_SESSION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Exit0Session
    if (parsed.expiresAt <= Math.floor(Date.now() / 1000)) {
      await AsyncStorage.removeItem(EXIT0_SESSION_KEY)
      return null
    }
    return parsed
  } catch {
    return null
  }
}

export async function saveSession(session: Exit0Session): Promise<void> {
  await AsyncStorage.setItem(EXIT0_SESSION_KEY, JSON.stringify(session))
  await AsyncStorage.setItem(EXIT0_WALLET_ADDRESS_KEY, session.wallet)
}

export async function clearSession(): Promise<void> {
  await AsyncStorage.removeItem(EXIT0_SESSION_KEY)
}

function buildFallbackMessage(payload: NonceResponse['payload'], walletAddress: string): string {
  return [
    `${payload.domain} wants you to sign in with your Solana account:`,
    walletAddress,
    '',
    payload.statement,
    '',
    `URI: ${payload.uri}`,
    `Version: ${payload.version}`,
    `Chain ID: ${payload.chainId}`,
    `Nonce: ${payload.nonce}`,
    `Issued At: ${payload.issuedAt}`,
    `Expiration Time: ${payload.expirationTime}`,
  ].join('\n')
}

export async function authenticateWithWallet(params: {
  readonly walletAddress?: string
  readonly connect?: () => Promise<{ readonly address: { toString(): string } }>
  readonly signIn: (payload?: SeekerSignInPayload) => Promise<SeekerSignInResult>
  readonly signMessages: (message: Uint8Array) => Promise<Uint8Array>
}): Promise<Exit0Session> {
  const { payload } = await apiJson<NonceResponse>('/v1/auth/siws/nonce', { method: 'POST' })

  let verifyBody: Record<string, unknown>
  try {
    const siwsResult = await params.signIn({
      ...(params.walletAddress ? { address: params.walletAddress } : {}),
      chainId: payload.chainId,
      domain: payload.domain,
      expirationTime: payload.expirationTime,
      issuedAt: payload.issuedAt,
      nonce: payload.nonce,
      statement: payload.statement,
      uri: payload.uri,
      version: payload.version,
    })
    const signedAddress = siwsResult.address?.toString() || params.walletAddress
    if (!signedAddress) {
      throw new Error('Wallet did not return an account address')
    }
    verifyBody = {
      address: signedAddress,
      nonce: payload.nonce,
      mode: 'siws',
      signature: Array.from(siwsResult.signature),
      signedMessage: Array.from(siwsResult.signedMessage),
    }
  } catch (siwsErr) {
    const errMsg = siwsErr instanceof Error ? siwsErr.message : String(siwsErr)
    if (errMsg.toLowerCase().includes('cancel')) {
      throw siwsErr
    }
    let resolvedAddress = params.walletAddress
    if (!resolvedAddress && params.connect) {
      const connected = await params.connect()
      resolvedAddress = connected.address.toString()
    }
    if (!resolvedAddress) {
      throw siwsErr
    }
    const fallbackText = buildFallbackMessage(payload, resolvedAddress)
    const msgBytes = new TextEncoder().encode(fallbackText)
    const sigBytes = await params.signMessages(msgBytes)
    verifyBody = {
      address: resolvedAddress,
      nonce: payload.nonce,
      mode: 'message',
      signature: Array.from(sigBytes),
    }
  }

  const session = await apiJsonWithForegroundRetry<Exit0Session>('/v1/auth/siws/verify', {
    method: 'POST',
    body: JSON.stringify(verifyBody),
  })
  await saveSession(session)
  return session
}

export async function resolveSkrDomain(domain: string): Promise<{
  readonly domain: string
  readonly address: string
  readonly expiresAt: string | null
}> {
  return apiJson('/v1/skr/resolve-domain', {
    method: 'POST',
    body: JSON.stringify({ domain }),
  })
}

export async function resolveSkrAddress(address: string): Promise<{
  readonly address: string
  readonly domain: string
  readonly isPrimary: boolean
} | null> {
  try {
    const res = await fetch(apiUrl('/v1/skr/resolve-address'), {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ address }),
    })
    if (res.status === 404 || !res.ok) return null
    return (await res.json()) as {
      readonly address: string
      readonly domain: string
      readonly isPrimary: boolean
    }
  } catch {
    return null
  }
}

export async function registerWatch(token: string, pushToken?: string, resetToLive?: boolean) {
  return apiJsonWithForegroundRetry<{
    ok: boolean
    pnl?: { readonly totalRealizedPnlUsd: number; readonly totalUnrealizedPnlUsd: number }
    summary: WalletShieldSummary
    positionsData?: WalletPositionsResponse
  }>(
    '/v1/watch',
    { method: 'POST', body: JSON.stringify({ pushToken, ...(resetToLive ? { resetToLive: true } : {}) }) },
    token,
  )
}

export async function fetchWalletPositions(token: string, wallet: string) {
  return apiJson<WalletPositionsResponse>(
    `/v1/wallet/${encodeURIComponent(wallet)}/positions`,
    { method: 'GET' },
    token,
  )
}

export async function fetchTokenScan(address: string, isPoolHint?: boolean) {
  const qs = isPoolHint ? '?type=pool' : ''
  return apiJson<TokenScanResponse>(`/v1/scan/${encodeURIComponent(address)}${qs}`, {
    method: 'GET',
  })
}

export async function fetchEjectQuote(
  token: string,
  body: {
    mint: string
    target: SafeHarborTarget
    slippageBps: number
    isDrill?: boolean
    isSimulated?: boolean
    drillMode?: 'simulate' | 'mainnet'
  },
) {
  return apiJson<EjectQuoteResponse>('/v1/eject/quote', { method: 'POST', body: JSON.stringify(body) }, token)
}

export async function prepareEject(
  token: string,
  body: {
    mint: string
    target: SafeHarborTarget
    slippageBps: number
    isDrill?: boolean
    isSimulated?: boolean
    drillMode?: 'simulate' | 'mainnet'
  },
) {
  return apiJson<EjectPrepareResponse>('/v1/eject/prepare', { method: 'POST', body: JSON.stringify(body) }, token)
}

export async function submitEjectOutcome(
  token: string,
  body: {
    mint: string
    signature?: string
    outcome?: 'cancelled' | 'request-declined' | 'session-closed' | 'drill-simulated'
    isDrill?: boolean
    isSimulated?: boolean
  },
) {
  return apiJson<EjectSubmitResponse>('/v1/eject/submit', { method: 'POST', body: JSON.stringify(body) }, token)
}

export async function setPortfolioMode(
  token: string,
  body: {
    mode: PortfolioMode
    shadowWallet?: string
  },
) {
  return apiJson<{
    ok: boolean
    mode: PortfolioMode
    shadowWallet: string | null
    watchedCount: number
    summary: WalletShieldSummary
    positionsData?: WalletPositionsResponse
  }>('/v1/portfolio/mode', { method: 'POST', body: JSON.stringify(body) }, token)
}

export async function simulatePositionThreat(
  token: string,
  body: {
    mint: string
    severity?: 'Amber' | 'Red'
  },
) {
  return apiJson<{
    ok: boolean
    mint: string
    status: ShieldStatus
    alarm?: AlarmState
    summary: WalletShieldSummary
  }>('/v1/portfolio/simulate-threat', { method: 'POST', body: JSON.stringify(body) }, token)
}

export async function acknowledgeAlarm(
  token: string,
  body: {
    mint: string
    isDrill?: boolean
    isSimulated?: boolean
  },
) {
  return apiJson<{
    ok: boolean
    mint: string
    status: ShieldStatus
    alarm: AlarmState
    alarmAckAt: number
    summary: WalletShieldSummary
  }>('/v1/shield/ack', { method: 'POST', body: JSON.stringify(body) }, token)
}

export async function triggerFireDrill(token: string, mode: 'simulate' | 'mainnet' = 'simulate') {
  return apiJson<{
    ok: boolean
    mint: string
    status: ShieldStatus
    summary: WalletShieldSummary
  }>('/v1/drill/trigger', { method: 'POST', body: JSON.stringify({ mode }) }, token)
}

export async function resetFireDrill(token: string) {
  return apiJson<{ ok: boolean; summary: WalletShieldSummary }>('/v1/drill/reset', { method: 'POST' }, token)
}
