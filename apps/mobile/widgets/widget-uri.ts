export interface Exit0WidgetData {
  status: 'GREEN' | 'AMBER' | 'RED' | 'EJECTING' | 'EJECTED'
  pnl24hUsd: string
  riskiestSymbol: string
  riskiestRawSymbol?: string
  riskiestMint?: string
  riskiestStatus?: string
  riskiestIsDrill?: boolean
  riskiestIsSimulated?: boolean
  riskiestSimMode?: 'synthetic' | 'shadow' | null
  riskiestDetail: string
  updatedLabel: string
}

export function buildWidgetEjectUri(data: Partial<Exit0WidgetData>): string | undefined {
  if (!data.riskiestMint) return undefined
  const isDrill = Boolean(data.riskiestIsDrill || data.riskiestSymbol?.startsWith('[DRILL]'))
  const isSim = !isDrill && Boolean(data.riskiestIsSimulated || data.riskiestSimMode)
  const cleanSymbol =
    data.riskiestRawSymbol || (data.riskiestSymbol ?? '').replace(/^\[(DRILL|SYNTH|SHADOW)\]\s*/i, '').trim()
  const params = new URLSearchParams({
    drill: isDrill ? '1' : '0',
    sim: isSim ? '1' : '0',
    mode: data.riskiestSimMode ?? '',
    status: data.riskiestStatus || (data.status === 'AMBER' ? 'Amber' : 'Red'),
    symbol: cleanSymbol,
    reason: data.riskiestDetail ?? '',
  })
  return `exit0://eject/${encodeURIComponent(data.riskiestMint)}?${params.toString()}`
}
