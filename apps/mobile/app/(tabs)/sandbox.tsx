import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as Haptics from 'expo-haptics'
import { useRouter } from 'expo-router'
import React, { useEffect, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { CoinGeckoAttribution } from '@/components/coingecko-attribution'
import { QrScannerModal } from '@/components/qr-scanner-modal'
import { useSeekerWallet } from '@/components/seeker-wallet-provider'
import { useExit0Session } from '@/components/session-provider'
import { TokenAvatar } from '@/components/token-avatar'
import { MONO_FONT, Theme } from '@/constants/theme'
import {
  fetchWalletPositions,
  resetFireDrill,
  resolveSkrAddress,
  resolveSkrDomain,
  setPortfolioMode,
  simulatePositionThreat,
  triggerFireDrill,
  type PortfolioMode,
  type PositionShieldItem,
} from '@/lib/api'
import { fireLocalThreatNotification, scheduleLockscreenAlarmTest } from '@/lib/notifications'
import { syncAndroidWidget } from '@/lib/widget-sync'
import { ellipsify } from '@/utils/ellipsify'
import { formatError } from '@/utils/format-error'

const SHADOW_WHALE_PRESET = '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9'
const BASE58_PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

export default function SandboxTabScreen() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const { disconnect } = useSeekerWallet()
  const { session, signOutSession, persistPositionsSnapshot } = useExit0Session()

  const [busyMessage, setBusyMessage] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [shadowInput, setShadowInput] = useState('')
  const [shadowError, setShadowError] = useState<string | null>(null)
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null)
  const [qrVisible, setQrVisible] = useState(false)

  useEffect(() => {
    if (!noticeMsg) return
    const timer = setTimeout(() => setNoticeMsg(null), 7000)
    return () => clearTimeout(timer)
  }, [noticeMsg])

  const positionsQuery = useQuery({
    queryKey: ['wallet-positions', session?.wallet],
    enabled: Boolean(session?.token && session?.wallet),
    queryFn: () => fetchWalletPositions(session!.token, session!.wallet),
  })

  const skrQuery = useQuery({
    queryKey: ['skr-reverse', session?.wallet],
    enabled: Boolean(session?.wallet),
    staleTime: 60 * 60 * 1000,
    queryFn: () => resolveSkrAddress(session!.wallet),
  })

  const activeMode: PortfolioMode = positionsQuery.data?.portfolioMode ?? 'live'
  const shadowAddr = positionsQuery.data?.shadowWallet ?? null
  const hasActiveDrill = Boolean(positionsQuery.data?.positions.some((p) => p.isDrill))
  const greenSimPositions = (positionsQuery.data?.positions ?? []).filter(
    (p) => p.isSimulated && !p.isDrill && p.status === 'Green',
  )

  async function handleSwitchMode(mode: PortfolioMode, shadowWallet?: string) {
    if (!session) return
    setErrorMsg(null)
    setShadowError(null)
    let resolvedLabel: string | null = null
    if (mode === 'shadow') {
      const trimmed = (shadowWallet ?? '').trim()
      if (trimmed.toLowerCase().endsWith('.skr') || trimmed.includes('.')) {
        setBusyMessage(`Resolving ${trimmed}...`)
        try {
          const resolved = await resolveSkrDomain(trimmed)
          shadowWallet = resolved.address
          resolvedLabel = `${resolved.domain} (${ellipsify(resolved.address, 4)})`
        } catch (err) {
          setBusyMessage(null)
          setShadowError(formatError(err))
          return
        }
      } else if (!BASE58_PUBKEY_RE.test(trimmed)) {
        setShadowError('Enter a .skr domain (e.g. alice.skr) or valid Solana base58 wallet address.')
        return
      } else {
        shadowWallet = trimmed
      }
    }

    setBusyMessage(
      mode === 'synthetic'
        ? 'Loading Synthetic Demo Portfolio...'
        : mode === 'shadow'
          ? `Mirroring ${resolvedLabel ?? 'Shadow Wallet'}...`
          : 'Switching to Live Wallet ($0.10+)...',
    )
    try {
      const res = await setPortfolioMode(session.token, { mode, shadowWallet })
      if (res.positionsData) {
        queryClient.setQueryData(['wallet-positions', session.wallet], res.positionsData)
        persistPositionsSnapshot(session.wallet, res.positionsData)
      } else {
        await queryClient.invalidateQueries({ queryKey: ['wallet-positions', session.wallet] })
      }
      await syncAndroidWidget(res.summary)
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      if (mode === 'synthetic' || mode === 'shadow') {
        router.replace('/')
        return
      }
      setNoticeMsg('Live Wallet monitoring active ($0.10+ holdings).')
    } catch (err) {
      const msg = formatError(err)
      if (mode === 'shadow') setShadowError(msg)
      else setErrorMsg(msg)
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
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)
      setNoticeMsg(`${pos.symbol} escalated to RED SIREN — open Shield tab or eject now.`)
    } catch (err) {
      setErrorMsg(formatError(err))
    } finally {
      setBusyMessage(null)
    }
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
        symbol: 'BONK',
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
      setNoticeMsg('Fire Drill cleared.')
    } catch (err) {
      setErrorMsg(formatError(err))
    } finally {
      setBusyMessage(null)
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

  async function handleDisconnect() {
    await signOutSession()
    await disconnect()
    router.replace('/')
  }

  return (
    <SafeAreaView style={styles.screen} edges={['top']}>
      {busyMessage || noticeMsg ? (
        <View style={styles.stickyToastWrap}>
          {busyMessage ? (
            <View style={styles.toastInfo}>
              <ActivityIndicator color={Theme.accent.lime} size="small" />
              <Text style={styles.toastInfoText}>{busyMessage}</Text>
            </View>
          ) : null}
          {noticeMsg ? (
            <View style={styles.toastInfo}>
              <Text style={styles.toastInfoText}>{noticeMsg}</Text>
              <Pressable testID="dismiss-notice-btn" onPress={() => setNoticeMsg(null)} hitSlop={8}>
                <Text style={styles.dismissText}>✕</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      ) : null}
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <Text style={styles.title}>Sandbox &amp; Drills</Text>
          <Text style={styles.subtitle}>Zero-spend testing modes, Shadow Watch, Fire Drills, and Siren Alarm</Text>
        </View>

        {errorMsg ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{errorMsg}</Text>
          </View>
        ) : null}

        {!session ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Wallet Required</Text>
            <Text style={styles.cardBody}>
              Connect and verify your wallet on the Shield tab to unlock Synthetic Demo, Shadow Watch, and Fire Drills.
            </Text>
            <Pressable style={styles.limeBtn} onPress={() => router.replace('/')}>
              <Text style={styles.limeBtnText}>Go to Shield Tab</Text>
            </Pressable>
          </View>
        ) : (
          <>
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Portfolio Mode</Text>
              <Text style={styles.cardBody}>
                Switch between your live wallet ($0.10+), Synthetic Demo (live CoinGecko-priced basket), or Shadow
                Watch.
              </Text>
              <View style={styles.modeRow}>
                <Pressable
                  testID="mode-live-btn"
                  style={[styles.modePill, activeMode === 'live' && styles.modePillActive]}
                  onPress={() => void handleSwitchMode('live')}
                  disabled={Boolean(busyMessage)}
                >
                  <Text style={[styles.modePillText, activeMode === 'live' && styles.modePillTextActive]}>
                    LIVE ($0.10+)
                  </Text>
                </Pressable>
                <Pressable
                  testID="mode-synthetic-btn"
                  style={[styles.modePill, activeMode === 'synthetic' && styles.modePillActive]}
                  onPress={() => void handleSwitchMode('synthetic')}
                  disabled={Boolean(busyMessage)}
                >
                  <Text style={[styles.modePillText, activeMode === 'synthetic' && styles.modePillTextActive]}>
                    SYNTHETIC
                  </Text>
                </Pressable>
              </View>
              {activeMode === 'synthetic' ? (
                <Pressable
                  testID="reset-synthetic-btn"
                  style={styles.secondaryBtn}
                  onPress={() => void handleSwitchMode('synthetic')}
                  disabled={Boolean(busyMessage)}
                >
                  <Text style={styles.secondaryBtnText}>Reset Synthetic Demo Positions</Text>
                </Pressable>
              ) : null}
            </View>

            <View style={styles.card}>
              <View style={styles.rowBetween}>
                <Text style={styles.cardTitle}>Shadow Watch Wallet</Text>
                {activeMode === 'shadow' && shadowAddr ? (
                  <View style={styles.activeTag}>
                    <Text style={styles.activeTagText}>ACTIVE</Text>
                  </View>
                ) : null}
              </View>
              <Text style={styles.cardBody}>
                Mirror any Solana wallet or .skr domain with live CoinGecko prices, Token-2022 audits, and simulated
                eject.
              </Text>
              <View style={styles.shadowInputRow}>
                <TextInput
                  testID="shadow-wallet-input"
                  style={[styles.input, { flex: 1 }]}
                  placeholder="Enter alice.skr or base58 wallet..."
                  placeholderTextColor={Theme.text.muted}
                  value={shadowInput}
                  onChangeText={(txt) => {
                    setShadowInput(txt)
                    if (shadowError) setShadowError(null)
                  }}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <Pressable testID="shadow-qr-btn" style={styles.qrBtn} onPress={() => setQrVisible(true)}>
                  <Text style={styles.qrBtnText}>QR</Text>
                </Pressable>
              </View>
              {shadowError ? (
                <View testID="shadow-error-banner" style={styles.errorBox}>
                  <Text style={styles.errorText}>{shadowError}</Text>
                </View>
              ) : null}
              <View style={styles.actionRow}>
                <Pressable
                  testID="shadow-load-btn"
                  style={[styles.limeBtn, { flex: 1 }, (!shadowInput.trim() || Boolean(busyMessage)) && styles.btnDim]}
                  onPress={() => void handleSwitchMode('shadow', shadowInput)}
                  disabled={Boolean(busyMessage) || !shadowInput.trim()}
                >
                  <Text style={styles.limeBtnText}>LOAD SHADOW</Text>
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
                  <Text style={styles.secondaryBtnText}>Active Whale</Text>
                </Pressable>
              </View>
            </View>

            {greenSimPositions.length > 0 ? (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>Simulate Threat Escalation</Text>
                <Text style={styles.cardBody}>
                  Trigger a simulated RED LP-drain siren on any GREEN simulated holding.
                </Text>
                {greenSimPositions.map((pos) => (
                  <View key={pos.mint} style={styles.simPosRow}>
                    <TokenAvatar mint={pos.mint} symbol={pos.symbol} imageUrl={pos.imageUrl} size={32} />
                    <Text style={styles.simPosSym}>{pos.symbol}</Text>
                    <Pressable
                      style={styles.redChipBtn}
                      onPress={() => void handleSimulateThreat(pos)}
                      disabled={Boolean(busyMessage)}
                    >
                      <Text style={styles.redChipText}>Simulate RED →</Text>
                    </Pressable>
                  </View>
                ))}
              </View>
            ) : null}

            <View style={styles.card}>
              <Text style={styles.cardTitle}>Emergency Drills &amp; Siren Test</Text>
              <Text style={styles.cardBody}>
                Practice 1-swipe emergency ejects (1M BONK → Safe Harbor) and verify lockscreen siren audio delivery.
              </Text>
              <View style={styles.actionRow}>
                <Pressable
                  testID="run-fire-drill-btn"
                  style={[styles.dangerBtn, { flex: 1 }]}
                  onPress={() => void handleFireDrill()}
                  disabled={Boolean(busyMessage)}
                >
                  <Text style={styles.dangerBtnText}>RUN FIRE DRILL</Text>
                </Pressable>
                {hasActiveDrill ? (
                  <Pressable
                    testID="reset-fire-drill-btn"
                    style={styles.secondaryBtnInline}
                    onPress={() => void handleResetDrill()}
                    disabled={Boolean(busyMessage)}
                  >
                    <Text style={styles.secondaryBtnText}>Reset Drill</Text>
                  </Pressable>
                ) : null}
              </View>
              <Pressable
                testID="test-lockscreen-alarm-btn"
                style={styles.secondaryBtn}
                onPress={() => void handleTestLockscreenAlarm()}
                disabled={Boolean(busyMessage)}
              >
                <Text style={styles.secondaryBtnText}>TEST 5s LOCKSCREEN SIREN ALARM</Text>
              </Pressable>
            </View>

            <View style={styles.card}>
              <Text style={styles.cardTitle}>Android 4×2 Home-Screen Widget</Text>
              <Text style={styles.cardBody}>
                Long-press your Android home screen → Widgets → Exit0 Wallet Shield. Updates live threat status, 24h
                PnL, and 1-tap Eject deep-link directly from your home screen.
              </Text>
            </View>

            <View style={styles.card}>
              <Text style={styles.cardTitle}>Seeker Identity &amp; Session</Text>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>Connected Wallet</Text>
                <Text style={styles.monoVal}>
                  {skrQuery.data?.domain
                    ? `${skrQuery.data.domain} • ${ellipsify(session.wallet, 4)}`
                    : ellipsify(session.wallet, 6)}
                </Text>
              </View>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>Seeker Genesis Token</Text>
                <Text style={[styles.kvVal, session.seekerVerified && { color: Theme.accent.lime }]}>
                  {session.seekerVerified ? 'Verified Seeker (20 cap)' : `Standard (${session.watchCap} cap)`}
                </Text>
              </View>
              {session.sgtMints.length > 0 ? (
                <View style={styles.rowBetween}>
                  <Text style={styles.kvKey}>SGT Mint</Text>
                  <Text style={styles.monoVal}>{ellipsify(session.sgtMints[0]!, 6)}</Text>
                </View>
              ) : (
                <Text style={styles.cardBody}>
                  Hold a Seeker Genesis Token (SGT) on mainnet to automatically unlock 4× Shield capacity (20 monitored
                  tokens vs 5 standard).
                </Text>
              )}
              <Pressable style={styles.disconnectBtn} onPress={() => void handleDisconnect()}>
                <Text style={styles.disconnectBtnText}>Disconnect Wallet</Text>
              </Pressable>
            </View>
          </>
        )}

        <CoinGeckoAttribution />
      </ScrollView>
      <QrScannerModal
        visible={qrVisible}
        title="Scan Wallet QR"
        hint="Point camera at a Solana wallet or .skr QR code"
        onClose={() => setQrVisible(false)}
        onScanned={(rawValue) => {
          const clean =
            rawValue
              .replace(/^solana:/i, '')
              .split('?')[0]
              ?.trim() || rawValue.trim()
          setShadowInput(clean)
          void handleSwitchMode('shadow', clean)
        }}
      />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Theme.bg.canvas },
  scroll: { padding: 16, gap: 14, paddingBottom: 36 },
  header: { gap: 4 },
  title: { fontSize: 24, fontWeight: '800', color: Theme.text.primary, letterSpacing: -0.4 },
  subtitle: { fontSize: 13, color: Theme.text.secondary },
  card: {
    backgroundColor: Theme.bg.surface,
    borderRadius: Theme.radius.xl,
    padding: 16,
    borderWidth: 1,
    borderColor: Theme.border.hairline,
    gap: 11,
  },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  cardTitle: { fontSize: 15, fontWeight: '800', color: Theme.text.primary },
  cardBody: { fontSize: 13, color: Theme.text.secondary, lineHeight: 19 },
  modeRow: { flexDirection: 'row', gap: 10 },
  modePill: {
    flex: 1,
    height: 44,
    borderRadius: Theme.radius.md,
    backgroundColor: Theme.bg.elevated,
    borderWidth: 1,
    borderColor: Theme.border.hairline,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modePillActive: {
    backgroundColor: Theme.accent.limeSoft,
    borderColor: Theme.accent.limeBorder,
  },
  modePillText: { color: Theme.text.secondary, fontSize: 12, fontWeight: '800', letterSpacing: 0.4 },
  modePillTextActive: { color: Theme.accent.lime },
  activeTag: {
    backgroundColor: Theme.accent.limeSoft,
    borderColor: Theme.accent.limeBorder,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: Theme.radius.pill,
  },
  activeTagText: { color: Theme.accent.lime, fontSize: 10, fontWeight: '800' },
  shadowInputRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  qrBtn: {
    height: 46,
    paddingHorizontal: 14,
    borderRadius: Theme.radius.md,
    backgroundColor: Theme.bg.elevated,
    borderColor: Theme.border.active,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qrBtnText: { color: Theme.text.primary, fontSize: 12, fontWeight: '800' },
  input: {
    backgroundColor: Theme.bg.elevated,
    borderColor: Theme.border.hairline,
    borderWidth: 1,
    borderRadius: Theme.radius.md,
    color: Theme.text.primary,
    paddingHorizontal: 12,
    paddingVertical: 12,
    fontSize: 13,
  },
  actionRow: { flexDirection: 'row', gap: 10 },
  limeBtn: {
    height: 48,
    borderRadius: Theme.radius.md,
    backgroundColor: Theme.accent.lime,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  limeBtnText: { color: Theme.text.inverse, fontSize: 13, fontWeight: '900', letterSpacing: 0.4 },
  btnDim: { opacity: 0.5 },
  secondaryBtn: {
    height: 46,
    borderRadius: Theme.radius.md,
    backgroundColor: Theme.bg.elevated,
    borderColor: Theme.border.active,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnInline: {
    height: 48,
    paddingHorizontal: 14,
    borderRadius: Theme.radius.md,
    backgroundColor: Theme.bg.elevated,
    borderColor: Theme.border.active,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: { color: Theme.text.primary, fontSize: 13, fontWeight: '700' },
  dangerBtn: {
    height: 48,
    borderRadius: Theme.radius.md,
    backgroundColor: Theme.status.redDeep,
    borderColor: Theme.status.redBorder,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dangerBtnText: { color: '#FCA5A5', fontSize: 13, fontWeight: '900', letterSpacing: 0.4 },
  simPosRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: Theme.border.subtle,
  },
  simPosSym: { flex: 1, color: Theme.text.primary, fontSize: 14, fontWeight: '700' },
  redChipBtn: {
    backgroundColor: Theme.status.redSoft,
    borderColor: Theme.status.redBorder,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: Theme.radius.sm,
  },
  redChipText: { color: '#FCA5A5', fontSize: 12, fontWeight: '800' },
  kvKey: { color: Theme.text.secondary, fontSize: 13 },
  kvVal: { color: Theme.text.primary, fontSize: 13, fontWeight: '700' },
  monoVal: { fontFamily: MONO_FONT, color: Theme.text.primary, fontSize: 12, fontWeight: '600' },
  disconnectBtn: {
    marginTop: 4,
    height: 44,
    borderRadius: Theme.radius.md,
    backgroundColor: Theme.status.redSoft,
    borderColor: Theme.status.redBorder,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disconnectBtnText: { color: '#FCA5A5', fontSize: 13, fontWeight: '800' },
  stickyToastWrap: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 4,
    gap: 8,
    backgroundColor: Theme.bg.canvas,
  },
  toastInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: Theme.bg.elevated,
    borderColor: Theme.accent.limeBorder,
    borderWidth: 1,
    padding: 12,
    borderRadius: Theme.radius.md,
  },
  toastInfoText: { color: Theme.text.primary, fontSize: 13, flex: 1, lineHeight: 18 },
  dismissText: { color: Theme.text.secondary, fontSize: 15, fontWeight: '800', paddingHorizontal: 4 },
  errorBox: {
    backgroundColor: Theme.status.redDeep,
    borderColor: Theme.status.redBorder,
    borderWidth: 1,
    borderRadius: Theme.radius.sm,
    padding: 10,
  },
  errorText: { color: '#FECACA', fontSize: 12, lineHeight: 17 },
})
