'use client'

import * as React from 'react'
import Link from 'next/link'
import {useRouter} from 'next/navigation'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {toast} from 'sonner'
import {Check, ShieldCheck} from 'lucide-react'
import {Button} from '@/components/ui/button'
import {Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle} from '@/components/ui/sheet'
import VirtualEggButton from '@/components/easter-egg/VirtualEggButton'
import {apiGet, apiPost} from '@/lib/api-client'
import {errMsg} from '@/lib/errors'
import {getAdmin} from '@/hooks/useAdmin'
import {queryKeys} from '@/hooks/queries'

const VISITED_KEY = 'demo-tour-visited'
const TOUR_EGG = 'feature-tour'
const PUSHER_CONFIGURED = !!process.env.NEXT_PUBLIC_PUSHER_KEY

type TourStop = {
    title: string
    description: React.ReactNode
    href?: string
    admin?: boolean
    matches?: (pathname: string) => boolean
    done?: boolean
    tracked?: boolean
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

function isDone(stop: TourStop, visited: Set<string>) {
    if (stop.done !== undefined) return stop.done
    if (!stop.href) return false
    return [...visited].some((p) => (stop.matches ? stop.matches(p) : p === stop.href))
}

function EggStop({claimed}: {claimed: boolean}) {
    return (
        <>
            Faded egg icons hide across the app, each worth 50 tokens to whoever claims it first.{' '}
            {claimed ? (
                <>The one hidden in this card has been claimed already. It comes back with the next reset.</>
            ) : (
                <span className="inline-flex items-center gap-1">
                    Start with the one in this card:
                    <VirtualEggButton placementKey={TOUR_EGG} size={22}
                                      className="inline cursor-pointer opacity-60 transition-opacity hover:opacity-100"/>
                </span>
            )}
        </>
    )
}

function tourStops(tournamentHref: string, eggClaimed: boolean): TourStop[] {
    return [
        {
            title: 'Shop and pricing',
            description: 'Buffs and troll items. A global 20% discount, with a per-item override pushing Double Points up instead.',
            href: '/',
        },
        {
            title: 'Ranking',
            description: 'Live standings with a podium and active double-points buffs.',
            href: '/ranking',
        },
        {
            title: 'Virtual easter eggs',
            description: <EggStop claimed={eggClaimed}/>,
            done: eggClaimed,
            tracked: true,
        },
        {
            title: 'Live notifications',
            description: (
                <>
                    The moment anyone claims an egg, every open screen gets a toast, pushed over WebSockets. Open the app
                    in a second window or on your phone, claim an egg in one and watch the other.
                    {!PUSHER_CONFIGURED && ' Pusher is not configured on this instance, so the toast will not show here.'}
                </>
            ),
        },
        {
            title: 'Tournament bracket',
            description: 'Generated double elimination: byes for an odd field, payouts per match, best-of rising to 5, losers bracket included.',
            href: tournamentHref,
            matches: (p) => p.startsWith('/tournaments/'),
        },
        {
            title: 'Duels',
            description: '1v1 matches where the loser pays the stake to the winner. One is settled, the other is waiting for an admin to score it.',
            href: '/tournaments?tab=duels',
            matches: (p) => p === '/tournaments' || p.startsWith('/duels/'),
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
}

const card = 'rounded-lg border border-slate-700/60 bg-gradient-to-br from-slate-900/60 to-slate-900/30 p-3 shadow-sm'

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
    const {data: tourEgg} = useQuery({
        queryKey: queryKeys.eggSlot(TOUR_EGG),
        queryFn: () => apiGet<{id: string; active: boolean} | null>(`/api/easter-eggs/placement/${TOUR_EGG}`),
        enabled: open,
    })

    React.useEffect(() => {
        if (open) setVisited(readVisited())
    }, [open])

    const isAdmin = !!me?.isAdmin
    const stops = tourStops(
        tournaments[0] ? `/tournaments/${tournaments[0].id}` : '/tournaments',
        !!tourEgg && !tourEgg.active,
    )
    const tracked = stops.filter((s) => s.href || s.tracked)
    const explored = tracked.filter((s) => isDone(s, visited)).length

    const enterAsAdmin = async () => {
        setEntering(true)
        try {
            await apiPost('/api/auth/demo-login')
            await qc.invalidateQueries({queryKey: queryKeys.me})
            router.refresh()
            toast.success('You are the admin now. Look for the dashed violet outlines.')
        } catch (e) {
            toast.error(errMsg(e))
        } finally {
            setEntering(false)
        }
    }

    return (
        <Sheet open={open} onOpenChange={onOpenChange}>
            <SheetContent side="right"
                          className="w-full gap-0 overflow-y-auto border-l border-primary/30 bg-[#1f1f1f] sm:max-w-md">
                <SheetHeader className="space-y-2 pb-3">
                    <SheetTitle className="text-2xl font-bold text-white">Feature tour</SheetTitle>
                    <SheetDescription className="space-y-2 text-sm text-slate-300">
                        <span className="block">
                            This app ran a real bachelor weekend: a dozen guests on their phones at once, earning and
                            spending tokens while one person ran the show. Every screen is built for a phone first, so
                            try it on yours or in a narrow window.
                        </span>
                        <span className="block text-slate-400">
                            The interface is in Polish; this guide will point you to everything worth seeing.
                        </span>
                    </SheetDescription>
                </SheetHeader>

                <div className="space-y-3 px-4 pb-6">
                    <div className={card}>
                        <p className="text-xs font-semibold uppercase tracking-wide text-primary">The cast, all fictional</p>
                        <p className="mt-1 text-sm text-slate-300">
                            <b className="text-white">Antoni</b> is the groom and <b className="text-white">Nina</b> his
                            bride-to-be, who only appears in the quiz. The other eleven are his friends, competing for
                            tokens over the weekend.
                        </p>
                    </div>

                    {isAdmin ? (
                        <div className="flex gap-2 rounded-lg border border-dashed border-admin bg-admin/10 p-3 text-sm text-slate-200">
                            <ShieldCheck size={18} className="mt-0.5 shrink-0 text-admin"/>
                            <p>
                                You are the admin. Every page now has extra controls, each marked with a{' '}
                                <span className="rounded border border-dashed border-admin px-1 font-semibold text-admin">dashed violet</span>{' '}
                                outline: scoring, editing, undoing, deleting. Break whatever you like, it all resets.
                            </p>
                        </div>
                    ) : (
                        <div className="space-y-3 rounded-lg border border-dashed border-admin bg-admin/10 p-3">
                            <p className="text-sm text-slate-200">
                                Right now you see what the guests saw. As admin, every page gains extra controls, each
                                marked with a{' '}
                                <span className="rounded border border-dashed border-admin px-1 font-semibold text-admin">dashed violet</span>{' '}
                                outline: scoring, editing, undoing, deleting. No password needed, and it all resets.
                            </p>
                            <Button onClick={enterAsAdmin} disabled={entering}
                                    className="w-full cursor-pointer bg-admin font-semibold text-white hover:bg-admin/85">
                                {entering ? 'Entering…' : 'Enter as admin'}
                            </Button>
                        </div>
                    )}

                    <div className="pt-1">
                        <div className="mb-1 flex justify-between text-xs text-slate-400">
                            <span>Explored</span>
                            <span>{explored} of {tracked.length}</span>
                        </div>
                        <div className="h-1 overflow-hidden rounded-full bg-slate-800">
                            <div className="h-full rounded-full bg-primary transition-all"
                                 style={{width: `${(explored / tracked.length) * 100}%`}}/>
                        </div>
                    </div>

                    <ol className="space-y-2">
                        {stops.map((stop) => {
                            const done = isDone(stop, visited)
                            const body = (
                                <>
                                    <div className="flex items-center gap-2">
                                        <span className={`flex size-5 shrink-0 items-center justify-center rounded-full border ${done ? 'border-primary bg-primary/20 text-primary' : 'border-slate-600 text-transparent'}`}>
                                            <Check size={12}/>
                                        </span>
                                        <span className="text-sm font-semibold text-white">{stop.title}</span>
                                        {stop.admin && (
                                            <span className="rounded-full border border-dashed border-admin px-1.5 text-[10px] font-medium uppercase text-admin">admin</span>
                                        )}
                                    </div>
                                    <div className="mt-1.5 ml-2.5 border-l-2 border-primary/60 pl-4 text-xs leading-relaxed text-slate-400">
                                        {stop.description}
                                    </div>
                                </>
                            )
                            return (
                                <li key={stop.title}>
                                    {stop.href ? (
                                        <Link href={stop.href} onClick={() => onOpenChange(false)}
                                              className={`${card} block cursor-pointer transition-colors hover:border-primary/60`}>
                                            {body}
                                        </Link>
                                    ) : (
                                        <div className={card}>{body}</div>
                                    )}
                                </li>
                            )
                        })}
                    </ol>
                </div>
            </SheetContent>
        </Sheet>
    )
}
