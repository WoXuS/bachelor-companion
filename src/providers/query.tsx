'use client'

import { QueryClient, QueryClientProvider, notifyManager } from '@tanstack/react-query'
import { ReactNode, useState } from 'react'

notifyManager.setScheduler(queueMicrotask)

export function QueryProvider({ children }: { children: ReactNode }) {
    const [queryClient] = useState(() => new QueryClient())

    return (
        <QueryClientProvider client={queryClient}>
            {children}
        </QueryClientProvider>
    )
}
