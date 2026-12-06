import {describe, expect, it, vi} from 'vitest'
import {Prisma} from '@prisma/client'
import type {Tx} from '../transaction'
import {applyLedgerEntry, reverseMatchTransactions, transferBetween} from './economy.service'

type LedgerRow = {participantId: string; amount: number}

function fakeTx(balances: Record<string, number>, rows: LedgerRow[] = [], names: Record<string, string> = {}) {
    const created: unknown[] = []
    const updates: Array<{id: string; balance?: number; increment?: number}> = []
    const deleted: string[] = []

    const tx = {
        participant: {
            findUnique: vi.fn(async ({where}: {where: {id: string}}) =>
                where.id in balances ? {id: where.id, balance: balances[where.id], name: names[where.id] ?? where.id} : null,
            ),
            findMany: vi.fn(async ({where}: {where: {id: {in: string[]}}}) =>
                where.id.in.map((id) => ({id, balance: balances[id] ?? 0, name: names[id] ?? id})),
            ),
            update: vi.fn(async ({where, data}: {
                where: {id: string; balance?: {gte: number}}
                data: {balance: {increment: number}}
            }) => {
                const missing = !(where.id in balances)
                if (missing || (where.balance && balances[where.id] < where.balance.gte)) {
                    throw new Prisma.PrismaClientKnownRequestError('Record to update not found', {code: 'P2025', clientVersion: 'test'})
                }
                balances[where.id] += data.balance.increment
                updates.push({id: where.id, increment: data.balance.increment})
                return {balance: balances[where.id]}
            }),
        },
        transaction: {
            create: vi.fn(async ({data}: {data: unknown}) => {
                created.push(data)
                return data
            }),
            deleteMany: vi.fn(async ({where}: {where: {matchId: string}}) => {
                deleted.push(where.matchId)
                return {count: rows.length}
            }),
        },
        $queryRaw: vi.fn(async () => rows),
    }

    return {tx: tx as unknown as Tx, created, updates, deleted, balances}
}

describe('applyLedgerEntry', () => {
    it('records the balance after the entry and updates the participant', async () => {
        const {tx, created, balances} = fakeTx({p1: 100})

        await applyLedgerEntry(tx, {participantId: 'p1', amount: 50, reason: 'Wygrana'})

        expect(created).toEqual([
            expect.objectContaining({participantId: 'p1', amount: 50, reason: 'Wygrana', balanceAfter: 150}),
        ])
        expect(balances.p1).toBe(150)
    })

    it('allows a debit that lands exactly on zero', async () => {
        const {tx, balances} = fakeTx({p1: 50})
        await applyLedgerEntry(tx, {participantId: 'p1', amount: -50, reason: 'Zakup'})
        expect(balances.p1).toBe(0)
    })

    it('keeps both of two interleaved debits instead of losing one', async () => {
        const {tx, balances} = fakeTx({p1: 100})

        await Promise.all([
            applyLedgerEntry(tx, {participantId: 'p1', amount: -30, reason: 'Zakup A'}),
            applyLedgerEntry(tx, {participantId: 'p1', amount: -30, reason: 'Zakup B'}),
        ])

        expect(balances.p1).toBe(40)
    })

    it('never writes a balance it read earlier', async () => {
        const {tx} = fakeTx({p1: 100})

        await applyLedgerEntry(tx, {participantId: 'p1', amount: -30, reason: 'Zakup'})

        expect(tx.participant.update).toHaveBeenCalledWith({
            where: {id: 'p1', balance: {gte: 30}},
            data: {balance: {increment: -30}},
            select: {balance: true},
        })
        expect(tx.participant.findUnique).not.toHaveBeenCalled()
    })

    it('records the balance after both of two interleaved entries', async () => {
        const {tx, created} = fakeTx({p1: 100})

        await Promise.all([
            applyLedgerEntry(tx, {participantId: 'p1', amount: -30, reason: 'A'}),
            applyLedgerEntry(tx, {participantId: 'p1', amount: 50, reason: 'B'}),
        ])

        expect(created.map((c) => (c as {balanceAfter: number}).balanceAfter).sort((a, b) => a - b)).toEqual([70, 120])
    })

    it('refuses a debit that would overdraw the balance', async () => {
        const {tx, created, balances} = fakeTx({p1: 40})

        await expect(
            applyLedgerEntry(tx, {participantId: 'p1', amount: -50, reason: 'Zakup'}),
        ).rejects.toThrow('Niewystarczające środki')

        expect(created).toEqual([])
        expect(balances.p1).toBe(40)
    })

    it('fails when the participant does not exist', async () => {
        const {tx} = fakeTx({})
        await expect(
            applyLedgerEntry(tx, {participantId: 'ghost', amount: 10, reason: 'x'}),
        ).rejects.toThrow('Nie znaleziono uczestnika')
    })

    it('defaults the optional relation fields', async () => {
        const {tx, created} = fakeTx({p1: 0})
        await applyLedgerEntry(tx, {participantId: 'p1', amount: 10, reason: 'x'})
        expect(created[0]).toMatchObject({matchId: null, counterpartyId: null, isDoubled: false})
    })

    it('keeps the double-points marker and match link', async () => {
        const {tx, created} = fakeTx({p1: 0})
        await applyLedgerEntry(tx, {
            participantId: 'p1',
            amount: 20,
            reason: 'x',
            matchId: 'm1',
            isDoubled: true,
        })
        expect(created[0]).toMatchObject({matchId: 'm1', isDoubled: true})
    })
})

const sqlOf = (call: unknown[]) => (call[0] as string[]).join('?')

