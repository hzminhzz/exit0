import React from 'react'
import { StyleSheet, View } from 'react-native'

interface GlyphProps {
  readonly color: string
  readonly size?: number
}

export function ShieldGlyph({ color, size = 20 }: GlyphProps) {
  const s = size
  return (
    <View style={[styles.center, { width: s, height: s }]}>
      <View
        style={{
          width: s * 0.72,
          height: s * 0.82,
          borderWidth: 2,
          borderColor: color,
          borderTopLeftRadius: s * 0.14,
          borderTopRightRadius: s * 0.14,
          borderBottomLeftRadius: s * 0.42,
          borderBottomRightRadius: s * 0.42,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <View
          style={{
            width: s * 0.24,
            height: s * 0.24,
            borderRadius: 999,
            backgroundColor: color,
          }}
        />
      </View>
    </View>
  )
}

export function ScanGlyph({ color, size = 20 }: GlyphProps) {
  const s = size
  const arm = s * 0.28
  return (
    <View style={{ width: s, height: s }}>
      <View
        style={{
          position: 'absolute',
          top: 1,
          left: 1,
          width: arm,
          height: arm,
          borderTopWidth: 2,
          borderLeftWidth: 2,
          borderColor: color,
          borderTopLeftRadius: 3,
        }}
      />
      <View
        style={{
          position: 'absolute',
          top: 1,
          right: 1,
          width: arm,
          height: arm,
          borderTopWidth: 2,
          borderRightWidth: 2,
          borderColor: color,
          borderTopRightRadius: 3,
        }}
      />
      <View
        style={{
          position: 'absolute',
          bottom: 1,
          left: 1,
          width: arm,
          height: arm,
          borderBottomWidth: 2,
          borderLeftWidth: 2,
          borderColor: color,
          borderBottomLeftRadius: 3,
        }}
      />
      <View
        style={{
          position: 'absolute',
          bottom: 1,
          right: 1,
          width: arm,
          height: arm,
          borderBottomWidth: 2,
          borderRightWidth: 2,
          borderColor: color,
          borderBottomRightRadius: 3,
        }}
      />
      <View
        style={{
          position: 'absolute',
          top: s / 2 - 1,
          left: 3,
          right: 3,
          height: 2,
          borderRadius: 1,
          backgroundColor: color,
          opacity: 0.85,
        }}
      />
    </View>
  )
}

export function SandboxGlyph({ color, size = 20 }: GlyphProps) {
  const s = size
  return (
    <View style={[styles.center, { width: s, height: s, gap: 3 }]}>
      {[0.25, 0.72, 0.45].map((pos, idx) => (
        <View
          key={idx}
          style={{
            width: s * 0.82,
            height: 2,
            backgroundColor: color,
            borderRadius: 1,
            justifyContent: 'center',
          }}
        >
          <View
            style={{
              position: 'absolute',
              left: `${pos * 72}%`,
              width: 5,
              height: 5,
              borderRadius: 3,
              backgroundColor: color,
            }}
          />
        </View>
      ))}
    </View>
  )
}

export function ChevronRightGlyph({ color, size = 14 }: GlyphProps) {
  const leg = size * 0.52
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: leg,
          height: leg,
          borderTopWidth: 2,
          borderRightWidth: 2,
          borderColor: color,
          transform: [{ rotate: '45deg' }, { translateX: -1.5 }],
        }}
      />
    </View>
  )
}

export function ChevronDownGlyph({ color, size = 14, rotated = false }: GlyphProps & { readonly rotated?: boolean }) {
  const leg = size * 0.5
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: leg,
          height: leg,
          borderBottomWidth: 2,
          borderRightWidth: 2,
          borderColor: color,
          transform: [{ rotate: rotated ? '225deg' : '45deg' }, { translateY: rotated ? 1.5 : -1.5 }],
        }}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  center: {
    alignItems: 'center',
    justifyContent: 'center',
  },
})
