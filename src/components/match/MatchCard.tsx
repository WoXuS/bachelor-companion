'use client'
import * as React from 'react'
import {Button} from '@/components/ui/button'
import {Input} from '@/components/ui/input'
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from "@/components/ui/select"
import {useMutation, useQueryClient} from '@tanstack/react-query'
import {toast} from 'sonner'
import {TMatch, TTournament} from "@/types/tournament"
import {Dialog, DialogContent, DialogHeader, DialogTitle} from "@/components/ui/dialog"
import {RefreshCw} from "lucide-react"
import {errMsg} from "@/lib/errors";
import {tokenWord} from '@/lib/currency'

const winsNeeded = (bestOf?: number) => Math.ceil((bestOf ?? 1) / 2)

const started = (m: TMatch) =>
    !!(m.winnerParticipantId || m.winnerTeamId || m.scoreA != null || m.scoreB != null)

function canRevertMatchLocal(tournamentMatches: TMatch[], startId: string) {
    const matchesById = new Map(tournamentMatches.map(match => [match.id, match]))
    const start = matchesById.get(startId)
    if (!start) return false

    const visit = new Set<string>()
    const q: TMatch[] = []
    let maxStartedRound = start.round

    const push = (id?: string | null) => {
        if (!id || visit.has(id)) return
        const m = matchesById.get(id)
        if (!m) return
        visit.add(id)
        q.push(m)
    }

    push(start.nextMatchId)
    push(start.loserNextMatchId)

    while (q.length) {
        const m = q.shift()!
        if (started(m)) maxStartedRound = Math.max(maxStartedRound, m.round)
        push(m.nextMatchId)
        push(m.loserNextMatchId)
    }

    return maxStartedRound < start.round + 1
}

