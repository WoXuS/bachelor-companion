'use client'

import * as React from 'react'
import Link from 'next/link'
import {useRouter} from 'next/navigation'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {toast} from 'sonner'
import {Check, ShieldCheck} from 'lucide-react'
import {Button} from '@/components/ui/button'
import {Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle} from '@/components/ui/sheet'
import {apiGet, apiPost} from '@/lib/api-client'
import {errMsg} from '@/lib/errors'
import {getAdmin} from '@/hooks/useAdmin'
import {queryKeys} from '@/hooks/queries'

const VISITED_KEY = 'demo-tour-visited'

type TourStop = {
    title: string
    description: string
    href?: string
    admin?: boolean
    matches?: (pathname: string) => boolean
}

function tourStops(tournamentHref: string): TourStop[] {
    const stops: TourStop[] = [
        {
            title: 'Shop and pricing',
            description: 'Buffs and troll items. A global 20% discount, with a per-item override pushing Double Points up instead.',
            href: '/',
        },
        {
            title: 'Ranking',
            description: 'Live standings with a podium and active double-points buffs. Look closely, eggs hide here too.',
            href: '/ranking',
        },
        {
            title: 'Tournament bracket',
            description: 'Generated double elimination: byes for an odd field, payouts per match, best-of rising to 5, losers bracket included.',
            href: tournamentHref,
            matches: (p) => p.startsWith('/tournaments/'),
        },
        {
            title: 'Duels',
            description: '1v1 matches where the loser pays the stake to the winner. Create one from the tournaments page as admin.',
            href: '/tournaments',
        },
        {
            title: 'Transaction ledger',
            description: 'Every row carries the balance it produced. Try undoing an entry; the ledger refuses reversals that would overdraw.',
            href: '/transactions',
            matches: (p) => p.startsWith('/transactions'),
        },
        {
            title: 'Groom quiz',
            description: 'Questions about the bride, scored live, with an undo for the inevitable misclick.',
            href: '/admin/questions/groom',
            admin: true,
        },
        {
            title: 'Audience quiz',
            description: 'Questions about the groom for everyone else, with a bonus for the most correct answers.',
            href: '/admin/questions/audience',
            admin: true,
        },
        {
            title: 'Printable QR codes',
            description: 'Physical eggs get QR codes that can be hidden in real life and lead to a claim page.',
            href: '/admin/qr',
            admin: true,
        },
        {
            title: 'Admin panel',
            description: 'Participants and easter eggs, including where each virtual egg is placed.',
            href: '/admin',
            admin: true,
            matches: (p) => p === '/admin',
        },
        {
            title: 'How to earn',
            description: 'The rules as the guests saw them.',
            href: '/how-to-earn',
        },
    ]
    if (process.env.NEXT_PUBLIC_PUSHER_KEY) {
        stops.push({
            title: 'Live notifications',
            description: 'Claim an easter egg and every open tab gets a toast over WebSockets. Try it with two windows side by side.',
        })
    }
    return stops
}

function readVisited(): Set<string> {
    try {
        return new Set(JSON.parse(localStorage.getItem(VISITED_KEY) ?? '[]') as string[])
    } catch {
        return new Set()
    }
}

export function recordVisit(pathname: string) {
    const visited = readVisited()
    if (visited.has(pathname)) return
    visited.add(pathname)
    localStorage.setItem(VISITED_KEY, JSON.stringify([...visited]))
}

function isVisited(stop: TourStop, visited: Set<string>) {
    if (!stop.href) return false
    return [...visited].some((p) => (stop.matches ? stop.matches(p) : p === stop.href))
}

export function DemoTour({open, onOpenChange}: {open: boolean; onOpenChange: (open: boolean) => void}) {
    const router = useRouter()
    const qc = useQueryClient()
    const [entering, setEntering] = React.useState(false)
    const [visited, setVisited] = React.useState<Set<string>>(new Set())

    const {data: me} = useQuery({queryKey: queryKeys.me, queryFn: getAdmin, enabled: open})
    const {data: tournaments = []} = useQuery({
        queryKey: queryKeys.tournaments,
        queryFn: () => apiGet<{id: string; title: string}[]>('/api/tournaments'),
        enabled: open,
    })

    React.useEffect(() => {
        if (open) setVisited(readVisited())
    }, [open])

    const isAdmin = !!me?.isAdmin
    const stops = tourStops(tournaments[0] ? `/tournaments/${tournaments[0].id}` : '/tournaments')
    const explored = stops.filter((s) => isVisited(s, visited)).length
    const linked = stops.filter((s) => s.href).length

    const enterAsAdmin = async () => {
        setEntering(true)
        try {
            await apiPost('/api/auth/demo-login')
            await qc.invalidateQueries({queryKey: queryKeys.me})
            router.refresh()
            toast.success('You are now the admin. Admin controls are unlocked everywhere.')
        } catch (e) {
            toast.error(errMsg(e))
        } finally {
            setEntering(false)
        }
    }

    return (
        <Sheet open={open} onOpenChange={onOpenChange}>
            <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
                <SheetHeader>
                    <SheetTitle>Feature tour</SheetTitle>
                    <SheetDescription>
                        The app was built for a Polish party, so its interface is in Polish. This guide points you to
                        each feature. Explored {explored} of {linked}.
                    </SheetDescription>
                </SheetHeader>

                <div className="px-4">
                    {isAdmin ? (
                        <p className="flex items-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                            <ShieldCheck size={16}/> You are the admin. Every control is unlocked.
                        </p>
                    ) : (
                        <div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-3">
                            <p className="text-xs text-amber-200">
                                Guests see a read-only view. Enter as admin to unlock scoring, the shop editor and the
                                admin pages. No password needed in the demo.
                            </p>
                            <Button size="sm" onClick={enterAsAdmin} disabled={entering} className="w-full">
                                {entering ? 'Entering…' : 'Enter as admin'}
                            </Button>
                        </div>
                    )}
                </div>

                <ol className="space-y-2 px-4 pb-6">
                    {stops.map((stop) => {
                        const done = isVisited(stop, visited)
                        const body = (
                            <>
                                <div className="flex items-center gap-2">
                                    <span className={`flex size-5 shrink-0 items-center justify-center rounded-full border text-[10px] ${done ? 'border-emerald-400 bg-emerald-400/20 text-emerald-300' : 'border-slate-600 text-transparent'}`}>
                                        <Check size={12}/>
                                    </span>
                                    <span className="text-sm font-medium">{stop.title}</span>
                                    {stop.admin && (
                                        <span className="rounded-full border border-amber-500/40 px-1.5 text-[10px] uppercase text-amber-300">admin</span>
                                    )}
                                </div>
                                <p className="mt-1 pl-7 text-xs text-slate-400">{stop.description}</p>
                            </>
                        )
                        return (
                            <li key={stop.title}>
                                {stop.href ? (
                                    <Link href={stop.href} onClick={() => onOpenChange(false)}
                                          className="block rounded-md border border-slate-700/60 p-3 transition-colors hover:border-primary/60 hover:bg-primary/5">
                                        {body}
                                    </Link>
                                ) : (
                                    <div className="rounded-md border border-dashed border-slate-700/60 p-3">{body}</div>
                                )}
                            </li>
                        )
                    })}
                </ol>
            </SheetContent>
        </Sheet>
    )
}
