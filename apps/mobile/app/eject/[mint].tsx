import { SeekerConnectError } from '@solana-mobile/seeker-connect-react-native'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import * as Haptics from 'expo-haptics'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { toUint8Array } from 'js-base64'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  AccessibilityInfo,
  ActivityIndicator,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { CoinGeckoAttribution } from '@/components/coingecko-attribution'
import { useSeekerWallet } from '@/components/seeker-wallet-provider'
import { useExit0Session } from '@/components/session-provider'
import { QuoteSkeleton } from '@/components/skeleton-card'
import { QuoteFreshnessBar, SlideToEject } from '@/components/slide-to-eject'
import { TokenAvatar } from '@/components/token-avatar'
import { MONO_FONT, TABULAR_NUMS, Theme } from '@/constants/theme'
import { fetchEjectQuote, prepareEject, submitEjectOutcome, type SafeHarborTarget } from '@/lib/api'
import { ellipsify } from '@/utils/ellipsify'
import { formatError } from '@/utils/format-error'

const SAFE_HARBORS: readonly { readonly id: SafeHarborTarget; readonly label: string }[] = [
  { id: 'Usdc', label: 'USDC' },
  { id: 'Usdy', label: 'USDY' },
  { id: 'Gldx', label: 'GLDx' },
  { id: 'Xaut0', label: 'XAUT0' },
]

const SLIPPAGE_PRESETS: readonly { readonly bps: number; readonly label: string }[] = [
  { bps: 100, label: '1%' },
  { bps: 500, label: '5%' },
  { bps: 1500, label: '15%' },
]

const DEFAULT_OUTPUT_DECIMALS: Record<SafeHarborTarget, number> = {
  Usdc: 6,
  Usdy: 6,
  Gldx: 8,
  Xaut0: 6,
}

function formatTokenAmount(raw: string, decimals: number): string {
  const num = Number(raw)
  if (!Number.isFinite(num)) return raw
  const ui = num / Math.pow(10, decimals)
  if (ui >= 1000) {
    return ui.toLocaleString('en-US', { maximumFractionDigits: 2 })
  }
  if (ui >= 1) {
    return ui.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
  }
  return ui.toLocaleString('en-US', { maximumFractionDigits: 6 })
}

function formatQuoteError(err: unknown, targetLabel: string): string {
  const raw = formatError(err)
  const lower = raw.toLowerCase()
  if (lower.includes('no_routes_found') || lower.includes('no routes found')) {
    return `No Jupiter swap route available for this token into ${targetLabel}. Try another Safe Harbor target.`
  }
  if (lower.includes('zero simulated balance') || lower.includes('zero on-chain balance')) {
    return raw
  }
  if (raw.includes('{') && raw.includes('}')) {
    const cleaned = raw
      .replace(/\{[\s\S]*\}/, '')
      .trim()
      .replace(/:$/, '')
    return cleaned || `Unable to fetch Jupiter quote for ${targetLabel}.`
  }
  return raw
}

