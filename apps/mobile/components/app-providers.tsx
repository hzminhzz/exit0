import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { PropsWithChildren } from 'react'
import { SeekerWalletProvider } from '@/components/seeker-wallet-provider'
import { SessionProvider } from '@/components/session-provider'
import { AppConfig } from '@/constants/app-config'
import { NetworkProvider } from '@/features/network/network-provider'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 2000,
    },
  },
})

export function AppProviders({ children }: PropsWithChildren) {
  return (
    <QueryClientProvider client={queryClient}>
      <NetworkProvider
        networks={AppConfig.networks}
        render={({ selectedNetwork }) => (
          <SeekerWalletProvider cluster={selectedNetwork} identity={AppConfig.identity}>
            <SessionProvider>{children}</SessionProvider>
          </SeekerWalletProvider>
        )}
      />
    </QueryClientProvider>
  )
}
