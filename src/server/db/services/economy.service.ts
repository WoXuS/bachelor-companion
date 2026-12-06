import {Prisma} from '@prisma/client'
import {badRequest, conflict, notFound} from '@/lib/errors'
import {Tx, withTx} from '../transaction'
import {computeEffectivePrice, getShopConfig} from './pricing.service'
import {prisma} from '../prisma'

const DOUBLE_POINTS_KEY = 'double-points-4'
const DOUBLE_POINTS_PACK = 4

export type LedgerEntry = {
    participantId: string
    amount: number
    reason: string
    matchId?: string | null
    counterpartyId?: string | null
    isDoubled?: boolean
}

export const undoRefusal = (name: string) => `Nie można cofnąć: saldo spadłoby poniżej zera (${name}).`

export async function moveBalance(
    tx: Tx,
    participantId: string,
    amount: number,
    refusal: (name: string) => string,
) {
    try {
        const {balance} = await tx.participant.update({
            where: {id: participantId, balance: {gte: -amount}},
            data: {balance: {increment: amount}},
            select: {balance: true},
        })
        return balance
    } catch (e) {
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025')) throw e
        const participant = await tx.participant.findUnique({where: {id: participantId}, select: {name: true}})
        if (!participant) throw notFound('Nie znaleziono uczestnika')
        throw badRequest(refusal(participant.name))
    }
}

export async function lockParticipantsInOrder(tx: Tx, participantIds: string[]) {
    if (participantIds.length === 0) return
    await tx.$queryRaw`SELECT id FROM "Participant" WHERE id IN (${Prisma.join(participantIds)}) ORDER BY id FOR UPDATE`
}

export async function applyLedgerEntry(tx: Tx, entry: LedgerEntry) {
    const balanceAfter = await moveBalance(tx, entry.participantId, entry.amount, () => 'Niewystarczające środki')

    const created = await tx.transaction.create({
        data: {
            participantId: entry.participantId,
            amount: entry.amount,
            reason: entry.reason,
            balanceAfter,
            matchId: entry.matchId ?? null,
            counterpartyId: entry.counterpartyId ?? null,
            isDoubled: entry.isDoubled ?? false,
        },
    })
    return created
}

type RollbackTarget = {reason: string; revertsId: string | null; revertedBy: {id: string} | null}

async function rollBack(tx: Tx, id: string, refuse: (original: RollbackTarget) => void) {
    await tx.$queryRaw`SELECT id FROM "Transaction" WHERE id = ${id} FOR UPDATE`
    const original = await tx.transaction.findUnique({where: {id}, include: {revertedBy: {select: {id: true}}}})
    if (!original) throw notFound('Nie znaleziono transakcji')
    refuse(original)

    const balanceAfter = await moveBalance(
        tx,
        original.participantId,
        -original.amount,
        (name) => `Operacja obniżyłaby saldo poniżej zera (${name}).`,
    )
    return {original, balanceAfter}
}

const alreadyReverted = () => conflict('Ta transakcja została już cofnięta')

export async function revertTransaction(id: string, tx?: Tx) {
    try {
        return await withTx(async (tx) => {
            const {original, balanceAfter} = await rollBack(tx, id, (o) => {
                if (o.revertsId || o.reason.startsWith('REVERT: ')) throw badRequest('Nie można cofnąć cofnięcia')
                if (o.revertedBy) throw alreadyReverted()
            })

            return tx.transaction.create({
                data: {
                    participantId: original.participantId,
                    amount: -original.amount,
                    reason: `REVERT: ${original.reason}`,
                    balanceAfter,
                    revertsId: original.id,
                    matchId: original.matchId,
                },
            })
        }, tx)
    } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw alreadyReverted()
        throw e
    }
}

export function deleteTransaction(id: string, tx?: Tx) {
    return withTx(async (tx) => {
        const {original} = await rollBack(tx, id, (o) => {
            if (o.revertedBy) throw conflict('Najpierw usuń cofnięcie tej transakcji')
        })

        await tx.transaction.delete({where: {id: original.id}})
        return {ok: true}
    }, tx)
}

