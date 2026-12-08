import React from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { TABULAR_NUMS, Theme } from '@/constants/theme'
import type { HolderChartPoint } from '@/lib/api'

function formatCompactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(Math.round(n))
}

export function HoldersSparkline({
  series,
  drawdownPct,
}: {
  readonly series: readonly HolderChartPoint[]
  readonly drawdownPct: number | null
}) {
  if (!series || series.length < 2) {
    return null
  }

  const counts = series.map((pt) => pt.count)
  const minVal = Math.min(...counts)
  const maxVal = Math.max(...counts)
  const span = Math.max(maxVal - minVal, 1)
  const first = counts[0] ?? 0
  const last = counts[counts.length - 1] ?? 0
  const barColor =
    drawdownPct !== null && drawdownPct <= -20
      ? Theme.status.red
      : drawdownPct !== null && drawdownPct <= -10
        ? Theme.status.amber
        : Theme.accent.lime

  return (
    <View style={styles.wrap}>
      <View style={styles.headerRow}>
        <Text style={styles.title}>7d Holder Trajectory (CoinGecko)</Text>
        <Text style={[styles.delta, { color: barColor }]}>
          {drawdownPct !== null
            ? `${drawdownPct > 0 ? '+' : ''}${drawdownPct.toFixed(1)}% vs 7d peak`
            : `${formatCompactCount(first)} → ${formatCompactCount(last)}`}
        </Text>
      </View>
      <View style={styles.barsRow}>
        {series.map((pt, idx) => {
          const norm = (pt.count - minVal) / span
          const heightPct = Math.max(14, Math.round(norm * 100))
          return (
            <View key={`${pt.ts}-${idx}`} style={styles.barSlot}>
              <View
                style={[
                  styles.barFill,
                  {
                    height: `${heightPct}%`,
                    backgroundColor: idx === series.length - 1 ? barColor : `${barColor}99`,
                  },
                ]}
              />
            </View>
          )
        })}
      </View>
      <View style={styles.axisRow}>
        <Text style={styles.axisText}>7d ago: {formatCompactCount(first)}</Text>
        <Text style={styles.axisText}>Peak: {formatCompactCount(maxVal)}</Text>
        <Text style={styles.axisText}>Now: {formatCompactCount(last)}</Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: {
    backgroundColor: Theme.bg.surface,
    borderColor: Theme.border.hairline,
    borderWidth: 1,
    borderRadius: Theme.radius.xl,
    padding: 14,
    gap: 10,
  },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  title: { color: Theme.text.primary, fontSize: 13, fontWeight: '800' },
  delta: { fontSize: 11, fontWeight: '800', ...TABULAR_NUMS },
  barsRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    height: 54,
    gap: 3,
    paddingTop: 4,
  },
  barSlot: {
    flex: 1,
    height: '100%',
    justifyContent: 'flex-end',
  },
  barFill: {
    width: '100%',
    borderRadius: 3,
    minHeight: 4,
  },
  axisRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  axisText: { color: Theme.text.muted, fontSize: 10, fontWeight: '600', ...TABULAR_NUMS },
})
