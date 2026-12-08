import React from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { Platform } from 'react-native'
import { requestWidgetUpdate } from 'react-native-android-widget'
import type { WalletShieldSummary } from './api'
import { Exit0ShieldWidget, type Exit0WidgetData } from '@/widgets/Exit0ShieldWidget'
import { EXIT0_WIDGET_STORAGE_KEY } from '@/widgets/widget-task-handler'

let lastSyncedKey = ''

export async function syncAndroidWidget(
  summary: WalletShieldSummary,
  options?: { readonly force?: boolean },
): Promise<void> {
  const widgetData: Exit0WidgetData = {
    status: summary.status,
    pnl24hUsd: summary.pnl24hUsd,
    riskiestSymbol: summary.riskiestSymbol,
    riskiestRawSymbol: summary.riskiestRawSymbol ?? undefined,
    riskiestMint: summary.riskiestMint ?? undefined,
    riskiestStatus: summary.riskiestStatus,
    riskiestIsDrill: summary.riskiestIsDrill,
    riskiestIsSimulated: summary.riskiestIsSimulated,
    riskiestSimMode: summary.riskiestSimMode ?? null,
    riskiestDetail: summary.riskiestDetail,
    updatedLabel: summary.updatedLabel || 'Data by CoinGecko API',
  }

  const nextKey = JSON.stringify(widgetData)
  if (!options?.force && nextKey === lastSyncedKey) return

  try {
    await AsyncStorage.setItem(EXIT0_WIDGET_STORAGE_KEY, nextKey)
    if (Platform.OS === 'android') {
      await requestWidgetUpdate({
        widgetName: 'Exit0Shield',
        renderWidget: () => React.createElement(Exit0ShieldWidget, widgetData),
      })
    }
    lastSyncedKey = nextKey
  } catch {
    // Widget may not be pinned on home screen yet
  }
}
