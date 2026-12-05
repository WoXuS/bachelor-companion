'use client'

import * as React from 'react'
import {usePathname} from 'next/navigation'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {toast} from 'sonner'
import {Compass} from 'lucide-react'
import {apiGet} from '@/lib/api-client'
import {describeNextReset} from '@/lib/demo'
import {queryKeys} from '@/hooks/queries'
import {DemoTour, recordVisit} from '@/components/demo/DemoTour'

type DemoStatus = {demo: boolean; lastResetAt: string | null}

function useNow(intervalMs: number) {
    const [now, setNow] = React.useState(() => Date.now())
    React.useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), intervalMs)
        return () => clearInterval(id)
    }, [intervalMs])
    return now
}

export function DemoBanner() {
    const qc = useQueryClient()
    const pathname = usePathname()
    const now = useNow(30_000)
    const [tourOpen, setTourOpen] = React.useState(false)
    const [height, setHeight] = React.useState(48)
    const seenReset = React.useRef<string | null>(null)
    const bannerRef = React.useRef<HTMLDivElement>(null)

    const {data} = useQuery({
        queryKey: queryKeys.demoStatus,
        queryFn: () => apiGet<DemoStatus>('/api/demo/status'),
        refetchInterval: 60_000,
    })

    React.useEffect(() => {
        if (data?.demo) recordVisit(pathname)
    }, [data?.demo, pathname])

    React.useEffect(() => {
        const last = data?.lastResetAt ?? null
        if (last && seenReset.current && last !== seenReset.current) {
            qc.invalidateQueries({predicate: (q) => q.queryKey[0] !== queryKeys.demoStatus[0]})
            toast.info('The demo data was just reset.')
        }
        if (last) seenReset.current = last
    }, [data?.lastResetAt, qc])

    React.useEffect(() => {
        const el = bannerRef.current
        if (!el) return
        const observer = new ResizeObserver(() => setHeight(el.offsetHeight))
        observer.observe(el)
        return () => observer.disconnect()
    }, [data?.demo])

    if (!data?.demo) return null

    return (
        <>
            <div style={{height}} aria-hidden/>
            <div ref={bannerRef} className="fixed inset-x-0 bottom-0 z-50 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-t border-amber-500/40 bg-amber-500/15 px-4 py-2 text-center text-xs text-amber-200 backdrop-blur">
                <span>
                    Demo with fictional data: Antoni is the groom, Nina his bride-to-be, and the other eleven are
                    friends collecting tokens over his bachelor weekend. {describeNextReset(data.lastResetAt, now)}
                </span>
                <button type="button" onClick={() => setTourOpen(true)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-amber-400/60 bg-amber-400/15 px-2.5 py-0.5 font-medium text-amber-100 transition-colors hover:bg-amber-400/30">
                    <Compass size={14}/> Feature tour
                </button>
            </div>
            <DemoTour open={tourOpen} onOpenChange={setTourOpen}/>
        </>
    )
}
