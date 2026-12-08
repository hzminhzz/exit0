import { SeekerConnectButton } from '@solana-mobile/seeker-connect-react-native'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as Haptics from 'expo-haptics'
import { useFocusEffect, useRouter } from 'expo-router'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  AppState,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { CoinGeckoAttribution } from '@/components/coingecko-attribution'
import { ChevronDownGlyph, ChevronRightGlyph } from '@/components/icons'
import { useSeekerWallet } from '@/components/seeker-wallet-provider'
import { useExit0Session } from '@/components/session-provider'
import { HeroSkeleton, PositionRowSkeleton } from '@/components/skeleton-card'
import { TokenAvatar } from '@/components/token-avatar'
import {
  formatCompactUsd,
  formatDeltaPct,
  formatUiAmount,
  formatUsd,
  MONO_FONT,
  STATUS_PALETTE,
  TABULAR_NUMS,
  Theme,
} from '@/constants/theme'
import {
  acknowledgeAlarm,
  authenticateWithWallet,
  fetchEjectQuote,
  fetchWalletPositions,
  registerWatch,
  resolveSkrAddress,
  setPortfolioMode,
  type ActiveSirenInfo,
  type PortfolioMode,
  type PositionShieldItem,
} from '@/lib/api'
import { fireLocalThreatNotification, tryGetExpoPushToken } from '@/lib/notifications'
import { syncAndroidWidget } from '@/lib/widget-sync'
import { ellipsify } from '@/utils/ellipsify'
import { formatError } from '@/utils/format-error'

