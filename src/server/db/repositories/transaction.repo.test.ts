import {describe, expect, it, vi} from 'vitest'
import {Prisma} from '@prisma/client'
import type {Tx} from '../transaction'
import {deleteTransaction, revertTransaction} from './transaction.repo'

type Row = {id: string; participantId: string; amount: number; reason: string; revertsId: string | null; matchId?: string | null}

function fakeTx(balances: Record<string, number>, rows: Row[]) {
    const created: Array<Record<string, unknown>> = []
    const deleted: string[] = []

    const tx = {
        participant: {
            findUnique: vi.fn(async ({where}: {where: {id: string}}) =>
                where.id in balances ? {balance: balances[where.id]} : null,
            ),
            update: vi.fn(async ({where, data}: {where: {id: string}; data: {balance: number}}) => {
                balances[where.id] = data.balance
            }),
        },
        transaction: {
            findUnique: vi.fn(async ({where}: {where: {id: string}}) => {
                const row = rows.find((r) => r.id === where.id)
                if (!row) return null
                const revertedBy = rows.find((r) => r.revertsId === row.id)
                return {...row, revertedBy: revertedBy ? {id: revertedBy.id} : null}
            }),
            create: vi.fn(async ({data}: {data: Record<string, unknown>}) => {
                created.push(data)
                return data
            }),
            delete: vi.fn(async ({where}: {where: {id: string}}) => {
                deleted.push(where.id)
            }),
        },
    }

    return {tx: tx as unknown as Tx, created, deleted, balances}
}

const purchase: Row = {id: 't1', participantId: 'p1', amount: -40, reason: 'Zakup', revertsId: null}
const revertOfPurchase: Row = {id: 't2', participantId: 'p1', amount: 40, reason: 'REVERT: Zakup', revertsId: 't1'}

describe('revertTransaction', () => {
    it('records the reverted id and nets the amount', async () => {
        const {tx, created, balances} = fakeTx({p1: 60}, [purchase])

        await revertTransaction('t1', tx)

        expect(created).toEqual([
            expect.objectContaining({participantId: 'p1', amount: 40, revertsId: 't1', balanceAfter: 100}),
        ])
        expect(balances.p1).toBe(100)
    })

    it('gives the revert the match id of the payout, so reverting the match nets the pair', async () => {
        const payout: Row = {id: 't4', participantId: 'p1', amount: 40, reason: 'Wygrana meczu', revertsId: null, matchId: 'm1'}
        const {tx, created} = fakeTx({p1: 100}, [payout])

        await revertTransaction('t4', tx)

        expect(created).toEqual([expect.objectContaining({amount: -40, matchId: 'm1', revertsId: 't4'})])
    })

    it('refuses a second revert of the same transaction', async () => {
        const {tx, created, balances} = fakeTx({p1: 100}, [purchase, revertOfPurchase])

        await expect(revertTransaction('t1', tx)).rejects.toThrow('Ta transakcja została już cofnięta')
        expect(created).toEqual([])
        expect(balances.p1).toBe(100)
    })

    it('says it was already reverted even when the balance could not cover it', async () => {
        const {tx, created} = fakeTx({p1: 10}, [purchase, revertOfPurchase].map((r) => ({...r, amount: -r.amount})))

        await expect(revertTransaction('t1', tx)).rejects.toThrow('Ta transakcja została już cofnięta')
        expect(created).toEqual([])
    })

    it('turns a simultaneous second revert, caught by the unique index, into the same refusal', async () => {
        const {tx} = fakeTx({p1: 60}, [purchase])
        vi.mocked(tx.transaction.create).mockRejectedValueOnce(
            new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {code: 'P2002', clientVersion: 'test'}),
        )

        await expect(revertTransaction('t1', tx)).rejects.toThrow('Ta transakcja została już cofnięta')
    })

    it('refuses to revert a revert', async () => {
        const {tx, created} = fakeTx({p1: 100}, [purchase, revertOfPurchase])

        await expect(revertTransaction('t2', tx)).rejects.toThrow('Nie można cofnąć cofnięcia')
        expect(created).toEqual([])
    })

    it('still refuses a revert that would overdraw the balance', async () => {
        const win: Row = {id: 't3', participantId: 'p1', amount: 50, reason: 'Wygrana', revertsId: null}
        const {tx, created} = fakeTx({p1: 20}, [win])

        await expect(revertTransaction('t3', tx)).rejects.toThrow('poniżej zera')
        expect(created).toEqual([])
    })
})

describe('deleteTransaction', () => {
    it('refuses to delete a reverted transaction', async () => {
        const {tx, deleted, balances} = fakeTx({p1: 100}, [purchase, revertOfPurchase])

        await expect(deleteTransaction('t1', tx)).rejects.toThrow('Najpierw usuń cofnięcie tej transakcji')
        expect(deleted).toEqual([])
        expect(balances.p1).toBe(100)
    })

    it('deletes a revert row, which undoes the revert', async () => {
        const {tx, deleted, balances} = fakeTx({p1: 100}, [purchase, revertOfPurchase])

        await deleteTransaction('t2', tx)

        expect(deleted).toEqual(['t2'])
        expect(balances.p1).toBe(60)
    })
})