export function addTransaction(entry: LedgerEntry, tx?: Tx) {
    return withTx((db) => applyLedgerEntry(db, entry), tx)
}

export function reverseMatchTransactions(matchId: string, tx?: Tx) {
    return withTx(async (db) => {
        const rows = await db.$queryRaw<Array<{participantId: string; amount: number}>>`
            SELECT "participantId", amount FROM "Transaction" WHERE "matchId" = ${matchId} FOR UPDATE`
        if (rows.length === 0) return

        const deltaByParticipant = new Map<string, number>()
        for (const row of rows) {
            deltaByParticipant.set(
                row.participantId,
                (deltaByParticipant.get(row.participantId) ?? 0) - row.amount,
            )
        }

        await lockParticipantsInOrder(db, [...deltaByParticipant.keys()])
        const participants = await db.participant.findMany({
            where: {id: {in: [...deltaByParticipant.keys()]}},
            select: {id: true, balance: true, name: true},
        })
        for (const p of participants) {
            if (p.balance + (deltaByParticipant.get(p.id) ?? 0) < 0) throw badRequest(undoRefusal(p.name))
        }

        for (const [participantId, delta] of deltaByParticipant) {
            if (delta !== 0) await moveBalance(db, participantId, delta, undoRefusal)
        }

        await db.transaction.deleteMany({where: {matchId}})
    }, tx)
}

export async function purchaseFor(participantId: string, itemId: string) {
    const [item, cfg] = await Promise.all([
        prisma.shopItem.findUnique({where: {id: itemId}}),
        getShopConfig(),
    ])
    if (!item) throw notFound('Nie znaleziono przedmiotu')

    const {value: price, source, appliedPercent} = computeEffectivePrice(
        item.cost,
        {enabled: cfg.discountsEnabled, percent: cfg.discountPercent},
        {overrideEnabled: item.adjustOverrideEnabled, percent: item.adjustPercent},
    )

    return withTx(async (tx) => {
        if (item.key === DOUBLE_POINTS_KEY) {
            await tx.participantBuff.upsert({
                where: {participantId},
                create: {
                    participantId,
                    type: 'DOUBLE_POINTS',
                    remainingMatches: DOUBLE_POINTS_PACK,
                    active: true,
                },
                update: {
                    remainingMatches: {increment: DOUBLE_POINTS_PACK},
                    active: true,
                    type: 'DOUBLE_POINTS',
                },
            })
        }

        const suffix =
            source === 'item'
                ? ` (override ${appliedPercent > 0 ? '+' : ''}${appliedPercent}%)`
                : source === 'global'
                    ? ` (${appliedPercent}%)`
                    : ''

        return applyLedgerEntry(tx, {
            participantId,
            amount: -price,
            reason: `Zakup: ${item.label}${suffix}`,
        })
    })
}

export function transferBetween(
    params: {
        fromId: string
        toId: string
        amount: number
        reasonTo: string
        reasonFrom?: string | null
        matchId?: string | null
    },
    tx?: Tx,
) {
    const {fromId, toId, amount, reasonTo, reasonFrom, matchId} = params
    if (fromId === toId) throw badRequest('Nie można przelać samemu sobie')
    if (amount <= 0) throw badRequest('Kwota musi być większa od zera')

    return withTx(async (db) => {
        await lockParticipantsInOrder(db, [fromId, toId])
        const prefix = matchId ? '' : 'TRANSAKCJA: '
        const txOut = await applyLedgerEntry(db, {
            participantId: fromId,
            amount: -amount,
            reason: `${prefix}${reasonFrom ?? reasonTo}`,
            counterpartyId: toId,
            matchId,
        })
        const txIn = await applyLedgerEntry(db, {
            participantId: toId,
            amount,
            reason: `${prefix}${reasonTo}`,
            counterpartyId: fromId,
            matchId,
        })
        return {txOut, txIn}
    }, tx)
}
