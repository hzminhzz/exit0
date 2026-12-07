import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'

export const EXIT0_CRITICAL_CHANNEL = 'exit0-critical'

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldPlaySound: true,
    shouldSetBadge: true,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
})

export async function configureCriticalNotifications(): Promise<boolean> {
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(EXIT0_CRITICAL_CHANNEL, {
        name: 'Exit0 Critical Threat Alerts',
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 300, 150, 400],
        lightColor: '#EF4444',
        enableLights: true,
        enableVibrate: true,
        bypassDnd: true,
      })
    }
    const { status: existing } = await Notifications.getPermissionsAsync()
    if (existing === 'granted') return true
    const { status } = await Notifications.requestPermissionsAsync()
    return status === 'granted'
  } catch {
    return false
  }
}

export async function fireLocalThreatNotification(params: {
  readonly title: string
  readonly body: string
  readonly mint: string
  readonly isDrill?: boolean
}): Promise<void> {
  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: params.title,
        body: params.body,
        sound: true,
        priority: Notifications.AndroidNotificationPriority.MAX,
        data: {
          mint: params.mint,
          isDrill: Boolean(params.isDrill),
        },
      },
      trigger: Platform.OS === 'android' ? { channelId: EXIT0_CRITICAL_CHANNEL } : null,
    })
  } catch {
    // Non-fatal if permission denied
  }
}
