import { SeekerConnectError } from '@solana-mobile/seeker-connect-react-native'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as Haptics from 'expo-haptics'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { toUint8Array } from 'js-base64'
import React, { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useSeekerWallet } from '@/components/seeker-wallet-provider'
import {
  fetchEjectQuote,
  loadSavedSession,
  prepareEject,
  submitEjectOutcome,
  type Exit0Session,
  type SafeHarborTarget,
} from '@/lib/api'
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

const TRACK_MAX_X = 220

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
    return ui.toLocaleString(undefined, { maximumFractionDigits: 2 })
  }
  if (ui >= 1) {
    return ui.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })
  }
  return ui.toLocaleString(undefined, { maximumFractionDigits: 6 })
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
  const params = useLocalSearchParams<{
    mint: string
    drill?: string
    sim?: string
    mode?: string
    status?: string
    symbol?: string
  }>()

  const mint = params.mint || ''
  const isDrill = params.drill === '1'
  const isSimulated = params.sim === '1'
  const isAnySim = isDrill || isSimulated
  const simLabel = isDrill
    ? '[DRILL — SIMULATED]'
    : params.mode === 'shadow'
      ? '[SHADOW — SIMULATED]'
      : '[SYNTHETIC — SIMULATED]'
  const initialStatus = params.status || 'Red'
  const [session, setSession] = useState<Exit0Session | null>(null)
  const [target, setTarget] = useState<SafeHarborTarget>('Usdc')
  const [slippageBps, setSlippageBps] = useState<number>(initialStatus === 'Amber' ? 500 : 1500)
  const [refreshCountdown, setRefreshCountdown] = useState<number>(25)
  const [phase, setPhase] = useState<'ready' | 'preparing' | 'signing' | 'reconciling' | 'ejected' | 'error'>('ready')
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [txSignature, setTxSignature] = useState<string | null>(null)

  const slideX = useSharedValue(0)

  useEffect(() => {
    void loadSavedSession().then(setSession)
  }, [])

  const quoteQuery = useQuery({
    queryKey: ['eject-quote', session?.wallet, mint, target, slippageBps, isDrill, isSimulated],
    enabled: Boolean(session?.token && mint && phase === 'ready'),
    refetchInterval: 25000,
    queryFn: async () => {
      setRefreshCountdown(25)
      return fetchEjectQuote(session!.token, {
        mint,
        target,
        slippageBps,
        isDrill,
        isSimulated,
        drillMode: isDrill ? 'simulate' : 'mainnet',
      })
    },
  })

  useEffect(() => {
    if (phase !== 'ready') return
    const timer = setInterval(() => {
      setRefreshCountdown((prev) => (prev <= 1 ? 25 : prev - 1))
    }, 1000)
    return () => clearInterval(timer)
  }, [phase])

  async function executeEject() {
    if (!session || phase !== 'ready') return
    setPhase('preparing')
    setStatusMessage('Building Jupiter v1 swap & running Helius pre-flight simulation...')
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)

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
        const badge = prepared.simBadge || simLabel
        setStatusMessage(`Route verified (${prepared.simulation.unitsConsumed} CU). Settling ${badge}...`)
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
            slideX.value = withSpring(0)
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
          slideX.value = withSpring(0)
          setPhase('ready')
          setStatusMessage(null)
          return
        }

        await submitEjectOutcome(session.token, { mint, outcome: 'request-declined', isDrill })
        slideX.value = withSpring(0)
        setPhase('error')
        setStatusMessage(msg)
      }
    } catch (err) {
      slideX.value = withSpring(0)
      setPhase('error')
      setStatusMessage(formatError(err))
    }
  }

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

  const panGesture = Gesture.Pan()
    .enabled(canEject)
    .onUpdate((e) => {
      slideX.value = Math.max(0, Math.min(TRACK_MAX_X, e.translationX))
    })
    .onEnd(() => {
      if (slideX.value >= TRACK_MAX_X * 0.8) {
        slideX.value = withSpring(TRACK_MAX_X)
        runOnJS(executeEject)()
      } else {
        slideX.value = withSpring(0)
      }
    })

  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: slideX.value }],
  }))

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <ScrollView ref={scrollViewRef} contentContainerStyle={styles.scroll}>
        <View style={styles.alertBanner}>
          <Text style={styles.alertTitle}>
            {isAnySim
              ? `${simLabel} ${initialStatus.toUpperCase()} ALERT`
              : `${initialStatus.toUpperCase()} THREAT ACTIVE`}
          </Text>
          <Text style={styles.alertSub}>{displaySymbol} • 100% Full-Position Emergency Eject</Text>
          <Text style={styles.monoSmall} numberOfLines={1} ellipsizeMode="middle">
            {mint}
          </Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.label}>Escape to Safe Harbor</Text>
          <View style={styles.pillRow}>
            {SAFE_HARBORS.map((h) => (
              <Pressable
                key={h.id}
                style={[styles.choicePill, target === h.id && styles.choicePillActive]}
                onPress={() => setTarget(h.id)}
                disabled={phase !== 'ready'}
              >
                <Text style={[styles.choiceText, target === h.id && styles.choiceTextActive]}>{h.label}</Text>
              </Pressable>
            ))}
          </View>

          <Text style={[styles.label, { marginTop: 10 }]}>Emergency Slippage</Text>
          <View style={styles.pillRow}>
            {SLIPPAGE_PRESETS.map((s) => (
              <Pressable
                key={s.bps}
                style={[styles.choicePill, slippageBps === s.bps && styles.choicePillWarn]}
                onPress={() => setSlippageBps(s.bps)}
                disabled={phase !== 'ready'}
              >
                <Text style={[styles.choiceText, slippageBps === s.bps && styles.choiceTextActive]}>{s.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>

        <View style={styles.card}>
          <View style={styles.rowBetween}>
            <Text style={styles.label}>Live Jupiter v1 Quote</Text>
            <Text style={styles.countdown}>Refresh in {refreshCountdown}s</Text>
          </View>
          {quoteQuery.isLoading ? (
            <ActivityIndicator color="#F87171" style={{ marginVertical: 12 }} />
          ) : quoteQuery.error ? (
            <Text style={styles.errorText}>{formatQuoteError(quoteQuery.error, targetLabel)}</Text>
          ) : quote ? (
            <>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>Selling (100%)</Text>
                <Text style={styles.kvVal}>
                  {formatTokenAmount(quote.inAmount, quote.inputDecimals ?? 6)} {quote.inputSymbol || displaySymbol}
                </Text>
              </View>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>Est. Received ({targetLabel})</Text>
                <Text style={styles.kvVal}>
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
                <Text style={[styles.kvVal, highImpact && { color: '#F87171' }]}>
                  {quote.priceImpactPct.toFixed(2)}%
                </Text>
              </View>
              {highImpact ? (
                <Text style={styles.impactWarn}>
                  High price impact warning (&gt;3%): pool liquidity is thin or draining rapidly.
                </Text>
              ) : null}
            </>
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
            <Pressable style={styles.primaryBtn} onPress={() => router.replace('/')}>
              <Text style={styles.primaryBtnText}>Return to Wallet Shield</Text>
            </Pressable>
          </View>
        ) : phase === 'reconciling' ? (
          <View style={styles.reconcileCard}>
            <ActivityIndicator color="#FBBF24" />
            <Text style={styles.reconcileTitle}>Reconciling On-Chain</Text>
            <Text style={styles.reconcileBody}>{statusMessage}</Text>
          </View>
        ) : (
          <View style={styles.ejectContainer}>
            <View testID="slide-to-eject-track" style={[styles.slideTrack, !canEject && styles.disabledControl]}>
              <Text style={styles.slideHint}>
                {phase !== 'ready'
                  ? (statusMessage ?? 'EXECUTING...')
                  : quoteQuery.error
                    ? `NO ROUTE FOR ${targetLabel}`
                    : quoteQuery.isLoading || !quote
                      ? 'FETCHING LIVE QUOTE...'
                      : `SLIDE TO EJECT → ${targetLabel}`}
              </Text>
              <GestureDetector gesture={panGesture}>
                <Animated.View style={[styles.slideThumb, thumbStyle]}>
                  <Text style={styles.slideThumbText}>E0 →</Text>
                </Animated.View>
              </GestureDetector>
            </View>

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

            {phase === 'error' && statusMessage ? (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{statusMessage}</Text>
                <Pressable
                  style={styles.retryBtn}
                  onPress={() => {
                    setPhase('ready')
                    setStatusMessage(null)
                    slideX.set(0)
                  }}
                >
                  <Text style={styles.retryBtnText}>Reset & Retry</Text>
                </Pressable>
              </View>
            ) : null}
          </View>
        )}

        <View style={styles.footer}>
          <Text style={styles.attribution}>Data by CoinGecko API</Text>
          <Text style={styles.disclaimer}>Exit0 computed risk signal — not a CoinGecko field</Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#090D16' },
  scroll: { padding: 16, gap: 14, paddingBottom: 84 },
  alertBanner: {
    backgroundColor: '#7F1D1D',
    borderColor: '#EF4444',
    borderWidth: 1.5,
    borderRadius: 16,
    padding: 16,
    gap: 4,
  },
  alertTitle: { color: '#FEE2E2', fontSize: 16, fontWeight: '900', letterSpacing: 0.5 },
  alertSub: { color: '#FECACA', fontSize: 13, fontWeight: '600' },
  monoSmall: { color: '#FCA5A5', fontSize: 11 },
  card: {
    backgroundColor: '#111827',
    borderColor: '#1F2937',
    borderWidth: 1,
    borderRadius: 16,
    padding: 16,
    gap: 10,
  },
  label: { color: '#CBD5E1', fontSize: 13, fontWeight: '700' },
  pillRow: { flexDirection: 'row', gap: 8 },
  choicePill: {
    flex: 1,
    backgroundColor: '#090D16',
    borderColor: '#334155',
    borderWidth: 1,
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
  },
  choicePillActive: { backgroundColor: '#064E3B', borderColor: '#10B981' },
  choicePillWarn: { backgroundColor: '#78350F', borderColor: '#F59E0B' },
  choiceText: { color: '#94A3B8', fontWeight: '700', fontSize: 13 },
  choiceTextActive: { color: '#F8FAFC' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  countdown: { color: '#94A3B8', fontSize: 11 },
  kvKey: { color: '#94A3B8', fontSize: 13 },
  kvVal: { color: '#F8FAFC', fontSize: 13, fontWeight: '700' },
  impactWarn: { color: '#FBBF24', fontSize: 12, marginTop: 4 },
  ejectContainer: { gap: 12 },
  slideTrack: {
    height: 62,
    borderRadius: 31,
    backgroundColor: '#450A0A',
    borderColor: '#EF4444',
    borderWidth: 1.5,
    justifyContent: 'center',
    paddingHorizontal: 5,
    overflow: 'hidden',
  },
  slideHint: {
    position: 'absolute',
    alignSelf: 'center',
    color: '#FECACA',
    fontWeight: '800',
    fontSize: 12,
    letterSpacing: 0.6,
  },
  slideThumb: {
    width: 72,
    height: 50,
    borderRadius: 25,
    backgroundColor: '#EF4444',
    justifyContent: 'center',
    alignItems: 'center',
  },
  slideThumbText: { color: '#FFF', fontWeight: '900', fontSize: 14 },
  accessibleBtn: {
    backgroundColor: '#DC2626',
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
  },
  disabledControl: { opacity: 0.42 },
  accessibleBtnText: { color: '#FFF', fontWeight: '800', fontSize: 13 },
  successCard: {
    backgroundColor: '#064E3B',
    borderColor: '#10B981',
    borderWidth: 1.5,
    borderRadius: 16,
    padding: 18,
    gap: 10,
  },
  successTitle: { color: '#6EE7B7', fontSize: 18, fontWeight: '900' },
  successBody: { color: '#D1FAE5', fontSize: 13 },
  reconcileCard: {
    backgroundColor: '#78350F',
    borderColor: '#F59E0B',
    borderWidth: 1.5,
    borderRadius: 16,
    padding: 18,
    gap: 8,
    alignItems: 'center',
  },
  reconcileTitle: { color: '#FEF3C7', fontSize: 16, fontWeight: '800' },
  reconcileBody: { color: '#FDE68A', fontSize: 13, textAlign: 'center' },
  primaryBtn: {
    backgroundColor: '#10B981',
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  primaryBtnText: { color: '#022C22', fontWeight: '800', fontSize: 13 },
  secondaryBtn: {
    backgroundColor: '#090D16',
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
  },
  secondaryBtnText: { color: '#F8FAFC', fontWeight: '700', fontSize: 13 },
  errorBox: { backgroundColor: '#7F1D1D', borderRadius: 12, padding: 12, gap: 8 },
  errorText: { color: '#FECACA', fontSize: 13 },
  retryBtn: {
    backgroundColor: '#1F2937',
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: 'center',
  },
  retryBtnText: { color: '#F8FAFC', fontWeight: '700', fontSize: 12 },
  footer: { alignItems: 'center', marginTop: 8, gap: 4 },
  attribution: { color: '#94A3B8', fontSize: 12, fontWeight: '600' },
  disclaimer: { color: '#64748B', fontSize: 11, textAlign: 'center' },
})
