import {describe, expect, it, vi} from 'vitest'
import {Prisma} from '@prisma/client'
import type {Tx} from '../transaction'
import {deleteTransaction, revertTransaction} from './economy.service'

type Row = {id: string; participantId: string; amount: number; reason: string; revertsId: string | null; matchId?: string | null}

function fakeTx(balances: Record<string, number>, rows: Row[]) {
    const created: Array<Record<string, unknown>> = []
    const deleted: string[] = []

    const tx = {
        $queryRaw: vi.fn(async () => []),
        participant: {
            findUnique: vi.fn(async ({where}: {where: {id: string}}) =>
                where.id in balances ? {balance: balances[where.id], name: 'Antoni'} : null,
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

    it('locks the transaction row before reading whether it was reverted', async () => {
        const {tx} = fakeTx({p1: 60}, [purchase])

        await revertTransaction('t1', tx)

        const sql = (vi.mocked(tx.$queryRaw).mock.calls[0][0] as unknown as string[]).join('?')
        expect(sql).toContain('FOR UPDATE')
        expect(vi.mocked(tx.$queryRaw).mock.invocationCallOrder[0]).toBeLessThan(
            vi.mocked(tx.transaction.findUnique).mock.invocationCallOrder[0],
        )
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

    it('still refuses a revert that would overdraw the balance, naming the participant', async () => {
        const win: Row = {id: 't3', participantId: 'p1', amount: 50, reason: 'Wygrana', revertsId: null}
        const {tx, created, balances} = fakeTx({p1: 20}, [win])

        await expect(revertTransaction('t3', tx)).rejects.toThrow('Operacja obniżyłaby saldo poniżej zera (Antoni).')
        expect(created).toEqual([])
        expect(balances.p1).toBe(20)
    })

    it('refuses to revert a revert written before reverts were linked', async () => {
        const legacy: Row = {id: 't5', participantId: 'p1', amount: 40, reason: 'REVERT: Zakup', revertsId: null}
        const {tx, created} = fakeTx({p1: 100}, [legacy])

        await expect(revertTransaction('t5', tx)).rejects.toThrow('Nie można cofnąć cofnięcia')
        expect(created).toEqual([])
    })

    it('keeps both of two interleaved reverts on one participant', async () => {
        const a: Row = {id: 'a', participantId: 'p1', amount: -10, reason: 'A', revertsId: null}
        const b: Row = {id: 'b', participantId: 'p1', amount: -20, reason: 'B', revertsId: null}
        const {tx, balances} = fakeTx({p1: 100}, [a, b])

        await Promise.all([revertTransaction('a', tx), revertTransaction('b', tx)])

        expect(balances.p1).toBe(130)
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
