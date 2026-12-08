import { describe, expect, it } from 'vitest'
import { buildWidgetEjectUri } from './widget-uri'

describe('buildWidgetEjectUri', () => {
  it('preserves drill flag and strips [DRILL] prefix so Fire Drill deep-link never hits live eject', () => {
    const uri = buildWidgetEjectUri({
      status: 'RED',
      riskiestMint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
      riskiestSymbol: '[DRILL] BONK',
      riskiestRawSymbol: 'BONK',
      riskiestIsDrill: true,
      riskiestIsSimulated: true,
      riskiestDetail: 'Simulated Fire Drill — tap to Slide-to-Eject',
    })
    expect(uri).toBeDefined()
    const parsed = new URL(uri!)
    expect(parsed.searchParams.get('drill')).toBe('1')
    expect(parsed.searchParams.get('sim')).toBe('0')
    expect(parsed.searchParams.get('symbol')).toBe('BONK')
    expect(parsed.searchParams.get('reason')).toContain('Simulated Fire Drill')
  })

  it('preserves synthetic/shadow mode params for simulated holdings', () => {
    const uri = buildWidgetEjectUri({
      status: 'RED',
      riskiestMint: '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr',
      riskiestSymbol: '[SYNTH] POPCAT',
      riskiestIsDrill: false,
      riskiestIsSimulated: true,
      riskiestSimMode: 'synthetic',
      riskiestDetail: '42% LP drain',
    })
    const parsed = new URL(uri!)
    expect(parsed.searchParams.get('drill')).toBe('0')
    expect(parsed.searchParams.get('sim')).toBe('1')
    expect(parsed.searchParams.get('mode')).toBe('synthetic')
    expect(parsed.searchParams.get('symbol')).toBe('POPCAT')
  })

  it('returns undefined when no riskiestMint is present', () => {
    expect(buildWidgetEjectUri({ status: 'GREEN', riskiestSymbol: 'SOL' })).toBeUndefined()
  })
})
