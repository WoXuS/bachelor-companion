import {describe, expect, it, vi} from 'vitest'
import {Prisma} from '@prisma/client'
import type {Tx} from '../transaction'
import {AppError} from '@/lib/errors'
import {applyQuizUndo, undoLastAudience, undoLastGroom} from './quiz.service'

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
