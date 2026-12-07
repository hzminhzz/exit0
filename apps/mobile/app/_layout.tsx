import * as Notifications from 'expo-notifications'
import { ShareIntentProvider, useShareIntentContext } from 'expo-share-intent'
import { Stack, useRouter } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import React, { useCallback, useEffect, useRef } from 'react'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import 'react-native-reanimated'
import { AppProviders } from '@/components/app-providers'
import { acknowledgeAlarm, loadSavedSession } from '@/lib/api'
import { ACTION_SILENCE_ALARM, configureCriticalNotifications } from '@/lib/notifications'
import { parseShareTarget } from '@/lib/share-parser'

function IntentAndNotificationBridge() {
  const router = useRouter()
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntentContext()
  const handledNotificationsRef = useRef<Set<string>>(new Set())

  const handleNotificationResponse = useCallback(
    async (response: Notifications.NotificationResponse | null) => {
      if (!response) return
      const reqId = response.notification.request.identifier
      if (handledNotificationsRef.current.has(reqId)) return
      handledNotificationsRef.current.add(reqId)

      const data = response.notification.request.content.data as {
        mint?: string
        symbol?: string
        status?: string
        isDrill?: boolean
        isSimulated?: boolean
        simMode?: string
      }
      if (!data?.mint) return

      if (response.actionIdentifier === ACTION_SILENCE_ALARM) {
        const session = await loadSavedSession()
        if (session) {
          await acknowledgeAlarm(session.token, {
            mint: data.mint,
            isDrill: Boolean(data.isDrill),
            isSimulated: Boolean(data.isSimulated),
          }).catch(() => undefined)
        }
        return
      }

      router.push({
        pathname: '/eject/[mint]',
        params: {
          mint: data.mint,
          drill: data.isDrill ? '1' : '0',
          sim: data.isSimulated && !data.isDrill ? '1' : '0',
          mode: data.simMode ?? '',
          status: data.status ?? 'Red',
          symbol: data.symbol ?? '',
        },
      })
    },
    [router],
  )

  useEffect(() => {
    void configureCriticalNotifications()
    void Notifications.getLastNotificationResponseAsync().then((last) => {
      void handleNotificationResponse(last)
    })
  }, [handleNotificationResponse])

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
      void handleNotificationResponse(response)
    })
    return () => sub.remove()
  }, [handleNotificationResponse])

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
