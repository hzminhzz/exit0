import * as Notifications from 'expo-notifications'
import { ShareIntentProvider, useShareIntentContext } from 'expo-share-intent'
import { Stack, useRouter } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import React, { useEffect } from 'react'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import 'react-native-reanimated'
import { AppProviders } from '@/components/app-providers'
import { configureCriticalNotifications } from '@/lib/notifications'
import { parseShareTarget } from '@/lib/share-parser'

function IntentAndNotificationBridge() {
  const router = useRouter()
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntentContext()

  useEffect(() => {
    void configureCriticalNotifications()
  }, [])

  useEffect(() => {
    if (!hasShareIntent) return
    const raw = shareIntent.webUrl || shareIntent.text || ''
    const parsed = parseShareTarget(raw)
    resetShareIntent()
    if (parsed) {
      router.push({
        pathname: '/scan/[mint]',
        params: {
          mint: parsed.address,
          pool: parsed.isPoolHint ? '1' : '0',
          source: parsed.source,
        },
      })
    }
  }, [hasShareIntent, resetShareIntent, router, shareIntent])

  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      const data = response.notification.request.content.data as {
        mint?: string
        isDrill?: boolean
      }
      if (data?.mint) {
        router.push({
          pathname: '/eject/[mint]',
          params: {
            mint: data.mint,
            drill: data.isDrill ? '1' : '0',
          },
        })
      }
    })
    return () => sub.remove()
  }, [router])

  return null
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: '#090D16' }}>
      <ShareIntentProvider>
        <AppProviders>
          <IntentAndNotificationBridge />
          <Stack
            screenOptions={{
              headerStyle: { backgroundColor: '#090D16' },
              headerTintColor: '#F8FAFC',
              contentStyle: { backgroundColor: '#090D16' },
            }}
          >
            <Stack.Screen name="index" options={{ headerShown: false }} />
            <Stack.Screen name="eject/[mint]" options={{ title: 'Emergency Eject' }} />
            <Stack.Screen name="scan/[mint]" options={{ title: 'Token Scan' }} />
          </Stack>
          <StatusBar style="light" />
        </AppProviders>
      </ShareIntentProvider>
    </GestureHandlerRootView>
  )
}
