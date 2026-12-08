import React from 'react'
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native'
import { Theme } from '@/constants/theme'

const COINGECKO_ATTRIBUTION_URL = 'https://www.coingecko.com/en/api'

export function CoinGeckoAttribution({ compact = false }: { readonly compact?: boolean }) {
  return (
    <View style={[styles.footer, compact && styles.footerCompact]}>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel="Data by CoinGecko API"
        onPress={() => void Linking.openURL(COINGECKO_ATTRIBUTION_URL)}
        hitSlop={8}
      >
        <Text style={styles.attribution}>Data by CoinGecko API ↗</Text>
      </Pressable>
      <Text style={styles.disclaimer}>Exit0 computed risk signal — not a CoinGecko field</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  footer: { alignItems: 'center', marginTop: 6, gap: 3 },
  footerCompact: { marginTop: 2 },
  attribution: {
    color: Theme.accent.lime,
    fontSize: 11,
    fontWeight: '700',
    textDecorationLine: 'underline',
  },
  disclaimer: { color: Theme.text.muted, fontSize: 10, textAlign: 'center' },
})
