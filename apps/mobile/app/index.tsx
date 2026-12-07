import { SeekerConnectButton } from '@solana-mobile/seeker-connect-react-native'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as Haptics from 'expo-haptics'
import { useRouter } from 'expo-router'
import React, { useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useSeekerWallet } from '@/components/seeker-wallet-provider'
import {
  acknowledgeAlarm,
  authenticateWithWallet,
  clearSession,
  fetchWalletPositions,
  loadSavedSession,
  registerWatch,
  resetFireDrill,
  setPortfolioMode,
  simulatePositionThreat,
  triggerFireDrill,
  type ActiveSirenInfo,
  type Exit0Session,
  type PortfolioMode,
  type PositionShieldItem,
} from '@/lib/api'
import { fireLocalThreatNotification, scheduleLockscreenAlarmTest, tryGetExpoPushToken } from '@/lib/notifications'
import { parseShareTarget } from '@/lib/share-parser'
import { syncAndroidWidget } from '@/lib/widget-sync'
import { ellipsify } from '@/utils/ellipsify'
import { formatError } from '@/utils/format-error'

const STATUS_COLORS: Record<string, { bg: string; text: string; border: string }> = {
  GREEN: { bg: '#064E3B', text: '#34D399', border: '#059669' },
  Green: { bg: '#064E3B', text: '#34D399', border: '#059669' },
  AMBER: { bg: '#78350F', text: '#FBBF24', border: '#D97706' },
  Amber: { bg: '#78350F', text: '#FBBF24', border: '#D97706' },
  RED: { bg: '#7F1D1D', text: '#F87171', border: '#DC2626' },
  Red: { bg: '#7F1D1D', text: '#F87171', border: '#DC2626' },
  EJECTING: { bg: '#7F1D1D', text: '#FCA5A5', border: '#EF4444' },
  Ejecting: { bg: '#7F1D1D', text: '#FCA5A5', border: '#EF4444' },
  EJECTED: { bg: '#1E293B', text: '#94A3B8', border: '#475569' },
  Ejected: { bg: '#1E293B', text: '#94A3B8', border: '#475569' },
}

const SHADOW_WHALE_PRESET = '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9'
const BASE58_PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

