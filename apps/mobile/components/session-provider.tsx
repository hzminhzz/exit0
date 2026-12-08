import AsyncStorage from '@react-native-async-storage/async-storage'
import { useQueryClient } from '@tanstack/react-query'
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type PropsWithChildren,
} from 'react'
import { useSeekerWallet } from '@/components/seeker-wallet-provider'
import { clearSession, loadSavedSession, saveSession, type Exit0Session, type WalletPositionsResponse } from '@/lib/api'

const POSITIONS_CACHE_PREFIX = 'exit0:positions-cache:v1:'
const RECENT_SCANS_KEY = 'exit0:recent-scans:v1'

export interface RecentScanItem {
  readonly mint: string
  readonly symbol: string
  readonly name: string
  readonly verdict: 'Green' | 'Amber' | 'Red'
  readonly imageUrl?: string | null
  readonly scannedAt: number
}

interface SessionContextValue {
  readonly session: Exit0Session | null
  readonly isHydrated: boolean
  readonly setActiveSession: (next: Exit0Session) => Promise<void>
  readonly signOutSession: () => Promise<void>
  readonly persistPositionsSnapshot: (wallet: string, data: WalletPositionsResponse) => void
  readonly recentScans: readonly RecentScanItem[]
  readonly recordRecentScan: (item: RecentScanItem) => void
}

const SessionContext = createContext<SessionContextValue | null>(null)

export function SessionProvider({ children }: PropsWithChildren) {
  const { account } = useSeekerWallet()
  const queryClient = useQueryClient()
  const [session, setSession] = useState<Exit0Session | null>(null)
  const [isHydrated, setIsHydrated] = useState(false)
  const [recentScans, setRecentScans] = useState<readonly RecentScanItem[]>([])

  useEffect(() => {
    let active = true
    void AsyncStorage.getItem(RECENT_SCANS_KEY)
      .then((raw) => {
        if (!active || !raw) return
        const parsed = JSON.parse(raw) as RecentScanItem[]
        if (Array.isArray(parsed)) setRecentScans(parsed.slice(0, 8))
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    let active = true
    void loadSavedSession().then(async (saved) => {
      if (!active) return
      const walletStr = account?.address?.toString() ?? null
      if (saved && walletStr && saved.wallet === walletStr) {
        // Hydrate cached positions into TanStack Query before revealing session (zero blank flash)
        try {
          const cachedRaw = await AsyncStorage.getItem(`${POSITIONS_CACHE_PREFIX}${saved.wallet}`)
          if (cachedRaw && active) {
            const cachedData = JSON.parse(cachedRaw) as WalletPositionsResponse
            queryClient.setQueryData(['wallet-positions', saved.wallet], cachedData)
          }
        } catch {
          // Ignore malformed cache
        }
        if (active) setSession(saved)
      } else if (!walletStr) {
        setSession(null)
      }
      if (active) setIsHydrated(true)
    })
    return () => {
      active = false
    }
  }, [account, queryClient])

  const setActiveSession = useCallback(async (next: Exit0Session) => {
    await saveSession(next)
    setSession(next)
  }, [])

  const signOutSession = useCallback(async () => {
    const prevWallet = session?.wallet
    await clearSession()
    setSession(null)
    if (prevWallet) {
      queryClient.removeQueries({ queryKey: ['wallet-positions', prevWallet] })
      void AsyncStorage.removeItem(`${POSITIONS_CACHE_PREFIX}${prevWallet}`).catch(() => undefined)
    }
  }, [queryClient, session?.wallet])

  const persistPositionsSnapshot = useCallback((wallet: string, data: WalletPositionsResponse) => {
    void AsyncStorage.setItem(`${POSITIONS_CACHE_PREFIX}${wallet}`, JSON.stringify(data)).catch(() => undefined)
  }, [])

  const recordRecentScan = useCallback((item: RecentScanItem) => {
    setRecentScans((prev) => {
      const deduped = [item, ...prev.filter((x) => x.mint !== item.mint)].slice(0, 8)
      void AsyncStorage.setItem(RECENT_SCANS_KEY, JSON.stringify(deduped)).catch(() => undefined)
      return deduped
    })
  }, [])

  const value = useMemo<SessionContextValue>(
    () => ({
      session,
      isHydrated,
      setActiveSession,
      signOutSession,
      persistPositionsSnapshot,
      recentScans,
      recordRecentScan,
    }),
    [session, isHydrated, setActiveSession, signOutSession, persistPositionsSnapshot, recentScans, recordRecentScan],
  )

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useExit0Session(): SessionContextValue {
  const ctx = useContext(SessionContext)
  if (!ctx) {
    throw new Error('useExit0Session must be used inside SessionProvider')
  }
  return ctx
}