const PositionRow = React.memo(function PositionRow({
  pos,
  onPress,
  onPressIn,
}: {
  readonly pos: PositionShieldItem
  readonly onPress: (pos: PositionShieldItem) => void
  readonly onPressIn: (pos: PositionShieldItem) => void
}) {
  const pal = STATUS_PALETTE[pos.status] ?? STATUS_PALETTE.Green
  const isRisky = pos.status === 'Red' || pos.status === 'Amber' || pos.status === 'Ejecting'
  const deltaPositive = pos.priceChange24h >= 0
  const modeTag = pos.isDrill
    ? 'DRILL'
    : pos.simMode === 'synthetic'
      ? 'SYNTH'
      : pos.simMode === 'shadow'
        ? 'SHADOW'
        : null

  return (
    <Pressable
      style={({ pressed }) => [styles.posCard, isRisky && { borderColor: pal.border }, pressed && styles.rowPressed]}
      onPress={() => onPress(pos)}
      onPressIn={() => onPressIn(pos)}
    >
      <View style={styles.posMainRow}>
        <TokenAvatar
          mint={pos.mint}
          symbol={pos.symbol}
          imageUrl={pos.imageUrl}
          size={40}
          ringColor={isRisky ? pal.border : undefined}
        />
        <View style={styles.posMid}>
          <View style={styles.posTitleRow}>
            <Text style={styles.posSymbol} numberOfLines={1}>
              {pos.symbol}
            </Text>
            {modeTag ? (
              <View style={styles.microTag}>
                <Text style={styles.microTagText}>{modeTag}</Text>
              </View>
            ) : null}
          </View>
          <Text style={styles.posBalance} numberOfLines={1}>
            {formatUiAmount(pos.balanceUi)} {pos.symbol}
          </Text>
          {pos.reserveUsd > 0 || pos.token2022Flags.length > 0 ? (
            <View style={styles.posMetaChips}>
              {pos.reserveUsd > 0 ? (
                <View style={styles.metaPill}>
                  <Text style={styles.metaPillText}>LP {formatCompactUsd(pos.reserveUsd)}</Text>
                </View>
              ) : null}
              {pos.token2022Flags.slice(0, 2).map((flag) => (
                <View key={flag} style={[styles.metaPill, styles.metaPillWarn]}>
                  <Text style={[styles.metaPillText, styles.metaPillWarnText]} numberOfLines={1}>
                    {flag}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>
        <View style={styles.posRight}>
          <Text style={styles.posValue}>${formatUsd(pos.valueUsd)}</Text>
          <View style={styles.posRightMeta}>
            <Text style={[styles.posDelta, { color: deltaPositive ? Theme.status.safe : Theme.status.red }]}>
              {formatDeltaPct(pos.priceChange24h)}
            </Text>
            <View style={[styles.miniPill, { backgroundColor: pal.bg }]}>
              <Text style={[styles.miniPillText, { color: pal.text }]}>{pos.status.toUpperCase()}</Text>
            </View>
          </View>
        </View>
      </View>

      {isRisky ? (
        <View style={styles.posAlertFooter}>
          <Text style={styles.posReason} numberOfLines={2}>
            {pos.reasons[0] || `Trigger: ${pos.lastTrigger}`}
          </Text>
          <View style={styles.ejectHintRow}>
            <Text style={[styles.posCta, { color: pal.text }]}>Slide to Eject</Text>
            <ChevronRightGlyph color={pal.text} size={12} />
          </View>
        </View>
      ) : null}
    </Pressable>
  )
})

export default function ShieldHomeScreen() {
  const router = useRouter()
  const [isFocused, setIsFocused] = useState(true)
  useFocusEffect(
    useCallback(() => {
      setIsFocused(true)
      return () => setIsFocused(false)
    }, []),
  )
  const queryClient = useQueryClient()
  const { account, connect, disconnect, signIn, signMessages } = useSeekerWallet()
  const { session, isHydrated, setActiveSession, signOutSession, persistPositionsSnapshot } = useExit0Session()

  const [isAppActive, setIsAppActive] = useState(AppState.currentState === 'active')
  const [busyMessage, setBusyMessage] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [manualRefreshing, setManualRefreshing] = useState(false)
  const [harborsExpanded, setHarborsExpanded] = useState(false)
  const [walletPnl, setWalletPnl] = useState<{
    readonly totalRealizedPnlUsd: number
    readonly totalUnrealizedPnlUsd: number
  } | null>(null)
  const seenAlertsRef = useRef<Map<string, number>>(new Map())

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      setIsAppActive(nextState === 'active')
    })
    return () => sub.remove()
  }, [])

  const shouldPoll = isFocused && isAppActive && Boolean(session?.token && session?.wallet)

  const positionsQuery = useQuery({
    queryKey: ['wallet-positions', session?.wallet],
    enabled: Boolean(session?.token && session?.wallet),
    refetchInterval: (query) => {
      if (!shouldPoll) return false
      const status = query.state.data?.summary?.status
      if (status === 'RED' || status === 'EJECTING') return 3000
      if (status === 'AMBER') return 6000
      return 15000
    },
    queryFn: () => fetchWalletPositions(session!.token, session!.wallet),
  })

  useEffect(() => {
    if (isAppActive && positionsQuery.data?.summary) {
      void syncAndroidWidget(positionsQuery.data.summary, { force: true })
    }
  }, [isAppActive, positionsQuery.data?.summary])

  const skrQuery = useQuery({
    queryKey: ['skr-reverse', session?.wallet],
    enabled: Boolean(session?.wallet),
    staleTime: 60 * 60 * 1000,
    queryFn: () => resolveSkrAddress(session!.wallet),
  })

  const prefetchEjectQuote = useCallback(
    (pos: {
      readonly mint: string
      readonly status?: string
      readonly isDrill?: boolean
      readonly isSimulated?: boolean
    }) => {
      if (!session?.token || !session?.wallet) return
      const isDrill = Boolean(pos.isDrill)
      const isSimulated = Boolean(pos.isSimulated) && !isDrill
      const slippageBps = pos.status === 'Amber' ? 500 : 1500
      void queryClient.prefetchQuery({
        queryKey: ['eject-quote', session.wallet, pos.mint, 'Usdc', slippageBps, isDrill, isSimulated],
        staleTime: 20_000,
        queryFn: () =>
          fetchEjectQuote(session.token, {
            mint: pos.mint,
            target: 'Usdc',
            slippageBps,
            isDrill,
            isSimulated,
            drillMode: isDrill ? 'simulate' : 'mainnet',
          }),
      })
    },
    [queryClient, session],
  )

  useEffect(() => {
    const data = positionsQuery.data
    if (!data || !session?.wallet) return
    persistPositionsSnapshot(session.wallet, data)
    void syncAndroidWidget(data.summary)

    const topRisky = data.positions.find((p) => p.status === 'Red' || p.status === 'Amber')
    if (topRisky) {
      prefetchEjectQuote(topRisky)
    }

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
  }, [positionsQuery.data, persistPositionsSnapshot, prefetchEjectQuote, session?.wallet])

  const activeSiren = positionsQuery.data?.activeSiren ?? null
  const activeSirenKey = activeSiren ? `${activeSiren.mint}:${activeSiren.pushCount}` : null

  useEffect(() => {
    if (!activeSirenKey || !isFocused || !isAppActive) return
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
    const timer = setInterval(() => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)
    }, 1800)
    return () => clearInterval(timer)
  }, [activeSirenKey, isFocused, isAppActive])

  async function finishArmSession(nextSession: Awaited<ReturnType<typeof authenticateWithWallet>>) {
    setBusyMessage('Arming Wallet Shield...')
    const watchRes = await registerWatch(nextSession.token, undefined, true)
    if (watchRes.pnl) {
      setWalletPnl(watchRes.pnl)
    }
    if (watchRes.positionsData) {
      queryClient.setQueryData(['wallet-positions', nextSession.wallet], watchRes.positionsData)
      persistPositionsSnapshot(nextSession.wallet, watchRes.positionsData)
    }
    await syncAndroidWidget(watchRes.summary)
    await setActiveSession(nextSession)
    void tryGetExpoPushToken().then((pushToken) => {
      if (pushToken) {
        void registerWatch(nextSession.token, pushToken).catch(() => undefined)
      }
    })
  }

  async function handleConnectAndArm() {
    setErrorMsg(null)
    setBusyMessage('Connecting & signing in (1 prompt)...')
    try {
      const nextSession = await authenticateWithWallet({
        walletAddress: account?.address.toString(),
        connect,
        signIn,
        signMessages,
      })
      await finishArmSession(nextSession)
    } catch (err) {
      const msg = formatError(err)
      if (!msg.toLowerCase().includes('cancel')) {
        setErrorMsg(msg)
      }
    } finally {
      setBusyMessage(null)
    }
  }

  async function handleVerifyShield() {
    if (!account) return
    setErrorMsg(null)
    setBusyMessage('Verifying wallet ownership...')
    try {
      const nextSession = await authenticateWithWallet({
        walletAddress: account.address.toString(),
        connect,
        signIn,
        signMessages,
      })
      await finishArmSession(nextSession)
    } catch (err) {
      const msg = formatError(err)
      if (!msg.toLowerCase().includes('cancel')) {
        setErrorMsg(msg)
      }
    } finally {
      setBusyMessage(null)
    }
  }

  async function handleLaunchSyntheticDemo() {
    if (!session) return
    setErrorMsg(null)
    setBusyMessage('Loading live CoinGecko Synthetic Demo...')
    try {
      const res = await setPortfolioMode(session.token, { mode: 'synthetic' })
      if (res.positionsData) {
        queryClient.setQueryData(['wallet-positions', session.wallet], res.positionsData)
        persistPositionsSnapshot(session.wallet, res.positionsData)
      } else {
        await queryClient.invalidateQueries({ queryKey: ['wallet-positions', session.wallet] })
      }
      await syncAndroidWidget(res.summary)
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    } catch (err) {
      setErrorMsg(formatError(err))
    } finally {
      setBusyMessage(null)
    }
  }

  async function handleDisconnect() {
    setErrorMsg(null)
    await signOutSession()
    await disconnect()
  }

  async function handleSilenceSiren(siren: ActiveSirenInfo) {
    if (!session) return
    setErrorMsg(null)
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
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

  async function handleManualRefresh() {
    if (!session) return
    setManualRefreshing(true)
    try {
      const watchRes = await registerWatch(session.token)
      if (watchRes.positionsData) {
        queryClient.setQueryData(['wallet-positions', session.wallet], watchRes.positionsData)
        persistPositionsSnapshot(session.wallet, watchRes.positionsData)
      } else {
        await positionsQuery.refetch()
      }
    } catch {
      await positionsQuery.refetch()
    } finally {
      setManualRefreshing(false)
    }
  }

  const handlePositionPress = useCallback(
    (pos: PositionShieldItem) => {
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
            reason: pos.reasons[0] || `Trigger: ${pos.lastTrigger}`,
          },
        })
        return
      }
      router.push({
        pathname: '/scan/[mint]',
        params: { mint: pos.mint, pool: '0', source: 'portfolio' },
      })
    },
    [router],
  )

  const handlePositionPressIn = useCallback(
    (pos: PositionShieldItem) => {
      if (pos.status === 'Red' || pos.status === 'Amber' || pos.status === 'Ejecting') {
        prefetchEjectQuote(pos)
      }
    },
    [prefetchEjectQuote],
  )

  const summary = positionsQuery.data?.summary
  const activeMode: PortfolioMode = positionsQuery.data?.portfolioMode ?? 'live'
  const shadowAddr = positionsQuery.data?.shadowWallet ?? null
  const heroPalette = STATUS_PALETTE[summary?.status ?? 'GREEN'] ?? STATUS_PALETTE.GREEN
  const safeHarbors = positionsQuery.data?.safeHarbors ?? []
  const safeHarborTotal = safeHarbors.reduce((acc, h) => acc + h.value_usd, 0)
  const pnlNegative = (summary?.pnl24hUsd ?? '').startsWith('-')
  const modeBadgeLabel = activeMode === 'synthetic' ? 'SYNTHETIC' : activeMode === 'shadow' ? 'SHADOW' : 'LIVE'
  const modeDotColor = activeMode === 'live' ? Theme.status.safe : Theme.accent.lime

  return (
    <SafeAreaView style={styles.screen} edges={['top']}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={
          <RefreshControl
            refreshing={manualRefreshing}
            onRefresh={() => void handleManualRefresh()}
            tintColor={Theme.accent.lime}
          />
        }
      >
        <View style={styles.topBar}>
          <View style={styles.brandRow}>
            <Text style={styles.brand}>EXIT0</Text>
            {session ? (
              session.seekerVerified ? (
                <Pressable style={styles.seekerPill} onPress={() => router.push('/(tabs)/sandbox')}>
                  <Text style={styles.seekerPillText}>SEEKER SGT • 20×</Text>
                </Pressable>
              ) : (
                <Pressable style={styles.stdTierPill} onPress={() => router.push('/(tabs)/sandbox')}>
                  <Text style={styles.stdTierPillText}>STD {session.watchCap}× • SGT 20×</Text>
                </Pressable>
              )
            ) : null}
          </View>
          {session ? (
            <Pressable testID="header-mode-pill" style={styles.modeChip} onPress={() => router.push('/(tabs)/sandbox')}>
              <View style={[styles.modeDot, { backgroundColor: modeDotColor }]} />
              <Text style={styles.modeChipText}>{modeBadgeLabel}</Text>
              <ChevronDownGlyph color={Theme.text.secondary} size={11} />
            </Pressable>
          ) : null}
        </View>

        {errorMsg ? (
          <View style={styles.errorBanner}>
            <Text style={styles.errorBannerText}>{errorMsg}</Text>
            <Pressable onPress={() => setErrorMsg(null)} hitSlop={8}>
              <Text style={styles.dismissText}>✕</Text>
            </Pressable>
          </View>
        ) : null}

        {!isHydrated ? (
          <View style={{ gap: 12 }}>
            <HeroSkeleton />
            <PositionRowSkeleton />
            <PositionRowSkeleton />
          </View>
        ) : !account ? (
          <View style={styles.onboardCard}>
            <View style={styles.statusTag}>
              <View style={[styles.modeDot, { backgroundColor: Theme.accent.lime }]} />
              <Text style={styles.statusTagText}>SOLANA MOBILE WALLET SHIELD</Text>
            </View>
            <Text style={styles.onboardTitle}>1-Swipe Escape From Rug Pulls</Text>
            <Text style={styles.onboardBody}>
              Monitors long-tail holdings for LP drains, insider dumps, and Token-2022 traps — with pre-quoted emergency
              Slide-to-Eject into USDC, USDY, or Gold.
            </Text>
            <SeekerConnectButton onPress={() => void handleConnectAndArm()} style={{ height: 56 }} theme="dark" />
            {busyMessage ? (
              <View style={styles.inlineBusy}>
                <ActivityIndicator color={Theme.accent.lime} size="small" />
                <Text style={styles.onboardBody}>{busyMessage}</Text>
              </View>
            ) : (
              <Text style={styles.onboardFoot}>
                1-tap Sign-In With Solana (zero gas) • Verifies Seeker Genesis Token &amp; .skr identity
              </Text>
            )}
          </View>
        ) : !session ? (
          <View style={styles.onboardCard}>
            <Text style={styles.onboardTitle}>Arm Your Wallet Shield</Text>
            <Text style={styles.monoAddr}>{ellipsify(account.address.toString(), 8)}</Text>
            <Text style={styles.onboardBody}>
              Sign a single-use SIWS verification message (zero gas, zero spend) to activate real-time monitoring and
              check Seeker Genesis Token tier.
            </Text>
            <Pressable
              testID="verify-wallet-shield-btn"
              style={[styles.limeBtn, Boolean(busyMessage) && styles.btnDisabled]}
              onPress={() => void handleVerifyShield()}
              disabled={Boolean(busyMessage)}
            >
              {busyMessage ? (
                <View style={styles.inlineBusy}>
                  <ActivityIndicator color={Theme.text.inverse} size="small" />
                  <Text style={styles.limeBtnText}>{busyMessage}</Text>
                </View>
              ) : (
                <Text style={styles.limeBtnText}>VERIFY &amp; ARM WALLET SHIELD</Text>
              )}
            </Pressable>
            <Pressable style={styles.subtleBtn} onPress={() => void handleDisconnect()}>
              <Text style={styles.subtleBtnText}>Disconnect Wallet</Text>
            </Pressable>
          </View>
        ) : (
          <>
            {activeSiren ? (
              <View testID="red-siren-banner" style={styles.sirenCard}>
                <View style={styles.sirenHeader}>
                  <View style={[styles.modeDot, { backgroundColor: Theme.status.redBright }]} />
                  <Text style={styles.sirenTitle}>RED SIREN ACTIVE — {activeSiren.symbol}</Text>
                </View>
                <Text style={styles.sirenReason}>{activeSiren.reason}</Text>
                <View style={styles.sirenActions}>
                  <Pressable
                    testID="siren-eject-btn"
                    style={styles.sirenEjectBtn}
                    onPressIn={() =>
                      prefetchEjectQuote({
                        mint: activeSiren.mint,
                        status: 'Red',
                        isDrill: activeSiren.isDrill,
                        isSimulated: activeSiren.isSimulated,
                      })
                    }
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
                          reason: activeSiren.reason,
                        },
                      })
                    }
                  >
                    <Text style={styles.sirenEjectText}>EJECT {activeSiren.symbol} NOW →</Text>
                  </Pressable>
                  <Pressable
                    testID="siren-silence-btn"
                    style={styles.sirenSilenceBtn}
                    onPress={() => void handleSilenceSiren(activeSiren)}
                  >
                    <Text style={styles.sirenSilenceText}>SILENCE</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}

            {positionsQuery.isLoading && !positionsQuery.data ? (
              <View style={{ gap: 12 }}>
                <HeroSkeleton />
                <PositionRowSkeleton />
                <PositionRowSkeleton />
              </View>
            ) : (
              <>
                <View style={[styles.heroCard, { borderColor: heroPalette.border }]}>
                  <View style={styles.rowBetween}>
                    <View style={[styles.statusPill, { backgroundColor: heroPalette.bg }]}>
                      <View style={[styles.modeDot, { backgroundColor: heroPalette.dot }]} />
                      <Text style={[styles.statusPillText, { color: heroPalette.text }]}>
                        SHIELD {summary?.status ?? 'GREEN'}
                      </Text>
                    </View>
                    <Text style={styles.monoSmall} numberOfLines={1}>
                      {activeMode === 'shadow' && shadowAddr
                        ? `Mirror ${ellipsify(shadowAddr, 4)}`
                        : skrQuery.data?.domain
                          ? `${skrQuery.data.domain} • ${ellipsify(session.wallet, 4)}`
                          : ellipsify(session.wallet, 5)}
                    </Text>
                  </View>

                  <Text style={styles.heroValue}>${formatUsd(summary?.totalValueUsd ?? 0)}</Text>
                  <View style={styles.heroDeltaRow}>
                    <Text style={[styles.heroPnl, { color: pnlNegative ? Theme.status.red : Theme.status.safe }]}>
                      {summary?.pnl24hUsd ?? '+$0.00 (24h)'}
                    </Text>
                    <Text style={styles.heroWatchMeta}>
                      • {positionsQuery.data?.positions.filter((p) => !p.isDrill).length ?? 0}/{session.watchCap}{' '}
                      monitored
                    </Text>
                  </View>
                  {activeMode === 'live' &&
                  walletPnl &&
                  (Math.abs(walletPnl.totalRealizedPnlUsd) >= 0.01 ||
                    Math.abs(walletPnl.totalUnrealizedPnlUsd) >= 0.01) ? (
                    <Text style={styles.heroPnlSub}>
                      CoinGecko PnL: Realized {walletPnl.totalRealizedPnlUsd >= 0 ? '+' : '-'}$
                      {formatUsd(Math.abs(walletPnl.totalRealizedPnlUsd))} • Unrealized{' '}
                      {walletPnl.totalUnrealizedPnlUsd >= 0 ? '+' : '-'}$
                      {formatUsd(Math.abs(walletPnl.totalUnrealizedPnlUsd))}
                    </Text>
                  ) : null}

                  {activeMode !== 'live' ? (
                    <Pressable style={styles.simStrip} onPress={() => router.push('/(tabs)/sandbox')}>
                      <Text style={styles.simStripText}>
                        {activeMode === 'synthetic'
                          ? 'Synthetic Demo • Live prices & quotes (0 SOL spent)'
                          : `Shadow Mirror (${ellipsify(shadowAddr ?? '', 5)}) • Simulated eject`}
                      </Text>
                      <ChevronRightGlyph color={Theme.accent.lime} size={12} />
                    </Pressable>
                  ) : null}
                </View>

                <View style={styles.sectionHeader}>
                  <Text style={styles.sectionTitle}>Monitored Positions</Text>
                  <Text style={styles.sectionMeta}>
                    {summary?.status === 'RED' ? 'Live 3s' : summary?.status === 'AMBER' ? 'Live 6s' : 'Calm 15s'}
                  </Text>
                </View>

                {(positionsQuery.data?.positions.length ?? 0) === 0 ? (
                  <View style={styles.emptyCard}>
                    <Text style={styles.emptyTitle}>All Clear — No High-Risk Positions</Text>
                    <Text style={styles.emptyBody}>
                      No risky long-tail tokens ≥ $0.10 detected. Blue-chips (SOL, USDC, LSTs) are allowlisted. Launch a
                      live CoinGecko-priced Synthetic Demo in 1 tap — zero SOL spent.
                    </Text>
                    <Pressable
                      testID="empty-launch-synthetic-btn"
                      style={[styles.limeBtn, Boolean(busyMessage) && styles.btnDisabled]}
                      onPress={() => void handleLaunchSyntheticDemo()}
                      disabled={Boolean(busyMessage)}
                    >
                      {busyMessage ? (
                        <View style={styles.inlineBusy}>
                          <ActivityIndicator color={Theme.text.inverse} size="small" />
                          <Text style={styles.limeBtnText}>{busyMessage}</Text>
                        </View>
                      ) : (
                        <Text style={styles.limeBtnText}>LAUNCH LIVE SYNTHETIC DEMO</Text>
                      )}
                    </Pressable>
                    <Pressable style={styles.emptyCta} onPress={() => router.push('/(tabs)/sandbox')}>
                      <Text style={styles.emptyCtaText}>Shadow Watch (.skr) &amp; Fire Drill →</Text>
                    </Pressable>
                  </View>
                ) : (
                  <View style={{ gap: 10 }}>
                    {positionsQuery.data?.positions.map((pos) => (
                      <PositionRow
                        key={`${pos.isDrill ? 'drill' : (pos.simMode ?? 'real')}:${pos.mint}:${pos.epoch}`}
                        pos={pos}
                        onPress={handlePositionPress}
                        onPressIn={handlePositionPressIn}
                      />
                    ))}
                  </View>
                )}

                {safeHarbors.length > 0 ? (
                  <View style={styles.harborCard}>
                    <Pressable style={styles.harborHeader} onPress={() => setHarborsExpanded((prev) => !prev)}>
                      <View>
                        <Text style={styles.harborTitle}>Allowlisted Safe Harbors</Text>
                        <Text style={styles.harborSub}>
                          {safeHarbors.length} {safeHarbors.length === 1 ? 'asset' : 'assets'} • $
                          {formatUsd(safeHarborTotal)}
                        </Text>
                      </View>
                      <ChevronDownGlyph color={Theme.text.secondary} size={14} rotated={harborsExpanded} />
                    </Pressable>
                    {harborsExpanded ? (
                      <View style={styles.harborList}>
                        {safeHarbors.map((h) => (
                          <View key={h.mint} style={styles.harborRow}>
                            <TokenAvatar mint={h.mint} symbol={h.symbol} imageUrl={h.image_url} size={30} />
                            <Text style={styles.harborSymbol}>{h.symbol}</Text>
                            <Text style={styles.harborVal}>
                              {formatUiAmount(h.balance_ui)} • ${formatUsd(h.value_usd)}
                            </Text>
                          </View>
                        ))}
                      </View>
                    ) : null}
                  </View>
                ) : null}
              </>
            )}
          </>
        )}

        <CoinGeckoAttribution />
      </ScrollView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Theme.bg.canvas },
  scroll: { padding: 16, gap: 14, paddingBottom: 36 },
  topBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: 40,
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  brand: { fontSize: 22, fontWeight: '900', color: Theme.text.primary, letterSpacing: 1.6 },
  seekerPill: {
    backgroundColor: Theme.accent.limeSoft,
    borderColor: Theme.accent.limeBorder,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: Theme.radius.pill,
  },
  seekerPillText: { color: Theme.accent.lime, fontSize: 10, fontWeight: '800', letterSpacing: 0.6 },
  stdTierPill: {
    backgroundColor: Theme.bg.elevated,
    borderColor: Theme.border.hairline,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: Theme.radius.pill,
  },
  stdTierPillText: { color: Theme.text.secondary, fontSize: 10, fontWeight: '700', letterSpacing: 0.4 },
  onboardFoot: { fontSize: 11, color: Theme.text.muted, textAlign: 'center', lineHeight: 16 },
  heroPnlSub: { fontSize: 11, color: Theme.text.secondary, ...TABULAR_NUMS },
  posMetaChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 4 },
  metaPill: {
    backgroundColor: Theme.bg.elevated,
    borderColor: Theme.border.hairline,
    borderWidth: 1,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
  },
  metaPillWarn: {
    backgroundColor: Theme.status.amberSoft,
    borderColor: Theme.status.amberBorder,
  },
  metaPillText: { color: Theme.text.secondary, fontSize: 10, fontWeight: '700', ...TABULAR_NUMS },
  metaPillWarnText: { color: Theme.status.amber },
  modeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: Theme.bg.elevated,
    borderColor: Theme.border.hairline,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: Theme.radius.pill,
    minHeight: 36,
  },
  modeDot: { width: 7, height: 7, borderRadius: 4 },
  modeChipText: { color: Theme.text.primary, fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },
  onboardCard: {
    backgroundColor: Theme.bg.surface,
    borderRadius: Theme.radius.xl,
    padding: 20,
    borderWidth: 1,
    borderColor: Theme.border.hairline,
    gap: 14,
  },
  statusTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'flex-start',
    backgroundColor: Theme.bg.elevated,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: Theme.radius.pill,
  },
  statusTagText: { color: Theme.text.secondary, fontSize: 10, fontWeight: '800', letterSpacing: 0.8 },
  onboardTitle: { fontSize: 22, fontWeight: '800', color: Theme.text.primary, letterSpacing: -0.3 },
  onboardBody: { fontSize: 14, color: Theme.text.secondary, lineHeight: 20 },
  monoAddr: { fontFamily: MONO_FONT, fontSize: 13, color: Theme.accent.lime, fontWeight: '600' },
  monoSmall: { fontFamily: MONO_FONT, fontSize: 11, color: Theme.text.secondary },
  limeBtn: {
    height: 54,
    borderRadius: Theme.radius.md,
    backgroundColor: Theme.accent.lime,
    alignItems: 'center',
    justifyContent: 'center',
  },
  limeBtnText: { color: Theme.text.inverse, fontSize: 14, fontWeight: '900', letterSpacing: 0.4 },
  inlineBusy: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  btnDisabled: { opacity: 0.65 },
  subtleBtn: { paddingVertical: 10, alignItems: 'center' },
  subtleBtnText: { color: Theme.text.secondary, fontSize: 13, fontWeight: '600' },
  sirenCard: {
    backgroundColor: Theme.status.redDeep,
    borderColor: Theme.status.red,
    borderWidth: 1.5,
    borderRadius: Theme.radius.xl,
    padding: 16,
    gap: 10,
  },
  sirenHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sirenTitle: { color: '#FEE2E2', fontSize: 14, fontWeight: '900', letterSpacing: 0.6 },
  sirenReason: { color: '#FCA5A5', fontSize: 13, lineHeight: 18 },
  sirenActions: { flexDirection: 'row', gap: 10, marginTop: 2 },
  sirenEjectBtn: {
    flex: 1,
    height: 46,
    backgroundColor: Theme.status.red,
    borderRadius: Theme.radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sirenEjectText: { color: '#FFFFFF', fontSize: 13, fontWeight: '900', letterSpacing: 0.4 },
  sirenSilenceBtn: {
    height: 46,
    paddingHorizontal: 14,
    backgroundColor: Theme.bg.elevated,
    borderColor: Theme.border.active,
    borderWidth: 1,
    borderRadius: Theme.radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sirenSilenceText: { color: Theme.text.primary, fontSize: 12, fontWeight: '800' },
  heroCard: {
    backgroundColor: Theme.bg.surface,
    borderRadius: Theme.radius.xl,
    padding: 18,
    borderWidth: 1,
    gap: 8,
  },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: Theme.radius.pill,
  },
  statusPillText: { fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },
  heroValue: {
    fontSize: 36,
    fontWeight: '800',
    color: Theme.text.primary,
    letterSpacing: -0.8,
    marginTop: 4,
    ...TABULAR_NUMS,
  },
  heroDeltaRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  heroPnl: { fontSize: 14, fontWeight: '700', ...TABULAR_NUMS },
  heroWatchMeta: { fontSize: 12, color: Theme.text.secondary, ...TABULAR_NUMS },
  simStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: Theme.radius.sm,
    backgroundColor: Theme.accent.limeSoft,
    borderWidth: 1,
    borderColor: Theme.accent.limeBorder,
  },
  simStripText: { color: Theme.accent.lime, fontSize: 12, fontWeight: '700', flex: 1 },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 4,
  },
  sectionTitle: { fontSize: 15, fontWeight: '700', color: Theme.text.primary },
  sectionMeta: { fontSize: 11, color: Theme.text.muted, fontWeight: '600', ...TABULAR_NUMS },
  posCard: {
    backgroundColor: Theme.bg.surface,
    borderRadius: Theme.radius.lg,
    padding: 14,
    borderWidth: 1,
    borderColor: Theme.border.hairline,
    gap: 10,
  },
  rowPressed: { opacity: 0.88, transform: [{ translateY: 1 }] },
  posMainRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  posMid: { flex: 1, gap: 2 },
  posTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  posSymbol: { fontSize: 16, fontWeight: '800', color: Theme.text.primary },
  microTag: {
    backgroundColor: Theme.bg.elevated,
    borderColor: Theme.border.hairline,
    borderWidth: 1,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 5,
  },
  microTagText: { color: Theme.text.secondary, fontSize: 9, fontWeight: '800', letterSpacing: 0.4 },
  posBalance: { fontSize: 12, color: Theme.text.secondary, ...TABULAR_NUMS },
  posRight: { alignItems: 'flex-end', gap: 4 },
  posValue: { fontSize: 15, fontWeight: '800', color: Theme.text.primary, ...TABULAR_NUMS },
  posRightMeta: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  posDelta: { fontSize: 12, fontWeight: '700', ...TABULAR_NUMS },
  miniPill: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 },
  miniPillText: { fontSize: 10, fontWeight: '800', letterSpacing: 0.4 },
  posAlertFooter: {
    borderTopWidth: 1,
    borderTopColor: Theme.border.subtle,
    paddingTop: 8,
    gap: 6,
  },
  posReason: { fontSize: 12, color: '#FCA5A5', lineHeight: 17 },
  ejectHintRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  posCta: { fontSize: 12, fontWeight: '800' },
  emptyCard: {
    backgroundColor: Theme.bg.surface,
    borderRadius: Theme.radius.lg,
    padding: 18,
    borderWidth: 1,
    borderColor: Theme.border.hairline,
    gap: 10,
  },
  emptyTitle: { fontSize: 15, fontWeight: '800', color: Theme.text.primary },
  emptyBody: { fontSize: 13, color: Theme.text.secondary, lineHeight: 19 },
  emptyCta: {
    marginTop: 4,
    height: 44,
    borderRadius: Theme.radius.md,
    backgroundColor: Theme.bg.elevated,
    borderWidth: 1,
    borderColor: Theme.border.active,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyCtaText: { color: Theme.accent.lime, fontSize: 13, fontWeight: '800' },
  harborCard: {
    backgroundColor: Theme.bg.surface,
    borderRadius: Theme.radius.lg,
    borderWidth: 1,
    borderColor: Theme.border.hairline,
    overflow: 'hidden',
  },
  harborHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 14,
    minHeight: 54,
  },
  harborTitle: { fontSize: 14, fontWeight: '700', color: Theme.text.primary },
  harborSub: { fontSize: 12, color: Theme.text.secondary, marginTop: 2, ...TABULAR_NUMS },
  harborList: {
    borderTopWidth: 1,
    borderTopColor: Theme.border.subtle,
    paddingHorizontal: 14,
    paddingBottom: 10,
  },
  harborRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: Theme.border.subtle,
  },
  harborSymbol: { flex: 1, color: Theme.text.primary, fontSize: 13, fontWeight: '700' },
  harborVal: { color: Theme.text.secondary, fontSize: 13, fontWeight: '600', ...TABULAR_NUMS },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: Theme.status.redDeep,
    borderColor: Theme.status.redBorder,
    borderWidth: 1,
    padding: 12,
    borderRadius: Theme.radius.md,
  },
  errorBannerText: { color: '#FECACA', fontSize: 13, flex: 1 },
  dismissText: { color: '#FECACA', fontSize: 15, fontWeight: '800', paddingHorizontal: 4 },
  footer: { alignItems: 'center', marginTop: 8, gap: 3 },
  attribution: { color: Theme.text.secondary, fontSize: 11, fontWeight: '600' },
  disclaimer: { color: Theme.text.muted, fontSize: 10, textAlign: 'center' },
})
