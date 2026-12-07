export type ShareSource = 'pump.fun' | 'dexscreener' | 'birdeye' | 'solscan' | 'jupiter' | 'geckoterminal' | 'raw'

export interface ParsedShareTarget {
  readonly address: string
  readonly source: ShareSource
  readonly isPoolHint: boolean
}

const BASE58_ADDR_RE = /[1-9A-HJ-NP-Za-km-z]{32,44}/g

function firstValidBase58(text: string): string | null {
  const matches = text.match(BASE58_ADDR_RE)
  if (!matches) return null
  return matches.find((m) => m.length >= 32 && m.length <= 44) ?? null
}

export function parseShareTarget(rawInput: string | null | undefined): ParsedShareTarget | null {
  const input = (rawInput ?? '').trim()
  if (!input) return null

  const urlMatch = input.match(/https?:\/\/[^\s]+/i)
  if (urlMatch) {
    try {
      const url = new URL(urlMatch[0])
      const host = url.hostname.toLowerCase()
      const segments = url.pathname.split('/').filter(Boolean)

      if (host.includes('pump.fun')) {
        const addr = segments.find((s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s))
        if (addr) return { address: addr, source: 'pump.fun', isPoolHint: false }
      }
      if (host.includes('dexscreener.com')) {
        const addr = segments.find((s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s))
        if (addr) return { address: addr, source: 'dexscreener', isPoolHint: true }
      }
      if (host.includes('geckoterminal.com')) {
        const addr = segments.find((s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s))
        if (addr) {
          const isPoolHint = segments.includes('pools')
          return { address: addr, source: 'geckoterminal', isPoolHint }
        }
      }
      if (host.includes('birdeye.so')) {
        const addr = segments.find((s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s))
        if (addr) return { address: addr, source: 'birdeye', isPoolHint: false }
      }
      if (host.includes('solscan.io')) {
        const addr = segments.find((s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s))
        if (addr) return { address: addr, source: 'solscan', isPoolHint: false }
      }
      if (host.includes('jup.ag')) {
        const queryMint = url.searchParams.get('outputMint') ?? url.searchParams.get('inputMint')
        if (queryMint && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(queryMint)) {
          return { address: queryMint, source: 'jupiter', isPoolHint: false }
        }
        const swapSeg = segments.find((s) => s.includes('-'))
        if (swapSeg) {
          const parts = swapSeg.split('-').filter((p) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(p))
          const candidate = parts[parts.length - 1]
          if (candidate) return { address: candidate, source: 'jupiter', isPoolHint: false }
        }
        const addr = segments.find((s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s))
        if (addr) return { address: addr, source: 'jupiter', isPoolHint: false }
      }
    } catch {
      // Fall through to raw base58 extraction
    }
  }

  const rawAddr = firstValidBase58(input)
  if (!rawAddr) return null
  return { address: rawAddr, source: 'raw', isPoolHint: false }
}
