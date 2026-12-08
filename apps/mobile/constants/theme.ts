import { Platform, type TextStyle } from 'react-native'

export const Theme = {
  bg: {
    canvas: '#06080D',
    surface: '#0D121B',
    elevated: '#151C28',
    glass: 'rgba(255, 255, 255, 0.04)',
    glassHover: 'rgba(255, 255, 255, 0.07)',
  },
  border: {
    hairline: 'rgba(255, 255, 255, 0.08)',
    active: 'rgba(255, 255, 255, 0.16)',
    subtle: 'rgba(255, 255, 255, 0.05)',
  },
  text: {
    primary: '#F1F5F9',
    secondary: '#94A3B8',
    muted: '#526075',
    inverse: '#06080D',
  },
  accent: {
    lime: '#ACF47D',
    limeSoft: 'rgba(172, 244, 125, 0.12)',
    limeBorder: 'rgba(172, 244, 125, 0.32)',
  },
  status: {
    safe: '#22C55E',
    safeSoft: 'rgba(34, 197, 94, 0.12)',
    safeBorder: 'rgba(34, 197, 94, 0.34)',
    amber: '#F59E0B',
    amberSoft: 'rgba(245, 158, 11, 0.14)',
    amberBorder: 'rgba(245, 158, 11, 0.38)',
    red: '#EF4444',
    redBright: '#FF3B5C',
    redSoft: 'rgba(239, 68, 68, 0.15)',
    redDeep: '#1E080B',
    redBorder: 'rgba(239, 68, 68, 0.45)',
    neutral: '#94A3B8',
    neutralSoft: 'rgba(148, 163, 184, 0.12)',
    neutralBorder: 'rgba(148, 163, 184, 0.24)',
  },
  radius: {
    sm: 10,
    md: 12,
    lg: 16,
    xl: 20,
    sheet: 24,
    pill: 999,
  },
} as const

export const MONO_FONT = Platform.select({
  android: 'monospace',
  ios: 'Menlo',
  default: 'monospace',
})

export const TABULAR_NUMS: TextStyle = {
  fontVariant: ['tabular-nums'],
}

export const STATUS_PALETTE: Record<string, { bg: string; text: string; border: string; dot: string }> = {
  GREEN: {
    bg: Theme.status.safeSoft,
    text: Theme.status.safe,
    border: Theme.status.safeBorder,
    dot: Theme.status.safe,
  },
  Green: {
    bg: Theme.status.safeSoft,
    text: Theme.status.safe,
    border: Theme.status.safeBorder,
    dot: Theme.status.safe,
  },
  AMBER: {
    bg: Theme.status.amberSoft,
    text: Theme.status.amber,
    border: Theme.status.amberBorder,
    dot: Theme.status.amber,
  },
  Amber: {
    bg: Theme.status.amberSoft,
    text: Theme.status.amber,
    border: Theme.status.amberBorder,
    dot: Theme.status.amber,
  },
  RED: {
    bg: Theme.status.redSoft,
    text: Theme.status.red,
    border: Theme.status.redBorder,
    dot: Theme.status.red,
  },
  Red: {
    bg: Theme.status.redSoft,
    text: Theme.status.red,
    border: Theme.status.redBorder,
    dot: Theme.status.red,
  },
  EJECTING: {
    bg: Theme.status.redSoft,
    text: Theme.status.redBright,
    border: Theme.status.redBorder,
    dot: Theme.status.redBright,
  },
  Ejecting: {
    bg: Theme.status.redSoft,
    text: Theme.status.redBright,
    border: Theme.status.redBorder,
    dot: Theme.status.redBright,
  },
  EJECTED: {
    bg: Theme.status.neutralSoft,
    text: Theme.status.neutral,
    border: Theme.status.neutralBorder,
    dot: Theme.status.neutral,
  },
  Ejected: {
    bg: Theme.status.neutralSoft,
    text: Theme.status.neutral,
    border: Theme.status.neutralBorder,
    dot: Theme.status.neutral,
  },
}

// Well-known CoinGecko CDN token logos as instant fallbacks when telemetry imageUrl is absent
export const KNOWN_TOKEN_LOGOS: Record<string, string> = {
  '11111111111111111111111111111111': 'https://coin-images.coingecko.com/coins/images/4128/small/solana.png',
  So11111111111111111111111111111111111111112: 'https://coin-images.coingecko.com/coins/images/4128/small/solana.png',
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'https://coin-images.coingecko.com/coins/images/6319/small/usdc.png',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'https://coin-images.coingecko.com/coins/images/325/small/Tether.png',
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: 'https://coin-images.coingecko.com/coins/images/28600/small/bonk.jpg',
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm:
    'https://coin-images.coingecko.com/coins/images/33566/small/dogwifhat.jpg',
  '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr':
    'https://coin-images.coingecko.com/coins/images/33760/small/image.jpg',
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: 'https://coin-images.coingecko.com/coins/images/34188/small/jup.png',
  A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6:
    'https://coin-images.coingecko.com/coins/images/31700/small/usdy_%281%29.png',
}

export function formatUsd(val: number): string {
  if (!Number.isFinite(val)) return '0.00'
  return val.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

export function formatCompactUsd(val: number): string {
  if (!Number.isFinite(val)) return '$0'
  if (val >= 1_000_000_000) return `$${(val / 1_000_000_000).toFixed(2)}B`
  if (val >= 1_000_000) return `$${(val / 1_000_000).toFixed(2)}M`
  if (val >= 1_000) return `$${Math.round(val).toLocaleString('en-US')}`
  return `$${formatUsd(val)}`
}

export function formatUiAmount(val: number): string {
  if (!Number.isFinite(val)) return '0'
  if (val >= 1_000_000) {
    return `${(val / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 2 })}M`
  }
  if (val >= 1_000) {
    return val.toLocaleString('en-US', { maximumFractionDigits: 2 })
  }
  if (val >= 1) {
    return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
  }
  return val.toLocaleString('en-US', { maximumFractionDigits: 6 })
}

const SUBSCRIPT_DIGITS = ['₀', '₁', '₂', '₃', '₄', '₅', '₆', '₇', '₈', '₉']

function toSubscript(n: number): string {
  return String(n)
    .split('')
    .map((ch) => SUBSCRIPT_DIGITS[Number(ch)] ?? ch)
    .join('')
}

export function formatMicroPrice(price: number): string {
  if (!Number.isFinite(price) || price <= 0) return '$0.00'
  if (price >= 1) {
    return `$${price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`
  }
  if (price >= 0.001) {
    return `$${price.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`
  }
  const fixed = price.toFixed(12)
  const match = fixed.match(/^0\.(0+)(\d{1,4})/)
  if (match) {
    const zeros = match[1]!.length
    const sig = match[2]!
    if (zeros >= 4) {
      return `$0.0${toSubscript(zeros)}${sig}`
    }
    return `$0.${match[1]}${sig}`
  }
  return `$${price.toFixed(8)}`
}

export function formatDeltaPct(pct: number): string {
  if (!Number.isFinite(pct)) return '0.00%'
  const sign = pct > 0 ? '+' : ''
  return `${sign}${pct.toFixed(2)}%`
}
