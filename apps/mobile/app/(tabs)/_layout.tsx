import { Tabs } from 'expo-router'
import React from 'react'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { SandboxGlyph, ScanGlyph, ShieldGlyph } from '@/components/icons'
import { Theme } from '@/constants/theme'

export default function TabsLayout() {
  const insets = useSafeAreaInsets()
  const bottomPad = Math.max(insets.bottom, 10)

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          backgroundColor: '#0A0E16',
          borderTopColor: Theme.border.hairline,
          borderTopWidth: 1,
          height: 58 + bottomPad,
          paddingTop: 8,
          paddingBottom: bottomPad,
        },
        tabBarActiveTintColor: Theme.accent.lime,
        tabBarInactiveTintColor: Theme.text.muted,
        tabBarLabelStyle: {
          fontSize: 11,
          fontWeight: '700',
          letterSpacing: 0.2,
          marginTop: 2,
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Shield',
          tabBarIcon: ({ color }) => <ShieldGlyph color={String(color ?? Theme.text.muted)} size={20} />,
        }}
      />
      <Tabs.Screen
        name="scan"
        options={{
          title: 'Scan',
          tabBarIcon: ({ color }) => <ScanGlyph color={String(color ?? Theme.text.muted)} size={20} />,
        }}
      />
      <Tabs.Screen
        name="sandbox"
        options={{
          title: 'Sandbox',
          tabBarIcon: ({ color }) => <SandboxGlyph color={String(color ?? Theme.text.muted)} size={20} />,
        }}
      />
    </Tabs>
  )
}