export function MatchCard({
                              match, tournament, canEdit, roundNumber,
                              onReportAction, hasWinnersPlayInRound0,
                              dpRemainingByParticipant,
                              payoutDoubledByMatchId,
                              furthestActiveMatchIdByParticipant
                          }: {
    match: TMatch
    tournament: TTournament
    canEdit: boolean
    roundNumber: number
    onReportAction: (w: 'A' | 'B', scoreA?: number, scoreB?: number) => Promise<unknown>
    hasWinnersPlayInRound0?: boolean
    dpRemainingByParticipant?: Record<string, number>
    payoutDoubledByMatchId?: Record<string, boolean>
    furthestActiveMatchIdByParticipant?: Record<string, string>
}) {
    const isSolo = tournament.type === 'SOLO'
    const decided = !!(match.winnerParticipantId || match.winnerTeamId)
    const winnerSide: 'A' | 'B' | null =
        match.winnerParticipantId
            ? (match.winnerParticipantId === match.participantAId ? 'A' : match.participantBId ? 'B' : null)
            : null

    const nameA = tournament.type === 'SOLO'
        ? (tournament.participants.find(p => p.participantId === match.participantAId)?.participant?.name ?? '-')
        : (tournament.teams.find(x => x.id === match.teamAId)?.name ?? '-')
    const nameB = tournament.type === 'SOLO'
        ? (tournament.participants.find(p => p.participantId === match.participantBId)?.participant?.name ?? '-')
        : (tournament.teams.find(x => x.id === match.teamBId)?.name ?? '-')

    const [scoreA, setScoreA] = React.useState<number>(match.scoreA ?? 0)
    const [scoreB, setScoreB] = React.useState<number>(match.scoreB ?? 0)
    const [confirm, setConfirm] = React.useState<{ open: boolean; winner: 'A' | 'B' | null }>({
        open: false,
        winner: null
    })
    const [reporting, setReporting] = React.useState(false)
    const undoRaise = () => {
        if (confirm.winner === 'A') setScoreA(v => Math.max(0, v - 1))
        if (confirm.winner === 'B') setScoreB(v => Math.max(0, v - 1))
        setConfirm({open: false, winner: null})
    }
    React.useEffect(() => {
        setScoreA(match.scoreA ?? 0);
        setScoreB(match.scoreB ?? 0)
    }, [match.scoreA, match.scoreB])

    const need = winsNeeded(match.bestOf)
    const tryConfirmAutoWin = (side: 'A' | 'B', nextA: number, nextB: number) => {
        if (decided) return
        const sA = side === 'A' ? nextA : scoreA
        const sB = side === 'B' ? nextB : scoreB
        if ((side === 'A' && sA >= need && sA > sB) || (side === 'B' && sB >= need && sB > sA)) {
            setConfirm({open: true, winner: side})
        }
    }
    const onChangeA = (v: number) => {
        const inc = v > scoreA;
        setScoreA(v);
        if (inc) tryConfirmAutoWin('A', v, scoreB)
    }
    const onChangeB = (v: number) => {
        const inc = v > scoreB;
        setScoreB(v);
        if (inc) tryConfirmAutoWin('B', scoreA, v)
    }

    const qc = useQueryClient()
    const patchBestOf = async (bestOf: 1 | 3 | 5) => {
        const res = await fetch(`/api/matches/${match.id}`, {
            method: 'PATCH', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({bestOf})
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.message || 'BO update failed')
        return data
    }
    const resetMatch = async () => {
        const res = await fetch(`/api/matches/${match.id}/revert`, {method: 'POST'})
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.message || 'Reset failed')
        return data
    }
    const updateBoMut = useMutation({
        mutationFn: (bo: 1 | 3 | 5) => patchBestOf(bo),
        onSuccess: () => {
            toast.success('Zmieniono BO');
            qc.invalidateQueries()
        },
        onError: (e) => toast.error(errMsg(e)),
    })
    const resetMut = useMutation({
        mutationFn: () => resetMatch(),
        onSuccess: () => {
            toast.success('Cofnięto wynik');
            qc.invalidateQueries()
        },
        onError: (e) => toast.error(errMsg(e)),
    })

    const isLosers = (match.bracket ?? 'WINNERS') === 'LOSERS'
    const isFinal = !match.nextMatchId
    const isWinnersR0 = (match.bracket ?? 'WINNERS') === 'WINNERS' && match.round === 1 && hasWinnersPlayInRound0

    const dpA = (dpRemainingByParticipant && match.participantAId) ? (dpRemainingByParticipant[match.participantAId] ?? 0) : 0
    const dpB = (dpRemainingByParticipant && match.participantBId) ? (dpRemainingByParticipant[match.participantBId] ?? 0) : 0

    const prizeBase = (() => {
        if (isLosers) {
            if (isFinal) return {amount: tournament.consolationPrize, kind: 'LOSERS_FINAL' as const}
            if (match.isPlayIn) return undefined
            return {amount: tournament.matchWinPrize, kind: 'LOSERS_MATCH' as const}
        } else {
            if (isFinal) return {amount: tournament.mainPrize, kind: 'WINNERS_FINAL' as const}
            if (isWinnersR0) return undefined
            return {amount: tournament.matchWinPrize, kind: 'WINNERS_MATCH' as const}
        }
    })()

    const wasDoubled = decided && payoutDoubledByMatchId ? payoutDoubledByMatchId[match.id] : false

    const prizeToShow = (() => {
        if (!prizeBase) return undefined
        if (decided) {
            return {amount: wasDoubled ? prizeBase.amount * 2 : prizeBase.amount, doubled: wasDoubled}
        }
        return {amount: prizeBase.amount, doubled: false}
    })()

    const [cardHeight, setCardHeight] = React.useState<number>(0)
    const cardRef = React.useRef<HTMLDivElement>(null)
    React.useLayoutEffect(() => {
        if (cardRef.current) setCardHeight(cardRef.current.getBoundingClientRect().height)
    }, [])

    const pidA = match.participantAId
    const pidB = match.participantBId
    const isFurthestA = pidA && furthestActiveMatchIdByParticipant?.[pidA] === match.id
    const isFurthestB = pidB && furthestActiveMatchIdByParticipant?.[pidB] === match.id

    const canRevert = React.useMemo(
        () => canEdit && canRevertMatchLocal(tournament.matches, match.id),
        [canEdit, match.id, tournament.matches]
    )

    return (
        <div className={roundNumber != 1 ? 'flex items-center' : ''}
             style={roundNumber !== 1 ? {height: `${2 ** (roundNumber - 1) * cardHeight + (2 ** (roundNumber - 1) - 1) * 12}px`} : undefined}>
            <div
                ref={cardRef}
                className={`flex min-w-[160px] flex-col gap-2 rounded-lg border bg-white/5 px-2 py-2 ${match.nextMatchId ? '' : isLosers ? 'border-blue-300' : 'border-amber-400'} ${roundNumber !== 1 ? 'w-full' : ''}`}
            >
                <div className="flex items-center justify-between">
                    {canEdit ? (
                        <div className="flex items-center gap-2 text-xs text-gray-400">
                            BO
                            {!decided ? (
                                <Select onValueChange={(v) => updateBoMut.mutate(Number(v) as 1 | 3 | 5)}
                                        value={String(match.bestOf)} disabled={updateBoMut.isPending}>
                                    <SelectTrigger className="admin-border -my-1 h-6! gap-1 px-1.5 py-0 text-xs" aria-label={`Format meczu: BO${match.bestOf}`}><SelectValue/></SelectTrigger>
                                    <SelectContent><SelectItem value='1'>1</SelectItem><SelectItem
                                        value='3'>3</SelectItem><SelectItem value='5'>5</SelectItem></SelectContent>
                                </Select>
                            ) : (String(match.bestOf))}
                        </div>
                    ) : (<span className="text-xs text-gray-400">BO{match.bestOf}</span>)}

                    {match.isBye ? (
                        <span className="text-xs text-blue-400/40">auto-awans</span>
                    ) : prizeToShow ? (
                        decided ? (
                            <span
                                className={`text-xs ${match.nextMatchId ? 'text-emerald-400' : 'text-amber-500/70'} flex items-center gap-1`}>
                +{prizeToShow.amount} {tokenWord(prizeToShow.amount)}
                                {prizeToShow.doubled && <span
                                    className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-1 text-[10px] font-semibold text-emerald-300">×2</span>}
              </span>
                        ) : (
                            <span className="text-xs text-gray-500">{prizeToShow.amount} {tokenWord(prizeToShow.amount)}</span>
                        )
                    ) : null}
                </div>

                <div
                    className={`flex items-center gap-2 rounded-lg bg-white/10 pr-1 sm:pr-2 text-sm font-medium ${match.isBye ? 'ring-1 ring-blue-400' : winnerSide === 'A' ? (match.nextMatchId ? 'ring-1 ring-emerald-400' : isLosers ? 'ring-1 ring-blue-300' : 'ring-1 ring-amber-400') : ''}`}
                >
                    {isSolo && !decided && canEdit && ((match.participantBId && match.participantAId) || (match.teamBId && match.teamAId)) ? (
                        <Input type="number" min={0} value={scoreA} inputMode="numeric" aria-label={`Wynik: ${nameA}`}
                               onChange={(e) => onChangeA(Number(e.target.value))}
                               className="admin-border sm:ml-1 h-7 w-7.5 px-0 py-0 text-center text-xs [&::-webkit-inner-spin-button]:appearance-none"/>
                    ) : (<span className="flex w-[30px] justify-center rounded-s-lg bg-white/7 py-1">{scoreA}</span>)}

                    <span
                        className={`truncate ${dpA > 0 && isFurthestA && nameA.length > 8 ? 'text-xs' : ''}`}>{nameA}</span>

                    {dpA > 0 && isFurthestA && (
                        <span
                            className="ml-auto rounded-full border border-emerald-500/40 bg-emerald-500/10 px-1.5 text-[9px] font-semibold text-emerald-300">
                        ×2 ({dpA})
                        </span>
                    )}

                    {winnerSide === 'A' && !match.isBye && canRevert && (
                        <Button className="admin-outline-sm ml-2 rounded p-1" size="icon" variant="admin-danger" aria-label="Cofnij wynik" onClick={() => resetMut.mutate()} loading={resetMut.isPending}>
                            <RefreshCw size="16"/>
                        </Button>
                    )}
                </div>

                <div
                    className={`flex items-center gap-2 rounded-lg bg-white/10 pr-1 sm:pr-2 text-sm font-medium ${winnerSide === 'B' ? (match.nextMatchId ? 'ring-1 ring-emerald-400' : isLosers ? 'ring-1 ring-blue-300' : 'ring-1 ring-amber-400') : ''}`}
                >
                    {isSolo && !decided && canEdit && ((match.participantBId && match.participantAId) || (match.teamBId && match.teamAId)) ? (
                        <Input type="number" min={0} value={scoreB} inputMode="numeric" aria-label={`Wynik: ${nameB}`}
                               onChange={(e) => onChangeB(Number(e.target.value))}
                               className="admin-border sm:ml-1 h-7 w-7.5 px-0 py-0 text-center text-xs [&::-webkit-inner-spin-button]:appearance-none"/>
                    ) : (<span className="flex w-[30px] justify-center rounded-s-lg bg-white/7 py-1">{scoreB}</span>)}

                    <span className={`truncate ${dpB > 0 && isFurthestB && nameB.length > 8 ? 'text-xs' : ''}`}>{nameB}</span>

                    {dpB > 0 && isFurthestB && (
                        <span
                            className="ml-auto rounded-full border border-emerald-500/40 bg-emerald-500/10 px-1.5 text-[9px] font-semibold text-emerald-300">
                         ×2 ({dpB})
                        </span>
                    )}

                    {winnerSide === 'B' && canRevert && (
                        <Button className="admin-outline-sm ml-2 rounded p-1" size="icon" variant="admin-danger" aria-label="Cofnij wynik" onClick={() => resetMut.mutate()} loading={resetMut.isPending}>
                            <RefreshCw size="16"/>
                        </Button>
                    )}
                </div>

                <Dialog open={confirm.open} onOpenChange={(o) => !reporting && setConfirm(s => ({...s, open: o}))}>
                    <DialogContent>
                        <DialogHeader>
                            <DialogTitle>
                                {confirm.winner ? `Czy ten mecz wygrał ${confirm.winner === 'A' ? nameA : nameB}?` : 'Potwierdź zwycięzcę'}
                            </DialogTitle>
                        </DialogHeader>
                        <div className="flex justify-end gap-2">
                            <Button variant="outline" disabled={reporting} onClick={undoRaise}>Nie</Button>
                            <Button loading={reporting} onClick={() => {
                                if (!confirm.winner) return
                                setReporting(true)
                                onReportAction(confirm.winner, scoreA, scoreB)
                                    .then(() => {
                                        toast.success('Zapisano wynik', {
                                            action: {label: 'Cofnij', onClick: () => resetMut.mutate()}
                                        })
                                        setConfirm({open: false, winner: null})
                                    }, undoRaise)
                                    .finally(() => setReporting(false))
                            }}>{reporting ? 'Zapisywanie…' : 'Tak'}</Button>
                        </div>
                    </DialogContent>
                </Dialog>
            </div>
        </div>
    )
}
