import React from 'react'
import { FlexWidget, TextWidget } from 'react-native-android-widget'

export interface Exit0WidgetData {
  status: 'GREEN' | 'AMBER' | 'RED' | 'EJECTING' | 'EJECTED'
  pnl24hUsd: string
  riskiestSymbol: string
  riskiestMint?: string
  riskiestDetail: string
  updatedLabel: string
}

const STATUS_BG: Record<Exit0WidgetData['status'], `#${string}`> = {
  GREEN: '#064E3B',
  AMBER: '#78350F',
  RED: '#7F1D1D',
  EJECTING: '#7F1D1D',
  EJECTED: '#1E293B',
}

const STATUS_ACCENT: Record<Exit0WidgetData['status'], `#${string}`> = {
  GREEN: '#34D399',
  AMBER: '#FBBF24',
  RED: '#F87171',
  EJECTING: '#FCA5A5',
  EJECTED: '#94A3B8',
}

export function Exit0ShieldWidget({
  status = 'GREEN',
  pnl24hUsd = '+$0.00 (24h)',
  riskiestSymbol = 'SOL',
  riskiestMint,
  riskiestDetail = 'Monitoring active',
  updatedLabel = 'Data by CoinGecko API',
}: Partial<Exit0WidgetData>) {
  const shouldOpenEject = Boolean(riskiestMint) && (status === 'AMBER' || status === 'RED' || status === 'EJECTING')

  return (
    <FlexWidget
      clickAction={shouldOpenEject ? 'OPEN_URI' : 'OPEN_APP'}
      clickActionData={
        shouldOpenEject && riskiestMint ? { uri: `exit0://eject/${encodeURIComponent(riskiestMint)}` } : undefined
      }
      style={{
        height: 'match_parent',
        width: 'match_parent',
        backgroundColor: '#090D16',
        borderRadius: 16,
        padding: 14,
        flexDirection: 'column',
        justifyContent: 'space-between',
      }}
    >
      <FlexWidget
        style={{
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'center',
          width: 'match_parent',
        }}
      >
        <FlexWidget
          style={{
            backgroundColor: STATUS_BG[status],
            borderRadius: 8,
            paddingHorizontal: 10,
            paddingVertical: 4,
          }}
        >
          <TextWidget
            text={`E0: ${status}`}
            style={{ fontSize: 12, fontWeight: '700', color: STATUS_ACCENT[status] }}
          />
        </FlexWidget>
        <TextWidget text={pnl24hUsd} style={{ fontSize: 13, fontWeight: '600', color: '#E2E8F0' }} />
      </FlexWidget>

      <FlexWidget style={{ flexDirection: 'column' }}>
        <TextWidget text={`Watch: ${riskiestSymbol}`} style={{ fontSize: 15, fontWeight: '700', color: '#F8FAFC' }} />
        <TextWidget text={riskiestDetail} style={{ fontSize: 12, color: '#94A3B8' }} />
      </FlexWidget>

      <TextWidget text={updatedLabel} style={{ fontSize: 10, color: '#64748B' }} />
    </FlexWidget>
  )
}
