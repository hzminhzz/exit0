import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'

export const EXIT0_CRITICAL_CHANNEL = 'exit0-critical-v2'
export const EXIT0_EMERGENCY_CATEGORY = 'exit0-emergency'
export const ACTION_EJECT_USDC = 'EJECT_USDC'
export const ACTION_SILENCE_ALARM = 'SILENCE_ALARM'
const EAS_PROJECT_ID = '7d279390-e48a-4554-a025-508b06f0b98e'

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
        name: 'Exit0 Emergency Siren Alerts',
        importance: Notifications.AndroidImportance.MAX,
        sound: 'exit0_siren.wav',
        vibrationPattern: [0, 500, 150, 500, 150, 800],
        lightColor: '#EF4444',
        enableLights: true,
        enableVibrate: true,
        bypassDnd: true,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
        audioAttributes: {
          usage: Notifications.AndroidAudioUsage.ALARM,
          contentType: Notifications.AndroidAudioContentType.SONIFICATION,
          flags: {
            enforceAudibility: true,
            requestHardwareAudioVideoSynchronization: false,
          },
        },
      })
    }

    await Notifications.setNotificationCategoryAsync(EXIT0_EMERGENCY_CATEGORY, [
      {
        identifier: ACTION_EJECT_USDC,
        buttonTitle: 'EJECT NOW → USDC',
        options: { opensAppToForeground: true },
      },
      {
        identifier: ACTION_SILENCE_ALARM,
        buttonTitle: 'SILENCE SIREN',
        options: { opensAppToForeground: false },
      },
    ])

    const { status: existing } = await Notifications.getPermissionsAsync()
    if (existing === 'granted') return true
    const { status } = await Notifications.requestPermissionsAsync()
    return status === 'granted'
  } catch {
    return false
  }
}

export async function tryGetExpoPushToken(): Promise<string | undefined> {
  try {
    const tokenRes = await Notifications.getExpoPushTokenAsync({ projectId: EAS_PROJECT_ID })
    return tokenRes.data || undefined
  } catch {
    return undefined
  }
}

export interface ThreatNotificationPayload {
  readonly title: string
  readonly body: string
  readonly mint: string
  readonly symbol?: string
  readonly status?: string
  readonly alarm?: 'Silent' | 'Banner' | 'Siren'
  readonly isDrill?: boolean
  readonly isSimulated?: boolean
  readonly simMode?: string
}

export async function fireLocalThreatNotification(params: ThreatNotificationPayload): Promise<void> {
  try {
    const isSiren = params.alarm === 'Siren'
    const scope = params.isDrill ? 'drill' : params.simMode || 'live'
    const identifier = `exit0-${scope}-${params.mint}`
    await Notifications.dismissNotificationAsync(identifier).catch(() => {})
    await Notifications.scheduleNotificationAsync({
      identifier,
      content: {
        title: params.title,
        body: params.body,
        sound: 'exit0_siren.wav',
        sticky: isSiren,
        autoDismiss: !isSiren,
        priority: Notifications.AndroidNotificationPriority.MAX,
        categoryIdentifier: EXIT0_EMERGENCY_CATEGORY,
        data: {
          mint: params.mint,
          symbol: params.symbol ?? '',
          status: params.status ?? 'Red',
          alarm: params.alarm ?? 'Siren',
          reason: params.body,
          isDrill: Boolean(params.isDrill),
          isSimulated: Boolean(params.isSimulated),
          simMode: params.simMode ?? '',
        },
      },
      trigger: Platform.OS === 'android' ? { channelId: EXIT0_CRITICAL_CHANNEL } : null,
    })
  } catch {
    // Non-fatal if permission denied
  }
}

export async function scheduleLockscreenAlarmTest(params: {
  readonly mint: string
  readonly symbol: string
  readonly isDrill?: boolean
  readonly isSimulated?: boolean
  readonly simMode?: string
}): Promise<void> {
  const previousTestId = 'exit0-lockscreen-alarm-test'
  await Notifications.cancelScheduledNotificationAsync(previousTestId).catch(() => {})
  await Notifications.dismissNotificationAsync(previousTestId).catch(() => {})
  const freshId = `${previousTestId}-${Date.now()}`
  await Notifications.scheduleNotificationAsync({
    identifier: freshId,
    content: {
      title: `EXIT0 RED SIREN: ${params.symbol}`,
      body: 'Simulated 48% LP drain — tap EJECT NOW → USDC immediately.',
      sound: 'exit0_siren.wav',
      sticky: true,
      autoDismiss: false,
      priority: Notifications.AndroidNotificationPriority.MAX,
      categoryIdentifier: EXIT0_EMERGENCY_CATEGORY,
      data: {
        mint: params.mint,
        symbol: params.symbol,
        status: 'Red',
        alarm: 'Siren',
        reason: 'Simulated 48% LP drain — tap EJECT NOW → USDC immediately.',
        isDrill: Boolean(params.isDrill),
        isSimulated: Boolean(params.isSimulated),
        simMode: params.simMode ?? '',
      },
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
      seconds: 5,
      channelId: EXIT0_CRITICAL_CHANNEL,
    },
  })
}
