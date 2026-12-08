'use no memo'
import React from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import type { WidgetTaskHandlerProps } from 'react-native-android-widget'
import { AppConfig } from '@/constants/app-config'
import { Exit0ShieldWidget, type Exit0WidgetData } from './Exit0ShieldWidget'

export const EXIT0_WIDGET_STORAGE_KEY = 'exit0:widget:latest'
export const EXIT0_WALLET_ADDRESS_KEY = 'exit0:wallet:address'

const WIDGET_FETCH_TIMEOUT_MS = 5000

async function fetchSummaryWithTimeout(wallet: string): Promise<Partial<Exit0WidgetData> | null> {
  if (!AppConfig.apiBaseUrl) return null
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), WIDGET_FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(`${AppConfig.apiBaseUrl}/v1/wallet/${encodeURIComponent(wallet)}/summary`, {
      signal: controller.signal,
    })
    if (!res.ok) return null
    const body = (await res.json()) as Partial<Exit0WidgetData>
    return body
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export async function widgetTaskHandler(props: WidgetTaskHandlerProps) {
  let data: Partial<Exit0WidgetData> = {}
  try {
    const raw = await AsyncStorage.getItem(EXIT0_WIDGET_STORAGE_KEY)
    if (raw) {
      data = JSON.parse(raw) as Partial<Exit0WidgetData>
    }
  } catch {
    // Fallback to default widget snapshot
  }

  try {
    const wallet = await AsyncStorage.getItem(EXIT0_WALLET_ADDRESS_KEY)
    if (wallet) {
      const fresh = await fetchSummaryWithTimeout(wallet)
      if (fresh) {
        data = { ...data, ...fresh }
        await AsyncStorage.setItem(EXIT0_WIDGET_STORAGE_KEY, JSON.stringify(data))
      }
    }
  } catch {
    // Keep cached AsyncStorage snapshot when offline or timed out
  }

  switch (props.widgetAction) {
    case 'WIDGET_ADDED':
    case 'WIDGET_UPDATE':
    case 'WIDGET_RESIZED':
      props.renderWidget(<Exit0ShieldWidget {...data} />)
      break
    default:
      break
  }
}
