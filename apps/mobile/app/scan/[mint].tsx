import { useQuery } from '@tanstack/react-query'
import { useLocalSearchParams, useRouter } from 'expo-router'
import React, { useEffect } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { CoinGeckoAttribution } from '@/components/coingecko-attribution'
import { HoldersSparkline } from '@/components/holders-sparkline'
import { useExit0Session } from '@/components/session-provider'
import { HeroSkeleton, PositionRowSkeleton } from '@/components/skeleton-card'
import { TokenAvatar } from '@/components/token-avatar'
import {
  formatCompactUsd,
  formatDeltaPct,
  formatMicroPrice,
  MONO_FONT,
  STATUS_PALETTE,
  TABULAR_NUMS,
  Theme,
} from '@/constants/theme'
import { fetchTokenScan } from '@/lib/api'
import { ellipsify } from '@/utils/ellipsify'
import { formatError } from '@/utils/format-error'

export default function TokenScanScreen() {
  const router = useRouter()
  const { recordRecentScan } = useExit0Session()
  const params = useLocalSearchParams<{ mint: string; pool?: string; source?: string }>()
  const address = params.mint || ''
  const isPoolHint = params.pool === '1'

  const scanQuery = useQuery({
    queryKey: ['token-scan', address, isPoolHint],
    enabled: Boolean(address),
    staleTime: 40_000,
    queryFn: () => fetchTokenScan(address, isPoolHint),
  })

  const data = scanQuery.data
  const pal = STATUS_PALETTE[data?.verdict ?? 'Green'] ?? STATUS_PALETTE.Green
  const audit = data?.token2022Audit

  useEffect(() => {
    if (!data) return
    recordRecentScan({
      mint: data.mint,
      symbol: data.symbol,
      name: data.name,
      verdict: data.verdict,
      imageUrl: data.imageUrl,
      scannedAt: Date.now(),
    })
  }, [data, recordRecentScan])

  const deltaPositive = (data?.coingecko.priceChange24hPct ?? 0) >= 0

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <ScrollView contentContainerStyle={styles.scroll}>
        {scanQuery.isLoading ? (
          <View style={{ gap: 12 }}>
            <HeroSkeleton />
            <PositionRowSkeleton />
            <PositionRowSkeleton />
          </View>
        ) : scanQuery.error ? (
          <View style={styles.errorCard}>
            <Text style={styles.errorTitle}>Token Audit Failed</Text>
            <Text style={styles.errorBody}>{formatError(scanQuery.error)}</Text>
            <Pressable style={styles.backBtn} onPress={() => router.replace('/')}>
              <Text style={styles.backBtnText}>Back to Wallet Shield</Text>
            </Pressable>
          </View>
        ) : data ? (
          <>
            <View style={[styles.verdictCard, { borderColor: pal.border }]}>
              <View style={styles.rowBetween}>
                <View style={[styles.badge, { backgroundColor: pal.bg }]}>
                  <View style={[styles.dot, { backgroundColor: pal.dot }]} />
                  <Text style={[styles.badgeText, { color: pal.text }]}>
                    VERDICT {data.verdict.toUpperCase()} • {data.score}/100
                  </Text>
                </View>
                <View style={styles.pillCluster}>
                  {data.coingecko.coingeckoCoinId ? (
                    <View style={styles.verifiedPill}>
                      <Text style={styles.verifiedText}>COINGECKO VERIFIED</Text>
                    </View>
                  ) : null}
                  {data.exempt ? (
                    <View style={styles.exemptPill}>
                      <Text style={styles.exemptText}>ALLOWLISTED</Text>
                    </View>
                  ) : null}
                </View>
              </View>

              <View style={styles.tokenHeader}>
                <TokenAvatar mint={data.mint} symbol={data.symbol} imageUrl={data.imageUrl} size={44} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={styles.tokenTitle} numberOfLines={1}>
                    {data.name.trim().toLowerCase() === data.symbol.trim().toLowerCase()
                      ? data.name
                      : `${data.name} (${data.symbol})`}
                  </Text>
                  <Text style={styles.mono} numberOfLines={1} ellipsizeMode="middle">
                    {data.mint}
                  </Text>
                </View>
              </View>

              {data.resolvedFromPool ? (
                <Text style={styles.poolNote}>Resolved from pool {ellipsify(data.resolvedFromPool, 6)}</Text>
              ) : null}

              {data.reasons.length > 0 ? (
                <View
                  style={[
                    styles.warningGroup,
                    {
                      backgroundColor: data.verdict === 'Red' ? Theme.status.redSoft : Theme.status.amberSoft,
                      borderColor: pal.border,
                    },
                  ]}
                >
                  <Text style={[styles.warningGroupLabel, { color: pal.text }]}>
                    {data.verdict === 'Red' ? 'CRITICAL SIGNALS' : 'WARNING SIGNALS'}
                  </Text>
                  {data.reasons.map((r, i) => (
                    <Text key={i} style={styles.reasonLine}>
                      • {r}
                    </Text>
                  ))}
                </View>
              ) : (
                <View style={styles.passGroup}>
                  <Text style={styles.passLabel}>PASS</Text>
                  <Text style={styles.passText}>No active rug pull or Token-2022 trap extensions detected.</Text>
                </View>
              )}
            </View>

            <View style={styles.metricGrid}>
              <View style={styles.metricCell}>
                <Text style={styles.metricLabel}>Price &amp; 24h</Text>
                <Text style={styles.metricVal}>{formatMicroPrice(data.coingecko.priceUsd)}</Text>
                <Text style={[styles.metricSub, { color: deltaPositive ? Theme.status.safe : Theme.status.red }]}>
                  {formatDeltaPct(data.coingecko.priceChange24hPct)} (24h)
                </Text>
              </View>
              <View style={styles.metricCell}>
                <Text style={styles.metricLabel}>Primary LP</Text>
                <Text style={styles.metricVal}>{formatCompactUsd(data.coingecko.primaryPoolReserveUsd)}</Text>
                <Text style={styles.metricSub}>Total {formatCompactUsd(data.coingecko.totalReserveUsd)}</Text>
              </View>
              <View style={styles.metricCell}>
                <Text style={styles.metricLabel}>5m / 15m Velocity</Text>
                <Text
                  style={[
                    styles.metricVal,
                    {
                      color:
                        (data.coingecko.priceChangeM5Pct ?? 0) <= -15
                          ? Theme.status.red
                          : (data.coingecko.priceChangeM5Pct ?? 0) >= 0
                            ? Theme.status.safe
                            : Theme.text.primary,
                    },
                  ]}
                >
                  {formatDeltaPct(data.coingecko.priceChangeM5Pct ?? 0)}
                </Text>
                <Text style={styles.metricSub}>
                  15m {formatDeltaPct(data.coingecko.priceChangeM15Pct ?? 0)} • 24h Vol{' '}
                  {formatCompactUsd(data.coingecko.h24VolumeUsd ?? 0)}
                </Text>
              </View>
              <View style={styles.metricCell}>
                <Text style={styles.metricLabel}>Holders &amp; Top-10</Text>
                <Text style={styles.metricVal}>
                  {data.coingecko.holdersCount !== null ? data.coingecko.holdersCount.toLocaleString('en-US') : 'N/A'}
                </Text>
                <Text style={styles.metricSub}>
                  Top-10:{' '}
                  {data.coingecko.top10HolderPct !== null ? `${data.coingecko.top10HolderPct.toFixed(1)}%` : 'N/A'} • GT{' '}
                  {data.coingecko.gtScore !== null ? data.coingecko.gtScore.toFixed(0) : '—'}
                </Text>
              </View>
            </View>

            <HoldersSparkline
              series={data.coingecko.holdersSeries ?? []}
              drawdownPct={data.coingecko.holderDrawdownPct ?? null}
            />

            <View style={styles.card}>
              <Text style={styles.sectionTitle}>Stage 1/2 Pre-Rug Intelligence</Text>
              <View style={styles.kvRow}>
                <Text style={styles.kvKey}>7d Holder Exodus</Text>
                <Text
                  style={[
                    styles.kvVal,
                    (data.coingecko.holderDrawdownPct ?? 0) <= -20
                      ? styles.dangerVal
                      : (data.coingecko.holderDrawdownPct ?? 0) <= -10
                        ? styles.warnVal
                        : styles.safeVal,
                  ]}
                >
                  {data.coingecko.holderDrawdownPct !== undefined && data.coingecko.holderDrawdownPct !== null
                    ? `${data.coingecko.holderDrawdownPct > 0 ? '+' : ''}${data.coingecko.holderDrawdownPct.toFixed(1)}%`
                    : 'No 7d series'}
                </Text>
              </View>
              <View style={styles.kvRow}>
                <Text style={styles.kvKey}>Sybil Wash-Farm Trap</Text>
                <Text style={[styles.kvVal, data.coingecko.frozenSybilHolders ? styles.dangerVal : styles.safeVal]}>
                  {data.coingecko.frozenSybilHolders ? 'DETECTED (FROZEN HOLDERS)' : 'Clear'}
                </Text>
              </View>
              <View style={styles.kvRow}>
                <Text style={styles.kvKey}>Bot Tape / Dust Trades</Text>
                <Text
                  style={[
                    styles.kvVal,
                    data.coingecko.clipBotDetected || (data.coingecko.tradeDustPct ?? 0) >= 85
                      ? styles.dangerVal
                      : styles.safeVal,
                  ]}
                >
                  {data.coingecko.clipBotDetected
                    ? 'CLIP-BOT DETECTED'
                    : data.coingecko.tradeDustPct !== undefined && data.coingecko.tradeDustPct !== null
                      ? `${data.coingecko.tradeDustPct.toFixed(1)}% dust`
                      : 'Organic'}
                </Text>
              </View>
              <View style={styles.kvRow}>
                {(() => {
                  const m5B = data.coingecko.m5Buys ?? 0
                  const m5S = data.coingecko.m5Sells ?? 0
                  const h1B = data.coingecko.h1Buys ?? 0
                  const h1S = data.coingecko.h1Sells ?? 0
                  const h24B = data.coingecko.h24Buys ?? 0
                  const h24S = data.coingecko.h24Sells ?? 0
                  if (m5B + m5S > 0) {
                    return (
                      <>
                        <Text style={styles.kvKey}>5m Order Flow (Buys / Sells)</Text>
                        <Text style={styles.kvVal}>
                          {m5B}B / {m5S}S
                        </Text>
                      </>
                    )
                  }
                  if (h1B + h1S > 0) {
                    return (
                      <>
                        <Text style={styles.kvKey}>1h Order Flow (Buys / Sells)</Text>
                        <Text style={styles.kvVal}>
                          {h1B}B / {h1S}S
                        </Text>
                      </>
                    )
                  }
                  if (h24B + h24S > 0) {
                    return (
                      <>
                        <Text style={styles.kvKey}>24h Order Flow (Buys / Sells)</Text>
                        <Text style={styles.kvVal}>
                          {h24B}B / {h24S}S
                        </Text>
                      </>
                    )
                  }
                  return (
                    <>
                      <Text style={styles.kvKey}>5m Order Flow (Buys / Sells)</Text>
                      <Text style={styles.kvVal}>Quiet</Text>
                    </>
                  )
                })()}
              </View>
              <View style={styles.kvRow}>
                <Text style={styles.kvKey}>GT Creation Score</Text>
                <Text style={styles.kvVal}>
                  {data.coingecko.gtScoreCreation !== undefined && data.coingecko.gtScoreCreation !== null
                    ? `${data.coingecko.gtScoreCreation.toFixed(0)}/100`
                    : 'N/A'}
                </Text>
              </View>
            </View>

            <View style={styles.card}>
              <Text style={styles.sectionTitle}>On-Chain SPL / Token-2022 Audit</Text>
              <View style={styles.kvRow}>
                <Text style={styles.kvKey}>Token Program</Text>
                <Text style={styles.kvVal}>{audit?.program ?? 'unknown'}</Text>
              </View>
              <View style={styles.kvRow}>
                <Text style={styles.kvKey}>PermanentDelegate</Text>
                <Text style={[styles.kvVal, audit?.permanentDelegate ? styles.dangerVal : styles.safeVal]}>
                  {audit?.permanentDelegate ? 'ACTIVE (RISK)' : 'None'}
                </Text>
              </View>
              <View style={styles.kvRow}>
                <Text style={styles.kvKey}>TransferHook</Text>
                <Text style={[styles.kvVal, audit?.transferHookProgram ? styles.dangerVal : styles.safeVal]}>
                  {audit?.transferHookProgram ? 'ACTIVE (RISK)' : 'None'}
                </Text>
              </View>
              <View style={styles.kvRow}>
                <Text style={styles.kvKey}>TransferFee</Text>
                <Text style={styles.kvVal}>{audit ? `${(audit.transferFeeBps / 100).toFixed(2)}%` : '0%'}</Text>
              </View>
              <View style={styles.kvRow}>
                <Text style={styles.kvKey}>Pausable / Paused</Text>
                <Text style={[styles.kvVal, audit?.paused ? styles.dangerVal : styles.safeVal]}>
                  {audit?.paused ? 'PAUSED' : audit?.pausable ? 'Enabled' : 'No'}
                </Text>
              </View>
              <View style={styles.kvRow}>
                <Text style={styles.kvKey}>Freeze Authority</Text>
                <Text style={[styles.kvVal, audit?.freezeAuthority ? styles.warnVal : styles.safeVal]}>
                  {audit?.freezeAuthority ? ellipsify(audit.freezeAuthority, 5) : 'Revoked'}
                </Text>
              </View>
              <View style={styles.kvRow}>
                <Text style={styles.kvKey}>Mint Authority</Text>
                <Text style={[styles.kvVal, audit?.mintAuthority ? styles.warnVal : styles.safeVal]}>
                  {audit?.mintAuthority ? ellipsify(audit.mintAuthority, 5) : 'Revoked'}
                </Text>
              </View>
            </View>

            <Pressable style={styles.backBtn} onPress={() => router.replace('/')}>
              <Text style={styles.backBtnText}>Back to Wallet Shield</Text>
            </Pressable>
          </>
        ) : null}

        <CoinGeckoAttribution />
      </ScrollView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Theme.bg.canvas },
  scroll: { padding: 16, gap: 14, paddingBottom: 88 },
  verdictCard: {
    backgroundColor: Theme.bg.surface,
    borderRadius: Theme.radius.xl,
    padding: 16,
    borderWidth: 1,
    gap: 12,
  },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: Theme.radius.pill,
  },
  dot: { width: 7, height: 7, borderRadius: 4 },
  badgeText: { fontSize: 11, fontWeight: '800', letterSpacing: 0.4, ...TABULAR_NUMS },
  pillCluster: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' },
  verifiedPill: {
    backgroundColor: Theme.status.safeSoft,
    borderColor: Theme.status.safeBorder,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: Theme.radius.pill,
  },
  verifiedText: { color: Theme.status.safe, fontSize: 10, fontWeight: '800' },
  exemptPill: {
    backgroundColor: Theme.accent.limeSoft,
    borderColor: Theme.accent.limeBorder,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: Theme.radius.pill,
  },
  exemptText: { color: Theme.accent.lime, fontSize: 10, fontWeight: '800' },
  tokenHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  tokenTitle: { color: Theme.text.primary, fontSize: 20, fontWeight: '800' },
  mono: { fontFamily: MONO_FONT, color: Theme.text.secondary, fontSize: 11 },
  poolNote: { color: Theme.accent.lime, fontSize: 11, fontWeight: '600' },
  warningGroup: {
    borderWidth: 1,
    borderRadius: Theme.radius.md,
    padding: 12,
    gap: 6,
  },
  warningGroupLabel: { fontSize: 10, fontWeight: '900', letterSpacing: 0.7 },
  reasonLine: { color: Theme.text.primary, fontSize: 13, lineHeight: 18 },
  passGroup: {
    backgroundColor: Theme.status.safeSoft,
    borderColor: Theme.status.safeBorder,
    borderWidth: 1,
    borderRadius: Theme.radius.md,
    padding: 12,
    gap: 4,
  },
  passLabel: { color: Theme.status.safe, fontSize: 10, fontWeight: '900', letterSpacing: 0.7 },
  passText: { color: Theme.text.primary, fontSize: 13 },
  metricGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  metricCell: {
    width: '48%',
    flexGrow: 1,
    backgroundColor: Theme.bg.surface,
    borderColor: Theme.border.hairline,
    borderWidth: 1,
    borderRadius: Theme.radius.lg,
    padding: 14,
    gap: 4,
  },
  metricLabel: { color: Theme.text.secondary, fontSize: 11, fontWeight: '700' },
  metricVal: { color: Theme.text.primary, fontSize: 17, fontWeight: '800', ...TABULAR_NUMS },
  metricSub: { color: Theme.text.muted, fontSize: 11, fontWeight: '600', ...TABULAR_NUMS },
  card: {
    backgroundColor: Theme.bg.surface,
    borderColor: Theme.border.hairline,
    borderWidth: 1,
    borderRadius: Theme.radius.xl,
    padding: 16,
    gap: 10,
  },
  sectionTitle: { color: Theme.text.primary, fontSize: 15, fontWeight: '800', marginBottom: 2 },
  kvRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 3,
  },
  kvKey: { color: Theme.text.secondary, fontSize: 13 },
  kvVal: { color: Theme.text.primary, fontSize: 13, fontWeight: '700', ...TABULAR_NUMS },
  safeVal: { color: Theme.status.safe },
  warnVal: { color: Theme.status.amber },
  dangerVal: { color: Theme.status.red },
  errorCard: {
    backgroundColor: Theme.status.redDeep,
    borderColor: Theme.status.redBorder,
    borderWidth: 1,
    borderRadius: Theme.radius.xl,
    padding: 16,
    gap: 12,
  },
  errorTitle: { color: '#FEE2E2', fontSize: 16, fontWeight: '800' },
  errorBody: { color: '#FECACA', fontSize: 13, lineHeight: 19 },
  backBtn: {
    height: 48,
    backgroundColor: Theme.bg.elevated,
    borderColor: Theme.border.active,
    borderWidth: 1,
    borderRadius: Theme.radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backBtnText: { color: Theme.text.primary, fontWeight: '800', fontSize: 13 },
  footer: { alignItems: 'center', marginTop: 4, gap: 3 },
  attribution: { color: Theme.text.secondary, fontSize: 11, fontWeight: '600' },
  disclaimer: { color: Theme.text.muted, fontSize: 10, textAlign: 'center' },
})
