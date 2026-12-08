import * as Haptics from 'expo-haptics'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated'
import { TABULAR_NUMS, Theme } from '@/constants/theme'

const THUMB_WIDTH = 72
const TRACK_PADDING = 5

interface SlideToEjectProps {
  readonly enabled: boolean
  readonly label: string
  readonly resetKey: number
  readonly onCommit: () => void
}

function triggerTick(level: number) {
  if (level >= 3) {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy)
  } else if (level === 2) {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
  } else {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
  }
}

function triggerCommitHaptic() {
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)
}

export const SlideToEject = React.memo(function SlideToEject({
  enabled,
  label,
  resetKey,
  onCommit,
}: SlideToEjectProps) {
  const [trackWidth, setTrackWidth] = useState(320)
  const maxSlideX = Math.max(120, trackWidth - THUMB_WIDTH - TRACK_PADDING * 2)
  const slideX = useSharedValue(0)
  const lastStep = useSharedValue(0)

  useEffect(() => {
    slideX.value = withSpring(0, { damping: 18, stiffness: 220 })
    lastStep.value = 0
  }, [resetKey, slideX, lastStep])

  const handleLayout = useCallback((e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width
    if (w > 0) setTrackWidth(w)
  }, [])

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(enabled)
        .onUpdate((e) => {
          const clamped = Math.max(0, Math.min(maxSlideX, e.translationX))
          slideX.value = clamped
          const ratio = maxSlideX > 0 ? clamped / maxSlideX : 0
          const step = ratio >= 0.75 ? 3 : ratio >= 0.5 ? 2 : ratio >= 0.25 ? 1 : 0
          if (step > lastStep.value) {
            lastStep.value = step
            runOnJS(triggerTick)(step)
          } else if (step < lastStep.value) {
            lastStep.value = step
          }
        })
        .onEnd(() => {
          if (slideX.value >= maxSlideX * 0.82) {
            slideX.value = withSpring(maxSlideX, { damping: 16, stiffness: 240 })
            runOnJS(triggerCommitHaptic)()
            runOnJS(onCommit)()
          } else {
            slideX.value = withSpring(0, { damping: 18, stiffness: 220 })
            lastStep.value = 0
          }
        }),
    [enabled, maxSlideX, onCommit, slideX, lastStep],
  )

  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: slideX.value }],
  }))

  const fillStyle = useAnimatedStyle(() => ({
    width: slideX.value + THUMB_WIDTH + TRACK_PADDING,
    opacity: interpolate(slideX.value, [0, maxSlideX], [0.22, 0.92], Extrapolation.CLAMP),
  }))

  const hintStyle = useAnimatedStyle(() => ({
    opacity: interpolate(slideX.value, [0, maxSlideX * 0.45], [1, 0.12], Extrapolation.CLAMP),
  }))

  return (
    <View
      testID="slide-to-eject-track"
      onLayout={handleLayout}
      style={[styles.track, !enabled && styles.trackDisabled]}
    >
      <Animated.View style={[styles.fill, fillStyle]} pointerEvents="none" />
      <Animated.Text style={[styles.hint, hintStyle]} numberOfLines={1} pointerEvents="none">
        {label}
      </Animated.Text>
      <GestureDetector gesture={panGesture}>
        <Animated.View style={[styles.thumb, thumbStyle]}>
          <Text style={styles.thumbText}>E0 →</Text>
        </Animated.View>
      </GestureDetector>
    </View>
  )
})

// Isolated 1s freshness countdown so parent EjectScreen never re-renders every second
export const QuoteFreshnessBar = React.memo(function QuoteFreshnessBar({
  dataUpdatedAt,
  intervalSeconds = 25,
  isFetching,
}: {
  readonly dataUpdatedAt: number
  readonly intervalSeconds?: number
  readonly isFetching: boolean
}) {
  const [remaining, setRemaining] = useState(intervalSeconds)

  useEffect(() => {
    const compute = () => {
      if (!dataUpdatedAt) return intervalSeconds
      const elapsed = Math.floor((Date.now() - dataUpdatedAt) / 1000)
      return Math.max(0, intervalSeconds - (elapsed % intervalSeconds))
    }
    setRemaining(compute())
    const timer = setInterval(() => {
      setRemaining(compute())
    }, 1000)
    return () => clearInterval(timer)
  }, [dataUpdatedAt, intervalSeconds])

  return <Text style={styles.freshnessText}>{isFetching ? 'Refreshing…' : `Live • ${remaining}s`}</Text>
})

const styles = StyleSheet.create({
  track: {
    height: 62,
    borderRadius: 31,
    backgroundColor: Theme.status.redDeep,
    borderColor: Theme.status.redBorder,
    borderWidth: 1.5,
    justifyContent: 'center',
    paddingHorizontal: TRACK_PADDING,
    overflow: 'hidden',
  },
  trackDisabled: {
    opacity: 0.42,
  },
  fill: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    backgroundColor: Theme.status.red,
    borderRadius: 31,
  },
  hint: {
    position: 'absolute',
    left: THUMB_WIDTH + 14,
    right: 16,
    textAlign: 'center',
    color: '#FECACA',
    fontWeight: '800',
    fontSize: 12,
    letterSpacing: 0.7,
  },
  thumb: {
    width: THUMB_WIDTH,
    height: 50,
    borderRadius: 25,
    backgroundColor: Theme.status.red,
    justifyContent: 'center',
    alignItems: 'center',
    shadowColor: Theme.status.red,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.5,
    shadowRadius: 8,
    elevation: 4,
  },
  thumbText: {
    color: '#FFFFFF',
    fontWeight: '900',
    fontSize: 14,
    letterSpacing: 0.4,
  },
  freshnessText: {
    color: Theme.text.secondary,
    fontSize: 11,
    fontWeight: '600',
    ...TABULAR_NUMS,
  },
})
