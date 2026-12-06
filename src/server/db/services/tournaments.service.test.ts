import {describe, expect, it, vi} from 'vitest'
import type {Tx} from '../transaction'
import {reportMatch, reseedRound1} from './tournaments.service'

vi.mock('@/lib/bracket', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/bracket')>()),
    shuffle: <T, >(items: T[]) => [...items],
}))

type M = {
    id: string
    round: number
    indexInRound: number
    bracket: 'WINNERS'
    isBye: boolean
    participantAId: string | null
    participantBId: string | null
    winnerParticipantId: string | null
    scoreA: number | null
    scoreB: number | null
    nextMatchId: string | null
    nextMatchSlot: 'A' | 'B' | null
}

const match = (id: string, round: number, indexInRound: number, over: Partial<M> = {}): M => ({
    id, round, indexInRound, bracket: 'WINNERS', isBye: false, participantAId: null, participantBId: null,
    winnerParticipantId: null, scoreA: null, scoreB: null, nextMatchId: null, nextMatchSlot: null, ...over,
})

function bracketOfFive(entrants: string[]) {
    const matches: M[] = [
        match('r1-0', 1, 0, {isBye: true, participantAId: 'p1', winnerParticipantId: 'p1', scoreA: 1, scoreB: 0, nextMatchId: 'r2-0', nextMatchSlot: 'A'}),
        match('r1-1', 1, 1, {participantAId: 'p4', participantBId: 'p5', nextMatchId: 'r2-0', nextMatchSlot: 'B'}),
        match('r1-2', 1, 2, {isBye: true, participantAId: 'p2', winnerParticipantId: 'p2', scoreA: 1, scoreB: 0, nextMatchId: 'r2-1', nextMatchSlot: 'A'}),
        match('r1-3', 1, 3, {isBye: true, participantAId: 'p3', winnerParticipantId: 'p3', scoreA: 1, scoreB: 0, nextMatchId: 'r2-1', nextMatchSlot: 'B'}),
        match('r2-0', 2, 0, {participantAId: 'p1', nextMatchId: 'r3-0', nextMatchSlot: 'A'}),
        match('r2-1', 2, 1, {participantAId: 'p2', participantBId: 'p3', nextMatchId: 'r3-0', nextMatchSlot: 'B'}),
        match('r3-0', 3, 0),
    ]
    const pick = (m: M, where: Record<string, unknown>) =>
        Object.entries(where).every(([k, v]) =>
            k === 'tournamentId' || (k === 'id' ? (v as {in: string[]}).in.includes(m.id) : m[k as keyof M] === v),
        )
    const tx = {
        tournament: {findUnique: vi.fn(async () => ({id: 't1', type: 'SOLO'}))},
        tournamentParticipant: {findMany: vi.fn(async () => entrants.map((participantId) => ({participantId})))},
        match: {
            findMany: vi.fn(async ({where}: {where: Record<string, unknown>}) =>
                matches.filter((m) => pick(m, where)).sort((a, b) => a.indexInRound - b.indexInRound).map((m) => ({...m})),
            ),
            update: vi.fn(async ({where, data}: {where: {id: string}; data: Partial<M>}) =>
                Object.assign(matches.find((m) => m.id === where.id)!, data),
            ),
        },
    }
    return {tx, run: () => reseedRound1('t1', tx as unknown as Tx), matches, byId: (id: string) => matches.find((m) => m.id === id)!}
}