function formatUsd(val: number): string {
  return val.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

function formatUiAmount(val: number): string {
  return val.toLocaleString('en-US', {
    minimumFractionDigits: 4,
    maximumFractionDigits: 4,
  })
}

export default function ShieldHomeScreen() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const { account, connect, disconnect, signIn, signMessages } = useSeekerWallet()

  const [session, setSession] = useState<Exit0Session | null>(null)
  const [busyMessage, setBusyMessage] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [scanInput, setScanInput] = useState('')
  const [showShadowForm, setShowShadowForm] = useState(false)
  const [shadowInput, setShadowInput] = useState('')
  const [shadowError, setShadowError] = useState<string | null>(null)
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null)
  const seenAlertsRef = useRef<Map<string, number>>(new Map())

  useEffect(() => {
    if (!noticeMsg) return
    const timer = setTimeout(() => setNoticeMsg(null), 7000)
    return () => clearTimeout(timer)
  }, [noticeMsg])

  useEffect(() => {
    void loadSavedSession().then((saved) => {
      if (saved && account && saved.wallet === account.address.toString()) {
        setSession(saved)
      } else if (!account) {
        setSession(null)
      }
    })
  }, [account])

  const positionsQuery = useQuery({
    queryKey: ['wallet-positions', session?.wallet],
    enabled: Boolean(session?.token && session?.wallet),
    refetchInterval: 4000,
    queryFn: () => fetchWalletPositions(session!.token, session!.wallet),
  })

  useEffect(() => {
    const data = positionsQuery.data
    if (!data) return
    void syncAndroidWidget(data.summary)

    for (const pos of data.positions) {
      const key = `${pos.isDrill ? 'drill:' : pos.simMode ? `${pos.simMode}:` : ''}${pos.mint}:${pos.epoch}`
      const pushCounter = pos.pushCount ?? pos.alertCount
      const prevCount = seenAlertsRef.current.get(key) ?? 0
      if ((pos.alarm === 'Siren' || pos.alarm === 'Banner') && pushCounter > prevCount) {
        seenAlertsRef.current.set(key, pushCounter)
        const scopePrefix = pos.isDrill
          ? '[DRILL] '
          : pos.simMode === 'shadow'
            ? '[SHADOW] '
            : pos.simMode === 'synthetic'
              ? '[SYNTH] '
              : ''
        void fireLocalThreatNotification({
          title:
            pos.alarm === 'Siren'
              ? `${scopePrefix}EXIT0 RED SIREN: ${pos.symbol}`
              : `${scopePrefix}Exit0 ${pos.status.toUpperCase()}: ${pos.symbol}`,
          body: pos.reasons[0] || `Trigger: ${pos.lastTrigger}. Tap EJECT NOW → USDC.`,
          mint: pos.mint,
          symbol: pos.symbol,
          status: pos.status,
          alarm: pos.alarm,
          isDrill: pos.isDrill,
          isSimulated: pos.isSimulated,
          simMode: pos.simMode,
        })
      }
    }
  }, [positionsQuery.data])

  const activeSiren = positionsQuery.data?.activeSiren ?? null

  useEffect(() => {
    if (!activeSiren) return
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
    const timer = setInterval(() => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
    }, 1500)
    return () => clearInterval(timer)
  }, [activeSiren])

  async function handleConnect() {
    setErrorMsg(null)
    try {
      await connect()
    } catch (err) {
      const msg = formatError(err)
      if (!msg.toLowerCase().includes('cancel')) {
        setErrorMsg(msg)
      }
    }
  }

  async function handleVerifyShield() {
    if (!account) return
    setErrorMsg(null)
    setBusyMessage('Verifying wallet ownership & Seeker tier...')
    try {
      const nextSession = await authenticateWithWallet({
        walletAddress: account.address.toString(),
        signIn,
        signMessages,
      })
      setBusyMessage('Syncing CoinGecko holdings & Token-2022 audit...')
      const pushToken = await tryGetExpoPushToken()
      const watchRes = await registerWatch(nextSession.token, pushToken, true)
      await syncAndroidWidget(watchRes.summary)
      setSession(nextSession)
      await queryClient.invalidateQueries({ queryKey: ['wallet-positions', nextSession.wallet] })
    } catch (err) {
      const msg = formatError(err)
      if (!msg.toLowerCase().includes('cancel')) {
        setErrorMsg(msg)
      }
    } finally {
      setBusyMessage(null)
    }
  }

  async function handleDisconnect() {
    setErrorMsg(null)
    await clearSession()
    setSession(null)
    await disconnect()
  }

  async function handleFireDrill() {
    if (!session) return
    setErrorMsg(null)
    setBusyMessage('Triggering [DRILL] LP drain alert...')
    try {
      const drill = await triggerFireDrill(session.token, 'simulate')
      await syncAndroidWidget(drill.summary)
      await fireLocalThreatNotification({
        title: '[DRILL] RED ALERT: BONK',
        body: 'Simulated 48% LP drain — tap to Slide-to-Eject to Safe Harbor',
        mint: drill.mint,
        isDrill: true,
      })
      await queryClient.invalidateQueries({ queryKey: ['wallet-positions', session.wallet] })
      router.push({
        pathname: '/eject/[mint]',
        params: { mint: drill.mint, drill: '1', status: 'Red', symbol: 'BONK' },
      })
    } catch (err) {
      setErrorMsg(formatError(err))
    } finally {
      setBusyMessage(null)
    }
  }

  async function handleResetDrill() {
    if (!session) return
    setErrorMsg(null)
    setBusyMessage('Resetting Fire Drill...')
    try {
      const res = await resetFireDrill(session.token)
      await syncAndroidWidget(res.summary)
      await queryClient.invalidateQueries({ queryKey: ['wallet-positions', session.wallet] })
    } catch (err) {
      setErrorMsg(formatError(err))
    } finally {
      setBusyMessage(null)
    }
  }

  function handleManualScan() {
    setErrorMsg(null)
    const parsed = parseShareTarget(scanInput)
    if (!parsed) {
      setErrorMsg(
        'Paste a valid Solana mint address or Pump.fun / Dexscreener / Birdeye / Solscan / Jupiter / GeckoTerminal URL.',
      )
      return
    }
    setScanInput('')
    router.push({
      pathname: '/scan/[mint]',
      params: {
        mint: parsed.address,
        pool: parsed.isPoolHint ? '1' : '0',
        source: parsed.source,
      },
    })
  }

  async function handleSwitchMode(mode: PortfolioMode, shadowWallet?: string) {
    if (!session) return
    setErrorMsg(null)
    setShadowError(null)
    if (mode === 'shadow') {
      const trimmed = (shadowWallet ?? '').trim()
      if (!trimmed) {
        setShowShadowForm(true)
        return
      }
      if (!BASE58_PUBKEY_RE.test(trimmed)) {
        setShadowError('Invalid Solana wallet address — paste a valid base58 public key (32–44 characters).')
        return
      }
      shadowWallet = trimmed
    } else {
      setShowShadowForm(false)
    }
    setBusyMessage(
      mode === 'synthetic'
        ? 'Loading live-priced Synthetic Demo Portfolio...'
        : mode === 'shadow'
          ? 'Mirroring live Shadow Wallet via CoinGecko & Helius...'
          : 'Switching to Live Wallet ($0.10+ holdings)...',
    )
    try {
      const res = await setPortfolioMode(session.token, { mode, shadowWallet })
      await syncAndroidWidget(res.summary)
      setShowShadowForm(false)
      setShadowError(null)
      await queryClient.invalidateQueries({ queryKey: ['wallet-positions', session.wallet] })
    } catch (err) {
      const msg = formatError(err)
      if (mode === 'shadow') {
        setShadowError(msg)
      } else {
        setErrorMsg(msg)
      }
    } finally {
      setBusyMessage(null)
    }
  }

  async function handleSimulateThreat(pos: PositionShieldItem) {
    if (!session) return
    setErrorMsg(null)
    setBusyMessage(`Escalating ${pos.symbol} to simulated RED alert...`)
    try {
      const res = await simulatePositionThreat(session.token, { mint: pos.mint, severity: 'Red' })
      await syncAndroidWidget(res.summary)
      await queryClient.invalidateQueries({ queryKey: ['wallet-positions', session.wallet] })
    } catch (err) {
      setErrorMsg(formatError(err))
    } finally {
      setBusyMessage(null)
    }
  }

  async function handleSilenceSiren(siren: ActiveSirenInfo) {
    if (!session) return
    setErrorMsg(null)
    try {
      const res = await acknowledgeAlarm(session.token, {
        mint: siren.mint,
        isDrill: siren.isDrill,
        isSimulated: siren.isSimulated,
      })
      await syncAndroidWidget(res.summary)
      await queryClient.invalidateQueries({ queryKey: ['wallet-positions', session.wallet] })
    } catch (err) {
      setErrorMsg(formatError(err))
    }
  }

  async function handleTestLockscreenAlarm() {
    setErrorMsg(null)
    const firstRisky = positionsQuery.data?.positions[0]
    try {
      await scheduleLockscreenAlarmTest({
        mint: firstRisky?.mint ?? '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr',
        symbol: firstRisky?.symbol ?? 'POPCAT',
        isDrill: firstRisky ? firstRisky.isDrill : true,
        isSimulated: firstRisky ? Boolean(firstRisky.isSimulated) : true,
        simMode: firstRisky?.simMode ?? 'synthetic',
      })
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)
      setNoticeMsg('5s Lockscreen Siren armed — lock your phone now; siren + EJECT action fires in 5 seconds.')
    } catch (err) {
      setErrorMsg(formatError(err))
    }
  }

  function handlePositionPress(pos: PositionShieldItem) {
    if (pos.status === 'Red' || pos.status === 'Amber' || pos.status === 'Ejecting') {
      router.push({
        pathname: '/eject/[mint]',
        params: {
          mint: pos.mint,
          drill: pos.isDrill ? '1' : '0',
          sim: pos.isSimulated && !pos.isDrill ? '1' : '0',
          mode: pos.simMode ?? '',
          status: pos.status,
          symbol: pos.symbol,
        },
      })
      return
    }
    router.push({
      pathname: '/scan/[mint]',
      params: { mint: pos.mint, pool: '0', source: 'portfolio' },
    })
  }

  const summary = positionsQuery.data?.summary
  const activeMode: PortfolioMode = positionsQuery.data?.portfolioMode ?? 'live'
  const shadowAddr = positionsQuery.data?.shadowWallet ?? null
  const heroPalette = STATUS_COLORS[summary?.status ?? 'GREEN'] ?? STATUS_COLORS.GREEN
  const hasActiveDrill = Boolean(positionsQuery.data?.positions.some((p) => p.isDrill))

  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={
          <RefreshControl
            refreshing={positionsQuery.isFetching && !busyMessage}
            onRefresh={() => {
              if (session) {
                void registerWatch(session.token).then(() => positionsQuery.refetch())
              }
            }}
            tintColor="#34D399"
          />
        }
      >
        <View style={styles.header}>
          <View>
            <Text style={styles.brand}>EXIT0</Text>
            <Text style={styles.subtitle}>Solana Mobile Emergency Wallet Shield</Text>
          </View>
          {session?.seekerVerified ? (
            <View style={styles.seekerBadge}>
              <Text style={styles.seekerBadgeText}>VERIFIED SEEKER</Text>
            </View>
          ) : null}
        </View>

        {!account ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Arm Wallet Shield</Text>
            <Text style={styles.cardBody}>
              Connect your Solana wallet to monitor long-tail holdings for LP drains, Token-2022 traps, and emergency
              Slide-to-Eject into Safe Harbors.
            </Text>
            <SeekerConnectButton onPress={handleConnect} style={{ height: 56 }} theme="dark" />
          </View>
        ) : !session ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Wallet Connected</Text>
            <Text style={styles.mono}>{ellipsify(account.address.toString(), 8)}</Text>
            <Text style={styles.cardBody}>
              Sign a single-use verification message (zero gas, zero spend) to activate your Wallet Shield and check
              Seeker Genesis Token status.
            </Text>
            <Pressable
              testID="verify-wallet-shield-btn"
              style={styles.primaryBtn}
              onPress={handleVerifyShield}
              disabled={Boolean(busyMessage)}
            >
              <Text style={styles.primaryBtnText}>{busyMessage ? 'VERIFYING...' : 'VERIFY & ARM WALLET SHIELD'}</Text>
            </Pressable>
            <Pressable style={styles.ghostBtn} onPress={handleDisconnect}>
              <Text style={styles.ghostBtnText}>Disconnect</Text>
            </Pressable>
          </View>
        ) : (
          <>
            {activeSiren ? (
              <View testID="red-siren-banner" style={styles.sirenBanner}>
                <View style={styles.sirenTopRow}>
                  <Text style={styles.sirenTitle}>RED SIREN ACTIVE — {activeSiren.symbol}</Text>
                </View>
                <Text style={styles.sirenReason}>{activeSiren.reason}</Text>
                <View style={styles.actionRow}>
                  <Pressable
                    testID="siren-eject-btn"
                    style={styles.sirenEjectBtn}
                    onPress={() =>
                      router.push({
                        pathname: '/eject/[mint]',
                        params: {
                          mint: activeSiren.mint,
                          drill: activeSiren.isDrill ? '1' : '0',
                          sim: activeSiren.isSimulated && !activeSiren.isDrill ? '1' : '0',
                          mode: activeSiren.simMode ?? '',
                          status: 'Red',
                          symbol: activeSiren.symbol,
                        },
                      })
                    }
                  >
                    <Text style={styles.sirenEjectBtnText}>EJECT {activeSiren.symbol} NOW →</Text>
                  </Pressable>
                  <Pressable
                    testID="siren-silence-btn"
                    style={styles.sirenSilenceBtn}
                    onPress={() => handleSilenceSiren(activeSiren)}
                  >
                    <Text style={styles.sirenSilenceBtnText}>SILENCE SIREN</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}

            <View style={[styles.heroCard, { borderColor: heroPalette.border }]}>
              <View style={styles.heroTopRow}>
                <View style={[styles.statusPill, { backgroundColor: heroPalette.bg }]}>
                  <Text style={[styles.statusPillText, { color: heroPalette.text }]}>
                    SHIELD: {summary?.status ?? 'GREEN'}
                  </Text>
                </View>
                <Text style={styles.monoSmall}>{ellipsify(session.wallet, 6)}</Text>
              </View>

              <Text style={styles.heroValue}>
                $
                {(summary?.totalValueUsd ?? 0).toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </Text>
              <Text style={styles.heroPnl}>{summary?.pnl24hUsd ?? '+$0.00 (24h)'}</Text>
              <Text style={styles.heroDetail}>
                Watch: {summary?.riskiestSymbol ?? 'SOL'} — {summary?.riskiestDetail ?? 'Monitoring active'}
              </Text>

              <View style={styles.metaRow}>
                <Text style={styles.metaText}>
                  Watched: {positionsQuery.data?.positions.filter((p) => !p.isDrill).length ?? 0} / {session.watchCap}
                </Text>
                <Pressable onPress={handleDisconnect}>
                  <Text style={styles.disconnectText}>Disconnect</Text>
                </Pressable>
              </View>
            </View>

            <View style={styles.modeRow}>
              <Pressable
                testID="mode-live-btn"
                style={[styles.modePill, activeMode === 'live' && styles.modePillActive]}
                onPress={() => handleSwitchMode('live')}
                disabled={Boolean(busyMessage)}
              >
                <Text style={[styles.modePillText, activeMode === 'live' && styles.modePillTextActive]}>
                  LIVE ($0.10+)
                </Text>
              </Pressable>
              <Pressable
                testID="mode-synthetic-btn"
                style={[styles.modePill, activeMode === 'synthetic' && styles.modePillActiveSim]}
                onPress={() => handleSwitchMode('synthetic')}
                disabled={Boolean(busyMessage)}
              >
                <Text style={[styles.modePillText, activeMode === 'synthetic' && styles.modePillTextActive]}>
                  SYNTHETIC
                </Text>
              </Pressable>
              <Pressable
                testID="mode-shadow-btn"
                style={[
                  styles.modePill,
                  activeMode === 'shadow' && styles.modePillActiveSim,
                  showShadowForm && activeMode !== 'shadow' && styles.modePillDraft,
                ]}
                onPress={() => {
                  setShadowError(null)
                  setShowShadowForm((prev) => !prev)
                }}
                disabled={Boolean(busyMessage)}
              >
                <Text style={[styles.modePillText, activeMode === 'shadow' && styles.modePillTextActive]}>SHADOW</Text>
              </Pressable>
            </View>

            {activeMode === 'synthetic' ? (
              <View style={styles.simBannerRow}>
                <Text style={[styles.simBannerText, { flex: 1 }]}>
                  [SYNTHETIC PORTFOLIO] Live CoinGecko prices &amp; Jupiter v1 quotes • Simulated eject (0 SOL spent)
                </Text>
                <Pressable
                  testID="reset-synthetic-btn"
                  style={styles.simResetBtn}
                  onPress={() => handleSwitchMode('synthetic')}
                  disabled={Boolean(busyMessage)}
                >
                  <Text style={styles.simResetBtnText}>Reset Demo</Text>
                </Pressable>
              </View>
            ) : activeMode === 'shadow' && shadowAddr ? (
              <View style={styles.simBanner}>
                <Text style={styles.simBannerText}>
                  [SHADOW WATCH] Mirroring {ellipsify(shadowAddr, 6)} • Read-only simulated eject
                </Text>
              </View>
            ) : null}

            {showShadowForm ? (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>Shadow Watch Any Solana Wallet</Text>
                <Text style={styles.cardBody}>
                  Mirror live CoinGecko holdings, 24h PnL, Token-2022 audits, and simulated Slide-to-Eject for any
                  public Solana address.
                </Text>
                <TextInput
                  testID="shadow-wallet-input"
                  style={styles.input}
                  placeholder="Paste Solana wallet address..."
                  placeholderTextColor="#64748B"
                  value={shadowInput}
                  onChangeText={(txt) => {
                    setShadowInput(txt)
                    if (shadowError) setShadowError(null)
                  }}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                {shadowError ? (
                  <View testID="shadow-error-banner" style={styles.bannerError}>
                    <Text style={styles.bannerErrorText}>{shadowError}</Text>
                  </View>
                ) : null}
                <View style={styles.actionRow}>
                  <Pressable
                    testID="shadow-load-btn"
                    style={[styles.primaryBtn, { flex: 1 }]}
                    onPress={() => handleSwitchMode('shadow', shadowInput.trim())}
                    disabled={Boolean(busyMessage) || !shadowInput.trim()}
                  >
                    <Text style={styles.primaryBtnText}>LOAD SHADOW</Text>
                  </Pressable>
                  <Pressable
                    testID="shadow-preset-btn"
                    style={styles.secondaryBtnInline}
                    onPress={() => {
                      setShadowInput(SHADOW_WHALE_PRESET)
                      void handleSwitchMode('shadow', SHADOW_WHALE_PRESET)
                    }}
                    disabled={Boolean(busyMessage)}
                  >
                    <Text style={styles.secondaryBtnText}>Load Active Whale</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}

            {activeMode === 'live' ? (
              <View style={styles.actionRow}>
                <Pressable
                  testID="run-fire-drill-btn"
                  style={styles.drillBtn}
                  onPress={handleFireDrill}
                  disabled={Boolean(busyMessage)}
                >
                  <Text style={styles.drillBtnText}>RUN FIRE DRILL</Text>
                </Pressable>
                {hasActiveDrill ? (
                  <Pressable
                    testID="reset-fire-drill-btn"
                    style={styles.ghostBtnInline}
                    onPress={handleResetDrill}
                    disabled={Boolean(busyMessage)}
                  >
                    <Text style={styles.ghostBtnText}>Reset Drill</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}

            <Pressable
              testID="test-lockscreen-alarm-btn"
              style={styles.alarmTestBtn}
              onPress={handleTestLockscreenAlarm}
              disabled={Boolean(busyMessage)}
            >
              <Text style={styles.alarmTestBtnText}>TEST 5s LOCKSCREEN SIREN ALARM</Text>
            </Pressable>

            {noticeMsg ? (
              <View style={styles.bannerInfo}>
                <Text style={styles.bannerInfoText}>{noticeMsg}</Text>
                <Pressable
                  testID="dismiss-notice-btn"
                  accessibilityLabel="Dismiss notice"
                  onPress={() => setNoticeMsg(null)}
                  hitSlop={8}
                >
                  <Text style={styles.bannerDismissText}>✕</Text>
                </Pressable>
              </View>
            ) : null}

            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Position Shields</Text>
              <Text style={styles.sectionMeta}>Auto-refresh 4s</Text>
            </View>

            {positionsQuery.isLoading ? (
              <ActivityIndicator color="#34D399" style={{ marginVertical: 16 }} />
            ) : (positionsQuery.data?.positions.length ?? 0) === 0 ? (
              <View style={styles.card}>
                <Text style={styles.cardBody}>
                  No risky long-tail holdings &gt;= $0.10 detected. Blue-chips (SOL, USDC, PYUSD, LSTs) are allowlisted.
                  Switch to SYNTHETIC or SHADOW above, or tap RUN FIRE DRILL to test Slide-to-Eject with zero spend.
                </Text>
              </View>
            ) : (
              positionsQuery.data?.positions.map((pos) => {
                const pal = STATUS_COLORS[pos.status] ?? STATUS_COLORS.Green
                return (
                  <Pressable
                    key={`${pos.isDrill ? 'drill' : (pos.simMode ?? 'real')}:${pos.mint}:${pos.epoch}`}
                    style={[styles.posCard, { borderColor: pal.border }]}
                    onPress={() => handlePositionPress(pos)}
                  >
                    <View style={styles.posRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.posSymbol}>
                          {pos.isDrill
                            ? `[DRILL] ${pos.symbol}`
                            : pos.simMode === 'synthetic'
                              ? `[SYNTH] ${pos.symbol}`
                              : pos.simMode === 'shadow'
                                ? `[SHADOW] ${pos.symbol}`
                                : pos.symbol}
                        </Text>
                        <Text style={styles.posSub}>
                          ${formatUsd(pos.valueUsd)} • Epoch {pos.epoch}
                        </Text>
                      </View>
                      <View style={[styles.statusPill, { backgroundColor: pal.bg }]}>
                        <Text style={[styles.statusPillText, { color: pal.text }]}>{pos.status.toUpperCase()}</Text>
                      </View>
                    </View>
                    {pos.reasons[0] ? <Text style={styles.posReason}>{pos.reasons[0]}</Text> : null}
                    {pos.status === 'Red' || pos.status === 'Amber' ? (
                      <Text style={styles.posCta}>Tap to Emergency Slide-to-Eject →</Text>
                    ) : pos.isSimulated && !pos.isDrill && pos.status === 'Green' ? (
                      <Pressable
                        style={styles.simTriggerBtn}
                        onPress={() => handleSimulateThreat(pos)}
                        disabled={Boolean(busyMessage)}
                      >
                        <Text style={styles.simTriggerBtnText}>Simulate RED Alert →</Text>
                      </Pressable>
                    ) : null}
                  </Pressable>
                )
              })
            )}

            {(positionsQuery.data?.safeHarbors.length ?? 0) > 0 ? (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>Allowlisted Safe Harbors &amp; Blue-Chips</Text>
                {positionsQuery.data?.safeHarbors.map((h) => (
                  <View key={h.mint} style={styles.harborRow}>
                    <Text style={styles.harborSymbol}>{h.symbol}</Text>
                    <Text style={styles.harborVal}>
                      {formatUiAmount(h.balance_ui)} • ${formatUsd(h.value_usd)}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}
          </>
        )}

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Token Scan (Share-to-Scan)</Text>
          <Text style={styles.cardBody}>
            Paste any Solana mint or share a link from Pump.fun, Dexscreener, Birdeye, Solscan, Jupiter, or
            GeckoTerminal.
          </Text>
          <TextInput
            testID="scan-input"
            style={styles.input}
            placeholder="Mint address or DEX URL..."
            placeholderTextColor="#64748B"
            value={scanInput}
            onChangeText={setScanInput}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Pressable testID="scan-submit-btn" style={styles.secondaryBtn} onPress={handleManualScan}>
            <Text style={styles.secondaryBtnText}>SCAN TOKEN</Text>
          </Pressable>
        </View>

        {busyMessage ? (
          <View style={styles.bannerInfo}>
            <ActivityIndicator color="#38BDF8" size="small" />
            <Text style={styles.bannerInfoText}>{busyMessage}</Text>
          </View>
        ) : null}

        {errorMsg ? (
          <View style={styles.bannerError}>
            <Text style={styles.bannerErrorText}>{errorMsg}</Text>
          </View>
        ) : null}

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
  scroll: { padding: 16, gap: 14, paddingBottom: 32 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  brand: { fontSize: 28, fontWeight: '900', color: '#F8FAFC', letterSpacing: 1.5 },
  subtitle: { fontSize: 12, color: '#94A3B8', marginTop: 2 },
  seekerBadge: {
    backgroundColor: '#1E3A8A',
    borderColor: '#3B82F6',
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  seekerBadgeText: { color: '#93C5FD', fontSize: 10, fontWeight: '800' },
  card: {
    backgroundColor: '#111827',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#1F2937',
    gap: 10,
  },
  heroCard: {
    backgroundColor: '#111827',
    borderRadius: 18,
    padding: 18,
    borderWidth: 1.5,
    gap: 8,
  },
  heroTopRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  heroValue: { fontSize: 32, fontWeight: '800', color: '#F8FAFC', marginTop: 4 },
  heroPnl: { fontSize: 15, fontWeight: '700', color: '#CBD5E1' },
  heroDetail: { fontSize: 13, color: '#94A3B8' },
  metaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 6,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#1F2937',
  },
  metaText: { color: '#94A3B8', fontSize: 12 },
  disconnectText: { color: '#F87171', fontSize: 12, fontWeight: '700' },
  statusPill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 },
  statusPillText: { fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },
  cardTitle: { fontSize: 16, fontWeight: '700', color: '#F8FAFC' },
  cardBody: { fontSize: 13, color: '#94A3B8', lineHeight: 19 },
  mono: { fontSize: 14, color: '#E2E8F0', fontWeight: '600' },
  monoSmall: { fontSize: 12, color: '#94A3B8' },
  primaryBtn: {
    backgroundColor: '#10B981',
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
  },
  primaryBtnText: { color: '#022C22', fontWeight: '800', fontSize: 14 },
  secondaryBtn: {
    backgroundColor: '#1E293B',
    borderColor: '#334155',
    borderWidth: 1,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  secondaryBtnText: { color: '#F8FAFC', fontWeight: '700', fontSize: 13 },
  actionRow: { flexDirection: 'row', gap: 10 },
  drillBtn: {
    flex: 1,
    backgroundColor: '#991B1B',
    borderColor: '#EF4444',
    borderWidth: 1,
    paddingVertical: 13,
    borderRadius: 12,
    alignItems: 'center',
  },
  drillBtnText: { color: '#FEE2E2', fontWeight: '800', fontSize: 13, letterSpacing: 0.5 },
  ghostBtn: { paddingVertical: 10, alignItems: 'center' },
  ghostBtnInline: {
    paddingHorizontal: 14,
    justifyContent: 'center',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#334155',
  },
  ghostBtnText: { color: '#94A3B8', fontSize: 13, fontWeight: '600' },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: '#F8FAFC' },
  sectionMeta: { fontSize: 11, color: '#64748B' },
  posCard: {
    backgroundColor: '#111827',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    gap: 6,
  },
  posRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  posSymbol: { fontSize: 16, fontWeight: '800', color: '#F8FAFC' },
  posSub: { fontSize: 12, color: '#94A3B8', marginTop: 2 },
  posReason: { fontSize: 12, color: '#FCA5A5' },
  posCta: { fontSize: 12, color: '#F87171', fontWeight: '700', marginTop: 2 },
  harborRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
    borderTopWidth: 1,
    borderTopColor: '#1F2937',
  },
  harborSymbol: { color: '#34D399', fontSize: 13, fontWeight: '700' },
  harborVal: { color: '#E2E8F0', fontSize: 13, fontWeight: '600' },
  modeRow: { flexDirection: 'row', gap: 8 },
  modePill: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: '#111827',
    borderWidth: 1,
    borderColor: '#1F2937',
    alignItems: 'center',
  },
  modePillActive: { backgroundColor: '#064E3B', borderColor: '#10B981' },
  modePillActiveSim: { backgroundColor: '#4C1D95', borderColor: '#A855F7' },
  modePillDraft: { borderColor: '#A855F7', borderStyle: 'dashed' },
  modePillText: { color: '#94A3B8', fontSize: 11, fontWeight: '800' },
  modePillTextActive: { color: '#F8FAFC' },
  simBanner: {
    backgroundColor: '#2E1065',
    borderColor: '#7E22CE',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  simBannerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#2E1065',
    borderColor: '#7E22CE',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  simResetBtn: {
    backgroundColor: '#581C87',
    borderColor: '#A855F7',
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  simResetBtnText: { color: '#F3E8FF', fontSize: 11, fontWeight: '800' },
  simBannerText: { color: '#E9D5FF', fontSize: 12, fontWeight: '700' },
  secondaryBtnInline: {
    backgroundColor: '#1E293B',
    borderColor: '#334155',
    borderWidth: 1,
    paddingHorizontal: 12,
    justifyContent: 'center',
    borderRadius: 12,
  },
  simTriggerBtn: {
    marginTop: 4,
    alignSelf: 'flex-start',
    backgroundColor: '#7F1D1D',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  simTriggerBtnText: { color: '#FECACA', fontSize: 11, fontWeight: '800' },
  sirenBanner: {
    backgroundColor: '#450A0A',
    borderColor: '#EF4444',
    borderWidth: 2,
    borderRadius: 16,
    padding: 14,
    gap: 8,
  },
  sirenTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sirenTitle: { color: '#FEE2E2', fontSize: 15, fontWeight: '900', letterSpacing: 0.6 },
  sirenReason: { color: '#FCA5A5', fontSize: 12, lineHeight: 17 },
  sirenEjectBtn: {
    flex: 1,
    backgroundColor: '#DC2626',
    paddingVertical: 11,
    borderRadius: 10,
    alignItems: 'center',
  },
  sirenEjectBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '900' },
  sirenSilenceBtn: {
    backgroundColor: '#1E293B',
    borderColor: '#64748B',
    borderWidth: 1,
    paddingHorizontal: 12,
    justifyContent: 'center',
    borderRadius: 10,
  },
  sirenSilenceBtnText: { color: '#E2E8F0', fontSize: 11, fontWeight: '800' },
  alarmTestBtn: {
    backgroundColor: '#1E1B4B',
    borderColor: '#6366F1',
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 11,
    alignItems: 'center',
  },
  alarmTestBtnText: { color: '#C7D2FE', fontSize: 12, fontWeight: '800', letterSpacing: 0.4 },
  input: {
    backgroundColor: '#090D16',
    borderColor: '#334155',
    borderWidth: 1,
    borderRadius: 10,
    color: '#F8FAFC',
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
  },
  bannerInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#0C4A6E',
    padding: 12,
    borderRadius: 12,
  },
  bannerInfoText: { color: '#BAE6FD', fontSize: 13, flex: 1 },
  bannerDismissText: { color: '#BAE6FD', fontSize: 15, fontWeight: '800', paddingHorizontal: 4 },
  bannerError: {
    backgroundColor: '#7F1D1D',
    padding: 12,
    borderRadius: 12,
  },
  bannerErrorText: { color: '#FECACA', fontSize: 13 },
  footer: { alignItems: 'center', marginTop: 8, gap: 4 },
  attribution: { color: '#94A3B8', fontSize: 12, fontWeight: '600' },
  disclaimer: { color: '#64748B', fontSize: 11, textAlign: 'center' },
})
