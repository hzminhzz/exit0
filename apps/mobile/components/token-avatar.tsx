import { Image } from 'expo-image'
import React, { useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { KNOWN_TOKEN_LOGOS, Theme } from '@/constants/theme'

interface TokenAvatarProps {
  readonly mint: string
  readonly symbol: string
  readonly imageUrl?: string | null
  readonly size?: number
  readonly ringColor?: string
}

const AVATAR_TINTS = [
  { bg: 'rgba(172, 244, 125, 0.14)', text: '#ACF47D' },
  { bg: 'rgba(56, 189, 248, 0.14)', text: '#38BDF8' },
  { bg: 'rgba(245, 158, 11, 0.14)', text: '#F59E0B' },
  { bg: 'rgba(239, 68, 68, 0.14)', text: '#F87171' },
  { bg: 'rgba(34, 197, 94, 0.14)', text: '#4ADE80' },
]

function hashSymbol(sym: string): number {
  let h = 0
  for (let i = 0; i < sym.length; i += 1) {
    h = (h * 31 + sym.charCodeAt(i)) | 0
  }
  return Math.abs(h)
}

export const TokenAvatar = React.memo(function TokenAvatar({
  mint,
  symbol,
  imageUrl,
  size = 38,
  ringColor,
}: TokenAvatarProps) {
  const [imgFailed, setImgFailed] = useState(false)
  const resolvedUri = !imgFailed ? imageUrl || KNOWN_TOKEN_LOGOS[mint] || null : null
  const cleanSym = symbol.replace(/^\[[^\]]+\]\s*/, '').trim() || '?'
  const initials = cleanSym.slice(0, 2).toUpperCase()
  const tint = AVATAR_TINTS[hashSymbol(cleanSym) % AVATAR_TINTS.length]!

  return (
    <View
      style={[
        styles.wrapper,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: resolvedUri ? Theme.bg.elevated : tint.bg,
          borderColor: ringColor ?? Theme.border.hairline,
          borderWidth: ringColor ? 1.5 : 1,
        },
      ]}
    >
      {resolvedUri ? (
        <Image
          source={{ uri: resolvedUri }}
          style={{ width: size - 4, height: size - 4, borderRadius: (size - 4) / 2 }}
          contentFit="cover"
          cachePolicy="memory-disk"
          transition={120}
          onError={() => setImgFailed(true)}
        />
      ) : (
        <Text style={[styles.initials, { color: tint.text, fontSize: Math.round(size * 0.34) }]}>{initials}</Text>
      )}
    </View>
  )
})

const styles = StyleSheet.create({
  wrapper: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  initials: {
    fontWeight: '800',
    letterSpacing: 0.4,
  },
})