describe('reseedRound1', () => {
    it('puts every player in round 1 once, every bye against a player, and advances the byes again', async () => {
        const b = bracketOfFive(['p5', 'p4', 'p3', 'p2', 'p1'])
        await b.run()

        const round1 = b.matches.filter((m) => m.round === 1)
        expect(round1.flatMap((m) => [m.participantAId, m.participantBId]).filter(Boolean).sort()).toEqual(['p1', 'p2', 'p3', 'p4', 'p5'])
        expect(round1.every((m) => m.participantAId || m.participantBId)).toBe(true)
        expect(b.byId('r1-0')).toMatchObject({participantAId: 'p5', participantBId: null, isBye: true, winnerParticipantId: 'p5'})
        expect(b.byId('r1-1')).toMatchObject({participantAId: 'p2', participantBId: 'p1', isBye: false, winnerParticipantId: null, scoreA: null})
        expect(b.byId('r2-0')).toMatchObject({participantAId: 'p5', participantBId: null})
        expect(b.byId('r2-1')).toMatchObject({participantAId: 'p4', participantBId: 'p3'})
    })

    it('refuses once a round 1 match has a result', async () => {
        const b = bracketOfFive(['p1', 'p2', 'p3', 'p4', 'p5'])
        Object.assign(b.byId('r1-1'), {scoreA: 1, scoreB: 0})
        await expect(b.run()).rejects.toMatchObject({status: 400, message: 'Runda 0 rozpoczęta, edycja zablokowana'})
        expect(b.tx.match.update).not.toHaveBeenCalled()
    })

    it('refuses once a match fed by round 1 has been played, even if only byes fed it', async () => {
        const b = bracketOfFive(['p1', 'p2', 'p3', 'p4', 'p5'])
        Object.assign(b.byId('r2-1'), {winnerParticipantId: 'p2', scoreA: 1, scoreB: 0})
        await expect(b.run()).rejects.toMatchObject({status: 400, message: 'Runda 1 rozpoczęta, edycja zablokowana'})
        expect(b.tx.match.update).not.toHaveBeenCalled()
    })

    it('refuses when the entrants no longer fit the bracket', async () => {
        const b = bracketOfFive(['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9'])
        await expect(b.run()).rejects.toMatchObject({status: 400})
        expect(b.tx.match.update).not.toHaveBeenCalled()
    })
})

describe('reportMatch', () => {
    it('locks the winning team in id order before paying its members, so a transfer between two of them cannot deadlock', async () => {
        const balances: Record<string, number> = {za: 0, zb: 0, zc: 0}
        const members: Record<string, string[]> = {ta: ['zb', 'za'], tb: ['zc']}
        const m = {
            id: 'm1', tournamentId: 't1', round: 2, indexInRound: 0, bracket: 'WINNERS', isBye: false, isPlayIn: false,
            participantAId: null, participantBId: null, teamAId: 'ta', teamBId: 'tb',
            winnerParticipantId: null, winnerTeamId: null, scoreA: null, scoreB: null, nextMatchId: 'm2', nextMatchSlot: 'A',
        }
        const tx = {
            match: {
                findUnique: vi.fn(async () => m),
                findFirst: vi.fn(async () => ({round: 1})),
                count: vi.fn(async () => 1),
                update: vi.fn(async () => m),
            },
            tournament: {findUnique: vi.fn(async () => ({id: 't1', type: 'TEAM', title: 'Rzutki', matchWinPrize: 20, mainPrize: 0, consolationPrize: 0}))},
            tournamentTeamMember: {
                findMany: vi.fn(async ({where}: {where: {teamId: string}}) => members[where.teamId].map((participantId) => ({participantId}))),
            },
            participantBuff: {findFirst: vi.fn(async () => null), updateMany: vi.fn(async () => ({count: 0}))},
            participant: {
                update: vi.fn(async ({where, data}: {where: {id: string}; data: {balance: {increment: number}}}) => {
                    balances[where.id] += data.balance.increment
                    return {balance: balances[where.id]}
                }),
            },
            transaction: {create: vi.fn(async ({data}: {data: unknown}) => data)},
            $queryRaw: vi.fn(async () => []),
        }

        await reportMatch({matchId: 'm1', winner: 'A'}, tx as unknown as Tx)

        const lock = tx.$queryRaw.mock
        expect((lock.calls[0] as unknown[])[0]).toEqual(expect.arrayContaining([expect.stringContaining('ORDER BY id FOR UPDATE')]))
        expect((lock.calls[0] as unknown[])[1]).toMatchObject({values: ['zb', 'za']})
        expect(lock.invocationCallOrder[0]).toBeLessThan(tx.participant.update.mock.invocationCallOrder[0])
        expect(balances).toEqual({za: 20, zb: 20, zc: 0})
    })
})
