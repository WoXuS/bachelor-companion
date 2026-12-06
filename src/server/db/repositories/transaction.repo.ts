import {prisma} from '../prisma'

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
