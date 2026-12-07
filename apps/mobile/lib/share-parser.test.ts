import { describe, expect, it } from 'vitest'
import { parseShareTarget } from './share-parser'

const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'
const POOL = '5zpyutJu9ee6jFymDGoK7F6S5Kczqtc9FomP3ueKuyA9'

describe('parseShareTarget', () => {
  it('parses raw Solana base58 addresses', () => {
    expect(parseShareTarget(BONK)).toEqual({ address: BONK, source: 'raw', isPoolHint: false })
  })

  it('parses Pump.fun, Birdeye, Solscan, and Jupiter token URLs', () => {
    expect(parseShareTarget(`https://pump.fun/coin/${BONK}`)).toEqual({
      address: BONK,
      source: 'pump.fun',
      isPoolHint: false,
    })
    expect(parseShareTarget(`https://birdeye.so/token/${BONK}?chain=solana`)).toEqual({
      address: BONK,
      source: 'birdeye',
      isPoolHint: false,
    })
    expect(parseShareTarget(`https://solscan.io/token/${BONK}`)).toEqual({
      address: BONK,
      source: 'solscan',
      isPoolHint: false,
    })
    expect(parseShareTarget(`https://jup.ag/swap/SOL-${BONK}`)).toEqual({
      address: BONK,
      source: 'jupiter',
      isPoolHint: false,
    })
  })

  it('flags Dexscreener and GeckoTerminal pool URLs with isPoolHint: true', () => {
    expect(parseShareTarget(`https://dexscreener.com/solana/${POOL}`)).toEqual({
      address: POOL,
      source: 'dexscreener',
      isPoolHint: true,
    })
    expect(parseShareTarget(`https://www.geckoterminal.com/solana/pools/${POOL}`)).toEqual({
      address: POOL,
      source: 'geckoterminal',
      isPoolHint: true,
    })
  })

  it('returns null for non-Solana text', () => {
    expect(parseShareTarget('hello world 123')).toBeNull()
  })
})
