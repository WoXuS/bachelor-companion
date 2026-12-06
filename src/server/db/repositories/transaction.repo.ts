import {Prisma} from '@prisma/client'
import {badRequest, conflict, notFound} from '@/lib/errors'
import {prisma} from '../prisma'
import {Tx, withTx} from '../transaction'

export function listTransactions({
    participantId,
    order = 'desc',
}: {participantId?: string; order?: 'asc' | 'desc'}) {
    return prisma.transaction.findMany({
        where: participantId ? {participantId} : undefined,
        orderBy: {createdAt: order},
        include: {
            participant: {select: {id: true, name: true, balance: true}},
            counterparty: {select: {id: true, name: true}},
            revertedBy: {select: {id: true}},
        },
    })
}

async function loadForRollback(
    tx: Tx,
    id: string,
    refuse: (original: {revertsId: string | null; revertedBy: {id: string} | null}) => void,
) {
    const original = await tx.transaction.findUnique({where: {id}, include: {revertedBy: {select: {id: true}}}})
    if (!original) throw notFound('Nie znaleziono transakcji')
    refuse(original)

    const participant = await tx.participant.findUnique({
        where: {id: original.participantId},
        select: {balance: true},
    })
    if (!participant) throw notFound('Nie znaleziono uczestnika')

    const balanceAfter = participant.balance - original.amount
    if (balanceAfter < 0) {
        throw badRequest(`Operacja obniżyłaby saldo poniżej zera dla ${original.participantId}.`)
    }
    return {original, balanceAfter}
}

const alreadyReverted = () => conflict('Ta transakcja została już cofnięta')

export async function revertTransaction(id: string, tx?: Tx) {
    try {
        return await withTx(async (tx) => {
            const {original, balanceAfter} = await loadForRollback(tx, id, (o) => {
                if (o.revertsId) throw badRequest('Nie można cofnąć cofnięcia')
                if (o.revertedBy) throw alreadyReverted()
            })

            const created = await tx.transaction.create({
                data: {
                    participantId: original.participantId,
                    amount: -original.amount,
                    reason: `REVERT: ${original.reason}`,
                    balanceAfter,
                    revertsId: original.id,
                    matchId: original.matchId,
                },
            })
            await tx.participant.update({
                where: {id: original.participantId},
                data: {balance: balanceAfter},
            })
            return created
        }, tx)
    } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw alreadyReverted()
        throw e
    }
}

export function deleteTransaction(id: string, tx?: Tx) {
    return withTx(async (tx) => {
        const {original, balanceAfter} = await loadForRollback(tx, id, (o) => {
            if (o.revertedBy) throw conflict('Najpierw usuń cofnięcie tej transakcji')
        })

        await tx.transaction.delete({where: {id: original.id}})
        await tx.participant.update({
            where: {id: original.participantId},
            data: {balance: balanceAfter},
        })
        return {ok: true}
    }, tx)
}
