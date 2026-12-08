import Clipboard from '@react-native-clipboard/clipboard'
import * as Haptics from 'expo-haptics'
import { useRouter } from 'expo-router'
import React, { useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { CoinGeckoAttribution } from '@/components/coingecko-attribution'
import { ChevronRightGlyph } from '@/components/icons'
import { QrScannerModal } from '@/components/qr-scanner-modal'
import { useExit0Session } from '@/components/session-provider'
import { TokenAvatar } from '@/components/token-avatar'
import { MONO_FONT, STATUS_PALETTE, Theme } from '@/constants/theme'
import { parseShareTarget } from '@/lib/share-parser'
import { ellipsify } from '@/utils/ellipsify'

const QUICK_SCAN_TOKENS: readonly { readonly mint: string; readonly symbol: string }[] = [
  { mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', symbol: 'BONK' },
  { mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', symbol: 'WIF' },
  { mint: '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr', symbol: 'POPCAT' },
  { mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', symbol: 'JUP' },
  { mint: 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB', symbol: 'TSLAx (RWA)' },
]

export default function ScanTabScreen() {
  const router = useRouter()
  const { recentScans } = useExit0Session()
  const [scanInput, setScanInput] = useState('')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [qrVisible, setQrVisible] = useState(false)

  function openScan(raw: string) {
    setErrorMsg(null)
    const parsed = parseShareTarget(raw)
    if (!parsed) {
      setErrorMsg(
        'Paste a valid Solana mint address or Pump.fun, DexScreener, Birdeye, Solscan, Jupiter, or GeckoTerminal URL.',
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

  async function handlePaste() {
    setErrorMsg(null)
    try {
      const text = await Clipboard.getString()
      if (!text?.trim()) {
        setErrorMsg('Clipboard is empty.')
        return
      }
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
      setScanInput(text.trim())
    } catch {
      setErrorMsg('Unable to read clipboard.')
    }
  }

  return (
    <SafeAreaView style={styles.screen} edges={['top']}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <Text style={styles.title}>Token Audit</Text>
          <Text style={styles.subtitle}>Instant CoinGecko liquidity + Token-2022 trap scanner</Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.label}>Mint Address or DEX Link</Text>
          <View style={styles.inputRow}>
            <TextInput
              testID="scan-input"
              style={styles.input}
              placeholder="Paste CA or Pump.fun / DexScreener URL..."
              placeholderTextColor={Theme.text.muted}
              value={scanInput}
              onChangeText={(txt) => {
                setScanInput(txt)
                if (errorMsg) setErrorMsg(null)
              }}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              onSubmitEditing={() => openScan(scanInput)}
            />
            <Pressable testID="scan-qr-btn" style={styles.qrChip} onPress={() => setQrVisible(true)}>
              <Text style={styles.qrChipText}>QR</Text>
            </Pressable>
            <Pressable testID="scan-paste-btn" style={styles.pasteChip} onPress={() => void handlePaste()}>
              <Text style={styles.pasteChipText}>Paste</Text>
            </Pressable>
          </View>

          {errorMsg ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{errorMsg}</Text>
            </View>
          ) : null}

          <Pressable
            testID="scan-submit-btn"
            style={[styles.primaryBtn, !scanInput.trim() && styles.btnDim]}
            onPress={() => openScan(scanInput)}
          >
            <Text style={styles.primaryBtnText}>AUDIT TOKEN</Text>
          </Pressable>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Quick Audit</Text>
          <View style={styles.chipRow}>
            {QUICK_SCAN_TOKENS.map((t) => (
              <Pressable
                key={t.mint}
                style={({ pressed }) => [styles.tokenChip, pressed && styles.pressed]}
                onPress={() => openScan(t.mint)}
              >
                <TokenAvatar mint={t.mint} symbol={t.symbol} size={22} />
                <Text style={styles.tokenChipText}>{t.symbol}</Text>
              </Pressable>
            ))}
          </View>
        </View>

        {recentScans.length > 0 ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Recent Audits</Text>
            <View style={{ gap: 8 }}>
              {recentScans.map((item) => {
                const pal = STATUS_PALETTE[item.verdict] ?? STATUS_PALETTE.Green
                return (
                  <Pressable
                    key={item.mint}
                    style={({ pressed }) => [styles.recentRow, pressed && styles.pressed]}
                    onPress={() => openScan(item.mint)}
                  >
                    <TokenAvatar mint={item.mint} symbol={item.symbol} imageUrl={item.imageUrl} size={34} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.recentSym}>{item.symbol}</Text>
                      <Text style={styles.recentMint}>{ellipsify(item.mint, 6)}</Text>
                    </View>
                    <View style={[styles.verdictPill, { backgroundColor: pal.bg }]}>
                      <Text style={[styles.verdictPillText, { color: pal.text }]}>{item.verdict.toUpperCase()}</Text>
                    </View>
                    <ChevronRightGlyph color={Theme.text.muted} size={13} />
                  </Pressable>
                )
              })}
            </View>
          </View>
        ) : null}

        <View style={styles.tipCard}>
          <Text style={styles.tipTitle}>Share-to-Scan from Any App</Text>
          <Text style={styles.tipBody}>
            Tap Share on Pump.fun, DexScreener, Birdeye, Solscan, or GeckoTerminal and choose Exit0 to audit any token
            in one tap.
          </Text>
        </View>

        <CoinGeckoAttribution />
      </ScrollView>
      <QrScannerModal
        visible={qrVisible}
        title="Scan Token QR"
        hint="Point camera at a Solana mint or DEX QR code"
        onClose={() => setQrVisible(false)}
        onScanned={(rawValue) => openScan(rawValue)}
      />
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Theme.bg.canvas },
  scroll: { padding: 16, gap: 16, paddingBottom: 36 },
  header: { gap: 4 },
  title: { fontSize: 24, fontWeight: '800', color: Theme.text.primary, letterSpacing: -0.4 },
  subtitle: { fontSize: 13, color: Theme.text.secondary },
  card: {
    backgroundColor: Theme.bg.surface,
    borderRadius: Theme.radius.xl,
    padding: 16,
    borderWidth: 1,
    borderColor: Theme.border.hairline,
    gap: 12,
  },
  label: { fontSize: 12, fontWeight: '700', color: Theme.text.secondary, letterSpacing: 0.3 },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Theme.bg.elevated,
    borderRadius: Theme.radius.md,
    borderWidth: 1,
    borderColor: Theme.border.hairline,
    paddingLeft: 12,
    paddingRight: 6,
    minHeight: 50,
    gap: 8,
  },
  input: {
    flex: 1,
    color: Theme.text.primary,
    fontSize: 13,
    paddingVertical: 10,
  },
  qrChip: {
    backgroundColor: Theme.bg.surface,
    borderColor: Theme.border.active,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: Theme.radius.sm,
  },
  qrChipText: { color: Theme.text.primary, fontSize: 12, fontWeight: '800' },
  pasteChip: {
    backgroundColor: Theme.accent.limeSoft,
    borderColor: Theme.accent.limeBorder,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: Theme.radius.sm,
  },
  pasteChipText: { color: Theme.accent.lime, fontSize: 12, fontWeight: '800' },
  primaryBtn: {
    height: 52,
    borderRadius: Theme.radius.md,
    backgroundColor: Theme.accent.lime,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnDim: { opacity: 0.72 },
  primaryBtnText: { color: Theme.text.inverse, fontSize: 14, fontWeight: '900', letterSpacing: 0.5 },
  errorBox: {
    backgroundColor: Theme.status.redDeep,
    borderColor: Theme.status.redBorder,
    borderWidth: 1,
    borderRadius: Theme.radius.sm,
    padding: 10,
  },
  errorText: { color: '#FECACA', fontSize: 12, lineHeight: 17 },
  section: { gap: 10 },
  sectionTitle: { fontSize: 14, fontWeight: '700', color: Theme.text.primary },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tokenChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: Theme.bg.surface,
    borderColor: Theme.border.hairline,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: Theme.radius.pill,
  },
  tokenChipText: { color: Theme.text.primary, fontSize: 13, fontWeight: '700' },
  recentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: Theme.bg.surface,
    borderColor: Theme.border.hairline,
    borderWidth: 1,
    borderRadius: Theme.radius.lg,
    padding: 12,
  },
  recentSym: { color: Theme.text.primary, fontSize: 14, fontWeight: '800' },
  recentMint: { fontFamily: MONO_FONT, color: Theme.text.muted, fontSize: 11, marginTop: 1 },
  verdictPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  verdictPillText: { fontSize: 10, fontWeight: '800' },
  pressed: { opacity: 0.85 },
  tipCard: {
    backgroundColor: Theme.bg.surface,
    borderRadius: Theme.radius.lg,
    padding: 14,
    borderWidth: 1,
    borderColor: Theme.border.subtle,
    gap: 4,
  },
  tipTitle: { color: Theme.text.primary, fontSize: 13, fontWeight: '700' },
  tipBody: { color: Theme.text.secondary, fontSize: 12, lineHeight: 18 },
  footer: { alignItems: 'center', marginTop: 4, gap: 3 },
  attribution: { color: Theme.text.secondary, fontSize: 11, fontWeight: '600' },
  disclaimer: { color: Theme.text.muted, fontSize: 10, textAlign: 'center' },
})
