import {describe, expect, it, vi} from 'vitest'
import {Prisma} from '@prisma/client'
import type {Tx} from '../transaction'
import {AppError} from '@/lib/errors'
import {applyQuizUndo, awardAudience, finalizeAudienceBonus, markGroom, undoLastAudience, undoLastGroom} from './quiz.service'

function fakeTx(balances: Record<string, number>, names: Record<string, string>) {
    const created: unknown[] = []
    const tx = {
        participant: {
            findUnique: vi.fn(async ({where}: {where: {id: string}}) =>
                where.id in balances ? {name: names[where.id]} : null,
            ),
            update: vi.fn(async ({where, data}: {
                where: {id: string; balance: {gte: number}}
                data: {balance: {increment: number}}
            }) => {
                if (!(where.id in balances) || balances[where.id] < where.balance.gte) {
                    throw new Prisma.PrismaClientKnownRequestError('Record to update not found', {code: 'P2025', clientVersion: 'test'})
                }
                balances[where.id] += data.balance.increment
                return {balance: balances[where.id]}
            }),
        },
        transaction: {
            create: vi.fn(async ({data}: {data: unknown}) => {
                created.push(data)
                return data
            }),
        },
    }
    return {tx: tx as unknown as Tx, created, balances}
}

describe('applyQuizUndo', () => {
    it('takes the quiz points back through the ledger', async () => {
        const {tx, created, balances} = fakeTx({p1: 50}, {p1: 'Antoni'})

        await applyQuizUndo(tx, {participantId: 'p1', amount: -40, reason: 'COFNIĘCIE - Pytanie do publiki #3'})

        expect(balances.p1).toBe(10)
        expect(created).toEqual([expect.objectContaining({amount: -40, balanceAfter: 10})])
    })

    it('refuses an undo that would overdraw, naming the participant like every other undo', async () => {
        const {tx, created, balances} = fakeTx({p1: 30}, {p1: 'Antoni'})

        await expect(
            applyQuizUndo(tx, {participantId: 'p1', amount: -40, reason: 'COFNIĘCIE - Pytanie do publiki #3'}),
        ).rejects.toThrow('Nie można cofnąć: saldo spadłoby poniżej zera (Antoni).')
        expect(created).toEqual([])
        expect(balances.p1).toBe(30)
    })

    it('keeps the not found error for a participant that is gone', async () => {
        const {tx} = fakeTx({}, {})

        await expect(
            applyQuizUndo(tx, {participantId: 'ghost', amount: -40, reason: 'x'}),
        ).rejects.toThrow('Nie znaleziono uczestnika')
    })
})

describe('undo with nothing to undo', () => {
    const emptyTx = () => ({
        quizQuestion: {findFirst: vi.fn(async () => null), update: vi.fn()},
        participant: {update: vi.fn()},
        transaction: {create: vi.fn()},
    }) as unknown as Tx

    for (const [name, undo] of [['groom', undoLastGroom], ['audience', undoLastAudience]] as const) {
        it(`answers the ${name} undo with a 400 and the reason, writing nothing`, async () => {
            const tx = emptyTx()

            const error = await undo(tx).catch((e: unknown) => e)

            expect(error).toBeInstanceOf(AppError)
            expect(error).toMatchObject({status: 400, message: 'Brak odpowiedzi do cofnięcia'})
            expect(tx.quizQuestion.update).not.toHaveBeenCalled()
            expect(tx.transaction.create).not.toHaveBeenCalled()
            expect(tx.participant.update).not.toHaveBeenCalled()
        })
    }
})

describe('scoring a quiz question that cannot be scored', () => {
    const question = (over: Record<string, unknown>) => ({id: 'q1', number: 3, active: true, answeredAt: null, awardedParticipantId: null, ...over})
    const txWith = (q: unknown, counts: [number, number] = [0, 0]) => ({
        shopConfig: {findUnique: vi.fn(async () => null)},
        quizMeta: {findUnique: vi.fn(async () => null), upsert: vi.fn()},
        quizQuestion: {
            findUnique: vi.fn(async () => q),
            update: vi.fn(),
            count: vi.fn().mockResolvedValueOnce(counts[0]).mockResolvedValueOnce(counts[1]),
        },
        participant: {update: vi.fn()},
        transaction: {create: vi.fn()},
    }) as unknown as Tx

    const refusal = async (run: Promise<unknown>) => run.then(() => null, (e: unknown) => e)

    const cases: Array<[string, () => Promise<unknown>, Tx, number, string]> = []
    const missing = txWith(null)
    cases.push(['marking a groom question that does not exist', () => markGroom('q1', true, missing), missing, 400, 'Nieprawidłowe pytanie'])
    const answeredGroom = txWith(question({kind: 'GROOM', answeredAt: new Date()}))
    cases.push(['marking a groom question twice', () => markGroom('q1', true, answeredGroom), answeredGroom, 409, 'Pytanie już ocenione'])
    const wrongKind = txWith(question({kind: 'GROOM'}))
    cases.push(['awarding a groom question to the audience', () => awardAudience('q1', 'p1', wrongKind), wrongKind, 400, 'Nieprawidłowe pytanie'])
    const awarded = txWith(question({kind: 'AUDIENCE', answeredAt: new Date(), awardedParticipantId: 'p2'}))
    cases.push(['awarding an audience question twice', () => awardAudience('q1', 'p1', awarded), awarded, 409, 'Pytanie już rozliczone'])
    const unfinished = txWith(null, [5, 3])
    cases.push(['granting the audience bonus before every question is scored', () => finalizeAudienceBonus(unfinished), unfinished, 400, 'Nie wszystkie pytania do publiki zostały jeszcze rozliczone'])

    for (const [name, run, caseTx, status, message] of cases) {
        it(`answers ${name} with a ${status} and the reason, writing nothing`, async () => {
            const error = await refusal(run())

            expect(error).toBeInstanceOf(AppError)
            expect(error).toMatchObject({status, message})
            expect(caseTx.quizQuestion.update).not.toHaveBeenCalled()
            expect(caseTx.transaction.create).not.toHaveBeenCalled()
            expect(caseTx.participant.update).not.toHaveBeenCalled()
            expect(caseTx.quizMeta.upsert).not.toHaveBeenCalled()
        })
    }
})