export default function EjectScreen() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const scrollViewRef = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const { signAndSendRawTransaction } = useSeekerWallet()
  const { session } = useExit0Session()
  const params = useLocalSearchParams<{
    mint: string
    drill?: string
    sim?: string
    mode?: string
    status?: string
    symbol?: string
    reason?: string
  }>()

  const mint = params.mint || ''
  const isDrill = params.drill === '1'
  const isSimulated = params.sim === '1'
  const isAnySim = isDrill || isSimulated
  const simLabel = isDrill
    ? 'DRILL • SIMULATED'
    : params.mode === 'shadow'
      ? 'SHADOW • SIMULATED'
      : 'SYNTHETIC • SIMULATED'
  const initialStatus = params.status || 'Red'
  const [target, setTarget] = useState<SafeHarborTarget>('Usdc')
  const [slippageBps, setSlippageBps] = useState<number>(initialStatus === 'Amber' ? 500 : 1500)
  const [phase, setPhase] = useState<'ready' | 'preparing' | 'signing' | 'reconciling' | 'ejected' | 'error'>('ready')
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [txSignature, setTxSignature] = useState<string | null>(null)
  const [sliderResetKey, setSliderResetKey] = useState(0)
  const [screenReaderEnabled, setScreenReaderEnabled] = useState(false)

  useEffect(() => {
    void AccessibilityInfo.isScreenReaderEnabled().then(setScreenReaderEnabled)
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', setScreenReaderEnabled)
    return () => sub.remove()
  }, [])

  const quoteQuery = useQuery({
    queryKey: ['eject-quote', session?.wallet, mint, target, slippageBps, isDrill, isSimulated],
    enabled: Boolean(session?.token && mint && phase === 'ready'),
    refetchInterval: 25000,
    placeholderData: keepPreviousData,
    queryFn: () =>
      fetchEjectQuote(session!.token, {
        mint,
        target,
        slippageBps,
        isDrill,
        isSimulated,
        drillMode: isDrill ? 'simulate' : 'mainnet',
      }),
  })

  const quote = quoteQuery.data
  const targetLabel = SAFE_HARBORS.find((h) => h.id === target)?.label ?? target.toUpperCase()
  const displaySymbol = params.symbol || quote?.inputSymbol || (isDrill ? 'BONK' : ellipsify(mint, 6))
  const canEject = phase === 'ready' && Boolean(quote) && !quoteQuery.isLoading && !quoteQuery.error
  const highImpact = (quote?.priceImpactPct ?? 0) > 3

  useEffect(() => {
    if (phase === 'ejected') {
      const timer = setTimeout(() => {
        scrollViewRef.current?.scrollToEnd({ animated: true })
      }, 100)
      return () => clearTimeout(timer)
    }
  }, [phase])

  const executeEject = useCallback(async () => {
    if (!session || phase !== 'ready') return
    setPhase('preparing')
    setStatusMessage(
      isAnySim ? 'Locking live Jupiter v1 route (simulated)...' : 'Building Jupiter v1 swap & pre-flight simulation...',
    )

    try {
      const prepared = await prepareEject(session.token, {
        mint,
        target,
        slippageBps,
        isDrill,
        isSimulated,
        drillMode: isDrill ? 'simulate' : 'mainnet',
      })

      if (prepared.isDrillSim) {
        const badge = prepared.simBadge || `[${simLabel}]`
        setStatusMessage(`Route verified. Settling ${badge}...`)
        const settled = await submitEjectOutcome(session.token, {
          mint,
          outcome: 'drill-simulated',
          isDrill,
          isSimulated,
        })
        if (settled.status === 'Ejected') {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
          setPhase('ejected')
          setStatusMessage(
            `${settled.badge || badge} Emergency eject verified with zero SOL spent${isSimulated ? ' — Safe Harbor balance updated.' : '.'}`,
          )
          await queryClient.invalidateQueries({ queryKey: ['wallet-positions', session.wallet] })
          return
        }
      }

      setPhase('signing')
      setStatusMessage('Approve swap in your wallet...')
      const txBytes = toUint8Array(prepared.swapTransactionBase64)

      try {
        const signature = await signAndSendRawTransaction(txBytes)
        setTxSignature(signature)
        setStatusMessage('Confirming swap finality on Solana Mainnet...')
        const submitted = await submitEjectOutcome(session.token, {
          mint,
          signature,
          isDrill,
        })
        await queryClient.invalidateQueries({ queryKey: ['wallet-positions', session.wallet] })
        if (submitted.status === 'Ejected') {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
          setPhase('ejected')
          setStatusMessage('Position settled as EJECTED in Safe Harbor.')
        } else if (submitted.pending) {
          setPhase('reconciling')
          setStatusMessage('Transaction submitted — awaiting on-chain confirmation.')
        } else {
          setPhase('error')
          setStatusMessage(String(submitted.error || 'Swap failed on-chain — reverted to RED.'))
        }
      } catch (walletErr) {
        if (walletErr instanceof SeekerConnectError) {
          if (walletErr.code === 'cancelled' || walletErr.code === 'request-declined') {
            await submitEjectOutcome(session.token, {
              mint,
              outcome: walletErr.code,
              isDrill,
            })
            setSliderResetKey((k) => k + 1)
            setPhase('ready')
            setStatusMessage(null)
            return
          }
          if (walletErr.code === 'session-closed') {
            await submitEjectOutcome(session.token, {
              mint,
              outcome: 'session-closed',
              isDrill,
            })
            setPhase('reconciling')
            setStatusMessage(
              'Wallet session closed mid-broadcast. Reconciling on-chain before allowing retry (never auto-retrying).',
            )
            return
          }
        }

        const msg = formatError(walletErr)
        if (msg.toLowerCase().includes('cancel')) {
          await submitEjectOutcome(session.token, { mint, outcome: 'cancelled', isDrill })
          setSliderResetKey((k) => k + 1)
          setPhase('ready')
          setStatusMessage(null)
          return
        }

        await submitEjectOutcome(session.token, { mint, outcome: 'request-declined', isDrill })
        setSliderResetKey((k) => k + 1)
        setPhase('error')
        setStatusMessage(msg)
      }
    } catch (err) {
      setSliderResetKey((k) => k + 1)
      setPhase('error')
      setStatusMessage(formatError(err))
    }
  }, [
    isAnySim,
    isDrill,
    isSimulated,
    mint,
    phase,
    queryClient,
    session,
    signAndSendRawTransaction,
    simLabel,
    slippageBps,
    target,
  ])

  const sliderLabel =
    phase !== 'ready'
      ? (statusMessage ?? 'EXECUTING...')
      : quoteQuery.error
        ? `NO ROUTE FOR ${targetLabel}`
        : quoteQuery.isLoading || !quote
          ? 'FETCHING LIVE QUOTE...'
          : `SLIDE TO EJECT → ${targetLabel}`

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <ScrollView ref={scrollViewRef} contentContainerStyle={styles.scroll}>
        <View style={styles.alertCard}>
          <View style={styles.alertTopRow}>
            <TokenAvatar mint={mint} symbol={displaySymbol} size={42} ringColor={Theme.status.redBorder} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={styles.alertBadge}>
                {isAnySim ? `${simLabel} • ${initialStatus.toUpperCase()}` : `${initialStatus.toUpperCase()} THREAT`}
              </Text>
              <Text style={styles.alertTitle}>{displaySymbol} — 100% Eject</Text>
            </View>
          </View>
          <Text style={styles.monoSmall} numberOfLines={1} ellipsizeMode="middle">
            {mint}
          </Text>
          {params.reason ? (
            <View style={styles.reasonBanner}>
              <Text style={styles.reasonBannerText}>{params.reason}</Text>
            </View>
          ) : null}
        </View>

        <View style={styles.card}>
          <Text style={styles.label}>Escape to Safe Harbor</Text>
          <View style={styles.pillRow}>
            {SAFE_HARBORS.map((h) => (
              <Pressable
                key={h.id}
                style={[styles.choicePill, target === h.id && styles.choicePillActive]}
                onPress={() => {
                  void Haptics.selectionAsync()
                  setTarget(h.id)
                }}
                disabled={phase !== 'ready'}
              >
                <Text style={[styles.choiceText, target === h.id && styles.choiceTextActive]}>{h.label}</Text>
              </Pressable>
            ))}
          </View>

          <Text style={[styles.label, { marginTop: 8 }]}>Emergency Slippage</Text>
          <View style={styles.pillRow}>
            {SLIPPAGE_PRESETS.map((s) => (
              <Pressable
                key={s.bps}
                style={[styles.choicePill, slippageBps === s.bps && styles.choicePillWarn]}
                onPress={() => {
                  void Haptics.selectionAsync()
                  setSlippageBps(s.bps)
                }}
                disabled={phase !== 'ready'}
              >
                <Text style={[styles.choiceText, slippageBps === s.bps && styles.choiceTextWarn]}>{s.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>

        <View style={styles.card}>
          <View style={styles.rowBetween}>
            <Text style={styles.label}>Live Jupiter v1 Quote</Text>
            <QuoteFreshnessBar dataUpdatedAt={quoteQuery.dataUpdatedAt} isFetching={quoteQuery.isFetching} />
          </View>
          {quoteQuery.isLoading && !quote ? (
            <QuoteSkeleton />
          ) : quoteQuery.error ? (
            <Text style={styles.errorText}>{formatQuoteError(quoteQuery.error, targetLabel)}</Text>
          ) : quote ? (
            <View style={{ gap: 10 }}>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>Selling (100%)</Text>
                <Text style={styles.kvVal}>
                  {formatTokenAmount(quote.inAmount, quote.inputDecimals ?? 6)} {quote.inputSymbol || displaySymbol}
                </Text>
              </View>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>Est. Received ({targetLabel})</Text>
                <Text style={[styles.kvVal, { color: Theme.accent.lime }]}>
                  {formatTokenAmount(quote.outAmount, quote.outputDecimals ?? DEFAULT_OUTPUT_DECIMALS[target])}{' '}
                  {quote.outputSymbol || targetLabel}
                </Text>
              </View>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>Min Received ({targetLabel})</Text>
                <Text style={styles.kvVal}>
                  {formatTokenAmount(quote.minOutAmount, quote.outputDecimals ?? DEFAULT_OUTPUT_DECIMALS[target])}{' '}
                  {quote.outputSymbol || targetLabel}
                </Text>
              </View>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>Price Impact</Text>
                <Text style={[styles.kvVal, highImpact && { color: Theme.status.red }]}>
                  {quote.priceImpactPct.toFixed(2)}%
                </Text>
              </View>
              {highImpact ? (
                <Text style={styles.impactWarn}>
                  High price impact (&gt;3%): pool liquidity is thin or actively draining.
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>

        {phase === 'ejected' ? (
          <View style={styles.successCard}>
            <Text style={styles.successTitle}>EJECTED TO {targetLabel}</Text>
            <Text style={styles.successBody}>{statusMessage}</Text>
            {txSignature ? (
              <Pressable
                style={styles.secondaryBtn}
                onPress={() => void Linking.openURL(`https://solscan.io/tx/${txSignature}`)}
              >
                <Text style={styles.secondaryBtnText}>View on Solscan</Text>
              </Pressable>
            ) : null}
            <Pressable style={styles.limeBtn} onPress={() => router.replace('/')}>
              <Text style={styles.limeBtnText}>Return to Wallet Shield</Text>
            </Pressable>
          </View>
        ) : phase === 'reconciling' ? (
          <View style={styles.reconcileCard}>
            <ActivityIndicator color={Theme.status.amber} />
            <Text style={styles.reconcileTitle}>Reconciling On-Chain</Text>
            <Text style={styles.reconcileBody}>{statusMessage}</Text>
          </View>
        ) : phase === 'error' && statusMessage ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{statusMessage}</Text>
            <Pressable
              style={styles.retryBtn}
              onPress={() => {
                setPhase('ready')
                setStatusMessage(null)
                setSliderResetKey((k) => k + 1)
              }}
            >
              <Text style={styles.retryBtnText}>Reset &amp; Retry</Text>
            </Pressable>
          </View>
        ) : null}

        <CoinGeckoAttribution />
      </ScrollView>

      {phase !== 'ejected' && phase !== 'reconciling' ? (
        <View style={styles.stickyDock}>
          <SlideToEject
            enabled={canEject}
            label={sliderLabel}
            resetKey={sliderResetKey}
            onCommit={() => void executeEject()}
          />
          {screenReaderEnabled ? (
            <Pressable
              testID="slide-to-eject-confirm"
              accessibilityLabel="Confirm Emergency Eject"
              style={[styles.accessibleBtn, !canEject && styles.disabledControl]}
              onPress={() => void executeEject()}
              disabled={!canEject}
            >
              <Text style={styles.accessibleBtnText}>
                {phase !== 'ready'
                  ? 'PROCESSING...'
                  : quoteQuery.error
                    ? `ROUTE UNAVAILABLE (${targetLabel})`
                    : `CONFIRM EMERGENCY EJECT (${targetLabel})`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Theme.bg.canvas },
  scroll: { padding: 16, gap: 14, paddingBottom: 32 },
  alertCard: {
    backgroundColor: Theme.status.redDeep,
    borderColor: Theme.status.redBorder,
    borderWidth: 1,
    borderRadius: Theme.radius.xl,
    padding: 16,
    gap: 10,
  },
  alertTopRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  alertBadge: { color: Theme.status.redBright, fontSize: 10, fontWeight: '900', letterSpacing: 0.7 },
  alertTitle: { color: Theme.text.primary, fontSize: 18, fontWeight: '800' },
  monoSmall: { fontFamily: MONO_FONT, color: '#FCA5A5', fontSize: 11 },
  reasonBanner: {
    backgroundColor: 'rgba(127, 29, 29, 0.55)',
    borderColor: Theme.status.redBorder,
    borderWidth: 1,
    borderRadius: Theme.radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  reasonBannerText: { color: '#FEE2E2', fontSize: 12, lineHeight: 17, fontWeight: '600' },
  card: {
    backgroundColor: Theme.bg.surface,
    borderColor: Theme.border.hairline,
    borderWidth: 1,
    borderRadius: Theme.radius.xl,
    padding: 16,
    gap: 10,
  },
  label: { color: Theme.text.secondary, fontSize: 12, fontWeight: '700', letterSpacing: 0.3 },
  pillRow: { flexDirection: 'row', gap: 8 },
  choicePill: {
    flex: 1,
    height: 44,
    backgroundColor: Theme.bg.elevated,
    borderColor: Theme.border.hairline,
    borderWidth: 1,
    borderRadius: Theme.radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  choicePillActive: { backgroundColor: Theme.accent.limeSoft, borderColor: Theme.accent.limeBorder },
  choicePillWarn: { backgroundColor: Theme.status.amberSoft, borderColor: Theme.status.amberBorder },
  choiceText: { color: Theme.text.secondary, fontWeight: '800', fontSize: 13 },
  choiceTextActive: { color: Theme.accent.lime },
  choiceTextWarn: { color: Theme.status.amber },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  kvKey: { color: Theme.text.secondary, fontSize: 13 },
  kvVal: { color: Theme.text.primary, fontSize: 14, fontWeight: '800', ...TABULAR_NUMS },
  impactWarn: { color: Theme.status.amber, fontSize: 12, marginTop: 2 },
  stickyDock: {
    backgroundColor: '#0A0E16',
    borderTopColor: Theme.border.hairline,
    borderTopWidth: 1,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 14,
    gap: 10,
  },
  accessibleBtn: {
    height: 46,
    backgroundColor: Theme.bg.elevated,
    borderColor: Theme.status.redBorder,
    borderWidth: 1,
    borderRadius: Theme.radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  accessibleBtnText: { color: '#FECACA', fontWeight: '800', fontSize: 12 },
  disabledControl: { opacity: 0.42 },
  successCard: {
    backgroundColor: Theme.status.safeSoft,
    borderColor: Theme.status.safeBorder,
    borderWidth: 1,
    borderRadius: Theme.radius.xl,
    padding: 18,
    gap: 12,
  },
  successTitle: { color: Theme.status.safe, fontSize: 18, fontWeight: '900' },
  successBody: { color: Theme.text.primary, fontSize: 13, lineHeight: 19 },
  reconcileCard: {
    backgroundColor: Theme.status.amberSoft,
    borderColor: Theme.status.amberBorder,
    borderWidth: 1,
    borderRadius: Theme.radius.xl,
    padding: 18,
    gap: 8,
    alignItems: 'center',
  },
  reconcileTitle: { color: Theme.status.amber, fontSize: 16, fontWeight: '800' },
  reconcileBody: { color: Theme.text.primary, fontSize: 13, textAlign: 'center' },
  limeBtn: {
    height: 48,
    backgroundColor: Theme.accent.lime,
    borderRadius: Theme.radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  limeBtnText: { color: Theme.text.inverse, fontWeight: '900', fontSize: 13 },
  secondaryBtn: {
    height: 44,
    backgroundColor: Theme.bg.elevated,
    borderColor: Theme.border.active,
    borderWidth: 1,
    borderRadius: Theme.radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: { color: Theme.text.primary, fontWeight: '700', fontSize: 13 },
  errorBox: {
    backgroundColor: Theme.status.redDeep,
    borderColor: Theme.status.redBorder,
    borderWidth: 1,
    borderRadius: Theme.radius.md,
    padding: 14,
    gap: 10,
  },
  errorText: { color: '#FECACA', fontSize: 13, lineHeight: 18 },
  retryBtn: {
    height: 40,
    backgroundColor: Theme.bg.elevated,
    borderRadius: Theme.radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryBtnText: { color: Theme.text.primary, fontWeight: '700', fontSize: 12 },
  footer: { alignItems: 'center', marginTop: 4, gap: 3 },
  attribution: { color: Theme.text.secondary, fontSize: 11, fontWeight: '600' },
  disclaimer: { color: Theme.text.muted, fontSize: 10, textAlign: 'center' },
})