describe('transferBetween', () => {
    it('locks both participants in id order before moving money, so opposite transfers cannot deadlock', async () => {
        const {tx, balances} = fakeTx({b: 100, a: 100})

        await transferBetween({fromId: 'b', toId: 'a', amount: 30, reasonTo: 'Przelew'}, tx)

        const lock = vi.mocked(tx.$queryRaw).mock
        expect(sqlOf(lock.calls[0])).toMatch(/FROM "Participant" WHERE id IN \(\?\) ORDER BY id FOR UPDATE/)
        expect(lock.calls[0][1]).toMatchObject({values: ['b', 'a']})
        expect(lock.invocationCallOrder[0]).toBeLessThan(vi.mocked(tx.participant.update).mock.invocationCallOrder[0])
        expect(balances).toEqual({a: 130, b: 70})
    })
})

describe('reverseMatchTransactions', () => {
    it('gives back what the match paid out', async () => {
        const {tx, updates, deleted, balances} = fakeTx({p1: 150, p2: 90}, [
            {participantId: 'p1', amount: 50},
            {participantId: 'p2', amount: 40},
        ])

        await reverseMatchTransactions('m1', tx)

        expect(balances).toEqual({p1: 100, p2: 50})
        expect(updates).toEqual([
            {id: 'p1', increment: -50},
            {id: 'p2', increment: -40},
        ])
        expect(deleted).toEqual(['m1'])
    })

    it('leaves a payout that was already reverted by hand at zero and removes both rows', async () => {
        const {tx, updates, deleted, balances} = fakeTx({p1: 100}, [
            {participantId: 'p1', amount: 40},
            {participantId: 'p1', amount: -40},
        ])

        await reverseMatchTransactions('m1', tx)

        expect(balances.p1).toBe(100)
        expect(updates).toEqual([])
        expect(deleted).toEqual(['m1'])
    })

    it('nets multiple entries for the same participant', async () => {
        const {tx, updates, balances} = fakeTx({p1: 100}, [
            {participantId: 'p1', amount: 50},
            {participantId: 'p1', amount: -20},
        ])

        await reverseMatchTransactions('m1', tx)

        expect(balances.p1).toBe(70)
        expect(updates).toEqual([{id: 'p1', increment: -30}])
    })

    it('refuses to reverse when it would overdraw a balance', async () => {
        const {tx, updates, deleted, balances} = fakeTx({p1: 10}, [
            {participantId: 'p1', amount: 50},
        ])

        await expect(reverseMatchTransactions('m1', tx)).rejects.toThrow(/poniżej zera/)

        expect(updates).toEqual([])
        expect(deleted).toEqual([])
        expect(balances.p1).toBe(10)
    })

    it('locks the match rows before reading what to net, so a second revert finds nothing', async () => {
        const {tx} = fakeTx({p1: 150}, [{participantId: 'p1', amount: 50}])

        await reverseMatchTransactions('m1', tx)

        const sql = (vi.mocked(tx.$queryRaw).mock.calls[0][0] as unknown as string[]).join('?')
        expect(sql).toContain('FOR UPDATE')
        expect(vi.mocked(tx.$queryRaw).mock.invocationCallOrder[0]).toBeLessThan(
            vi.mocked(tx.participant.update).mock.invocationCallOrder[0],
        )
    })

    it('locks the participants it pays back in id order, after the match rows', async () => {
        const {tx} = fakeTx({p2: 150, p1: 150}, [{participantId: 'p2', amount: 50}, {participantId: 'p1', amount: 50}])

        await reverseMatchTransactions('m1', tx)

        const calls = vi.mocked(tx.$queryRaw).mock
        expect(sqlOf(calls.calls[1])).toMatch(/FROM "Participant" WHERE id IN \(\?\) ORDER BY id FOR UPDATE/)
        expect(calls.calls[1][1]).toMatchObject({values: ['p2', 'p1']})
        expect(calls.invocationCallOrder[1]).toBeLessThan(vi.mocked(tx.participant.update).mock.invocationCallOrder[0])
    })

    it('names the participant, not their id, when it refuses', async () => {
        const {tx} = fakeTx({p1: 10}, [{participantId: 'p1', amount: 50}], {p1: 'Antoni'})

        await expect(reverseMatchTransactions('m1', tx)).rejects.toThrow(
            'Nie można cofnąć: saldo spadłoby poniżej zera (Antoni).',
        )
    })

    it('refuses when a balance dropped after the check, before the update', async () => {
        const {tx, deleted} = fakeTx({p1: 60}, [{participantId: 'p1', amount: 50}], {p1: 'Antoni'})
        vi.mocked(tx.participant.findMany).mockResolvedValueOnce([{id: 'p1', balance: 60, name: 'Antoni'}] as never)
        vi.mocked(tx.participant.update).mockRejectedValueOnce(
            new Prisma.PrismaClientKnownRequestError('Record to update not found', {code: 'P2025', clientVersion: 'test'}),
        )

        await expect(reverseMatchTransactions('m1', tx)).rejects.toThrow(/poniżej zera/)
        expect(deleted).toEqual([])
    })

    it('does nothing when the match has no transactions', async () => {
        const {tx, updates, deleted} = fakeTx({p1: 100}, [])
        await reverseMatchTransactions('m1', tx)
        expect(updates).toEqual([])
        expect(deleted).toEqual([])
    })

    it('skips the update when the net delta is zero', async () => {
        const {tx, updates, deleted} = fakeTx({p1: 100}, [
            {participantId: 'p1', amount: 50},
            {participantId: 'p1', amount: -50},
        ])

        await reverseMatchTransactions('m1', tx)

        expect(updates).toEqual([])
        expect(deleted).toEqual(['m1'])
    })
})
