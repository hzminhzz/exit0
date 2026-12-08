import React, { useEffect } from 'react'
import { StyleSheet, View, type DimensionValue } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated'
import { Theme } from '@/constants/theme'

function SkeletonBlock({
  width,
  height,
  radius = 8,
}: {
  readonly width: DimensionValue
  readonly height: number
  readonly radius?: number
}) {
  const opacity = useSharedValue(0.35)

  useEffect(() => {
    opacity.value = withRepeat(
      withSequence(withTiming(0.7, { duration: 700 }), withTiming(0.35, { duration: 700 })),
      -1,
      true,
    )
  }, [opacity])

  const animStyle = useAnimatedStyle(() => ({ opacity: opacity.value }))

  return (
    <Animated.View
      style={[
        {
          width,
          height,
          borderRadius: radius,
          backgroundColor: Theme.bg.elevated,
        },
        animStyle,
      ]}
    />
  )
}

export function HeroSkeleton() {
  return (
    <View style={styles.heroCard}>
      <View style={styles.rowBetween}>
        <SkeletonBlock width={112} height={24} radius={8} />
        <SkeletonBlock width={86} height={16} radius={6} />
      </View>
      <SkeletonBlock width={180} height={38} radius={10} />
      <SkeletonBlock width={132} height={18} radius={6} />
      <View style={styles.divider} />
      <View style={styles.rowBetween}>
        <SkeletonBlock width={100} height={14} radius={6} />
        <SkeletonBlock width={90} height={14} radius={6} />
      </View>
    </View>
  )
}

export function PositionRowSkeleton() {
  return (
    <View style={styles.posRow}>
      <SkeletonBlock width={38} height={38} radius={19} />
      <View style={{ flex: 1, gap: 6 }}>
        <SkeletonBlock width={90} height={16} radius={6} />
        <SkeletonBlock width={140} height={12} radius={5} />
      </View>
      <View style={{ alignItems: 'flex-end', gap: 6 }}>
        <SkeletonBlock width={68} height={16} radius={6} />
        <SkeletonBlock width={52} height={12} radius={5} />
      </View>
    </View>
  )
}

export function QuoteSkeleton() {
  return (
    <View style={styles.quoteWrap}>
      <View style={styles.rowBetween}>
        <SkeletonBlock width={96} height={14} radius={6} />
        <SkeletonBlock width={120} height={16} radius={6} />
      </View>
      <View style={styles.rowBetween}>
        <SkeletonBlock width={110} height={14} radius={6} />
        <SkeletonBlock width={110} height={16} radius={6} />
      </View>
      <View style={styles.rowBetween}>
        <SkeletonBlock width={104} height={14} radius={6} />
        <SkeletonBlock width={104} height={16} radius={6} />
      </View>
      <View style={styles.rowBetween}>
        <SkeletonBlock width={86} height={14} radius={6} />
        <SkeletonBlock width={58} height={16} radius={6} />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  heroCard: {
    backgroundColor: Theme.bg.surface,
    borderRadius: Theme.radius.xl,
    padding: 18,
    borderWidth: 1,
    borderColor: Theme.border.hairline,
    gap: 12,
  },
  posRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: Theme.bg.surface,
    borderRadius: Theme.radius.lg,
    padding: 14,
    borderWidth: 1,
    borderColor: Theme.border.hairline,
  },
  quoteWrap: {
    gap: 12,
    paddingVertical: 4,
  },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  divider: {
    height: 1,
    backgroundColor: Theme.border.subtle,
    marginVertical: 2,
  },
})
