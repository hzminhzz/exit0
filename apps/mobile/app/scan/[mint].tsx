import { useQuery } from '@tanstack/react-query'
import { useLocalSearchParams, useRouter } from 'expo-router'
import React from 'react'
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { fetchTokenScan } from '@/lib/api'
import { ellipsify } from '@/utils/ellipsify'
import { formatError } from '@/utils/format-error'

const VERDICT_PALETTE: Record<string, { bg: string; text: string; border: string }> = {
  Green: { bg: '#064E3B', text: '#34D399', border: '#059669' },
  Amber: { bg: '#78350F', text: '#FBBF24', border: '#D97706' },
  Red: { bg: '#7F1D1D', text: '#F87171', border: '#DC2626' },
}

export default function TokenScanScreen() {
  const router = useRouter()
  const params = useLocalSearchParams<{ mint: string; pool?: string; source?: string }>()
  const address = params.mint || ''
  const isPoolHint = params.pool === '1'

  const scanQuery = useQuery({
    queryKey: ['token-scan', address, isPoolHint],
    enabled: Boolean(address),
    queryFn: () => fetchTokenScan(address, isPoolHint),
  })

  const data = scanQuery.data
  const pal = VERDICT_PALETTE[data?.verdict ?? 'Green'] ?? VERDICT_PALETTE.Green
  const audit = data?.token2022Audit

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <ScrollView contentContainerStyle={styles.scroll}>
        {scanQuery.isLoading ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator color="#34D399" size="large" />
            <Text style={styles.loadingText}>Scanning CoinGecko liquidity + Helius Token-2022 extensions...</Text>
          </View>
        ) : scanQuery.error ? (
          <View style={styles.errorCard}>
            <Text style={styles.errorTitle}>Token Scan Failed</Text>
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
                  <Text style={[styles.badgeText, { color: pal.text }]}>
                    VERDICT: {data.verdict.toUpperCase()} ({data.score}/100)
                  </Text>
                </View>
                {data.exempt ? <Text style={styles.exemptTag}>BLUE-CHIP ALLOWLIST</Text> : null}
              </View>

              <Text style={styles.tokenTitle}>
                {data.name.trim().toLowerCase() === data.symbol.trim().toLowerCase()
                  ? data.name
                  : `${data.name} (${data.symbol})`}
              </Text>
              <Text style={styles.mono} numberOfLines={1} ellipsizeMode="middle">
                {data.mint}
              </Text>
              {data.resolvedFromPool ? (
                <Text style={styles.poolNote}>Resolved from pool: {ellipsify(data.resolvedFromPool, 6)}</Text>
              ) : null}

              {data.reasons.length > 0 ? (
                <View style={styles.reasonsBox}>
                  {data.reasons.map((r, i) => (
                    <Text key={i} style={styles.reasonLine}>
                      • {r}
                    </Text>
                  ))}
                </View>
              ) : (
                <Text style={styles.cleanText}>No active critical rug or Token-2022 traps detected.</Text>
              )}
            </View>

            <View style={styles.card}>
              <Text style={styles.sectionTitle}>CoinGecko Market & Pool Telemetry</Text>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>Price (USD)</Text>
                <Text style={styles.kvVal}>${data.coingecko.priceUsd.toPrecision(5)}</Text>
              </View>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>24h Change</Text>
                <Text style={styles.kvVal}>{data.coingecko.priceChange24hPct.toFixed(2)}%</Text>
              </View>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>Primary Pool Liquidity</Text>
                <Text style={styles.kvVal}>${Math.round(data.coingecko.primaryPoolReserveUsd).toLocaleString()}</Text>
              </View>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>GT Score</Text>
                <Text style={styles.kvVal}>
                  {data.coingecko.gtScore !== null ? data.coingecko.gtScore.toFixed(1) : 'Unscored'}
                </Text>
              </View>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>Top-10 Holders</Text>
                <Text style={styles.kvVal}>
                  {data.coingecko.top10HolderPct !== null ? `${data.coingecko.top10HolderPct.toFixed(1)}%` : 'N/A'}
                </Text>
              </View>
            </View>

            <View style={styles.card}>
              <Text style={styles.sectionTitle}>On-Chain SPL / Token-2022 Audit</Text>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>Token Program</Text>
                <Text style={styles.kvVal}>{audit?.program ?? 'unknown'}</Text>
              </View>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>PermanentDelegate</Text>
                <Text style={[styles.kvVal, audit?.permanentDelegate ? styles.dangerVal : styles.safeVal]}>
                  {audit?.permanentDelegate ? 'ACTIVE (RISK)' : 'None'}
                </Text>
              </View>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>TransferHook</Text>
                <Text style={[styles.kvVal, audit?.transferHookProgram ? styles.dangerVal : styles.safeVal]}>
                  {audit?.transferHookProgram ? 'ACTIVE (RISK)' : 'None'}
                </Text>
              </View>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>TransferFee</Text>
                <Text style={styles.kvVal}>{audit ? `${(audit.transferFeeBps / 100).toFixed(2)}%` : '0%'}</Text>
              </View>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>Pausable / Paused</Text>
                <Text style={[styles.kvVal, audit?.paused ? styles.dangerVal : styles.safeVal]}>
                  {audit?.paused ? 'PAUSED' : audit?.pausable ? 'Enabled' : 'No'}
                </Text>
              </View>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>Freeze Authority</Text>
                <Text style={styles.kvVal}>
                  {audit?.freezeAuthority ? ellipsify(audit.freezeAuthority, 5) : 'Revoked'}
                </Text>
              </View>
              <View style={styles.rowBetween}>
                <Text style={styles.kvKey}>Mint Authority</Text>
                <Text style={styles.kvVal}>{audit?.mintAuthority ? ellipsify(audit.mintAuthority, 5) : 'Revoked'}</Text>
              </View>
            </View>

            <Pressable style={styles.backBtn} onPress={() => router.replace('/')}>
              <Text style={styles.backBtnText}>Back to Wallet Shield</Text>
            </Pressable>
          </>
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
  scroll: { padding: 16, gap: 14, paddingBottom: 84 },
  loadingBox: { paddingVertical: 48, alignItems: 'center', gap: 12 },
  loadingText: { color: '#94A3B8', fontSize: 13, textAlign: 'center' },
  verdictCard: {
    backgroundColor: '#111827',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1.5,
    gap: 8,
  },
  card: {
    backgroundColor: '#111827',
    borderColor: '#1F2937',
    borderWidth: 1,
    borderRadius: 16,
    padding: 16,
    gap: 8,
  },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 },
  badgeText: { fontSize: 11, fontWeight: '800' },
  exemptTag: { color: '#38BDF8', fontSize: 10, fontWeight: '800' },
  tokenTitle: { color: '#F8FAFC', fontSize: 20, fontWeight: '800' },
  mono: { color: '#94A3B8', fontSize: 11 },
  poolNote: { color: '#38BDF8', fontSize: 11 },
  reasonsBox: { marginTop: 4, gap: 4 },
  reasonLine: { color: '#FCA5A5', fontSize: 13 },
  cleanText: { color: '#34D399', fontSize: 13 },
  sectionTitle: { color: '#F8FAFC', fontSize: 15, fontWeight: '700', marginBottom: 4 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  kvKey: { color: '#94A3B8', fontSize: 13 },
  kvVal: { color: '#F8FAFC', fontSize: 13, fontWeight: '700' },
  safeVal: { color: '#34D399' },
  dangerVal: { color: '#F87171' },
  errorCard: { backgroundColor: '#7F1D1D', borderRadius: 16, padding: 16, gap: 10 },
  errorTitle: { color: '#FEE2E2', fontSize: 16, fontWeight: '800' },
  errorBody: { color: '#FECACA', fontSize: 13 },
  backBtn: {
    backgroundColor: '#1E293B',
    borderColor: '#334155',
    borderWidth: 1,
    paddingVertical: 13,
    borderRadius: 12,
    alignItems: 'center',
  },
  backBtnText: { color: '#F8FAFC', fontWeight: '700', fontSize: 13 },
  footer: { alignItems: 'center', marginTop: 8, gap: 4 },
  attribution: { color: '#94A3B8', fontSize: 12, fontWeight: '600' },
  disclaimer: { color: '#64748B', fontSize: 11, textAlign: 'center' },
})
