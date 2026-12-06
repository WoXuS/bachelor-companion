import {prisma} from '@/server/db/prisma'
import {Prisma} from "@prisma/client"
import {badRequest, conflict} from '@/lib/errors'
import {type Tx, withTx} from '../transaction'
import {applyLedgerEntry, lockParticipantsInOrder, reverseMatchTransactions} from './economy.service'

const GROOM_POINTS = 20
const AUDIENCE_POINTS = 40
const AUDIENCE_BONUS = 50
const AUDIENCE_BONUS_PAYOUT_ID = 'quiz-audience-bonus'
const AUDIENCE_BONUS_REASON = 'Najwięcej poprawnych odpowiedzi w quizie publiki'

const groomReason = (number: number) => `Pytanie do pana młodego #${number} - poprawna odpowiedź`
const audienceReason = (number: number) => `Pytanie do publiki #${number} - poprawna odpowiedź`

async function reversePayout(
    tx: Tx,
    payoutId: string,
    legacy: {where: Prisma.TransactionWhereInput; take?: number},
) {
    if (await tx.transaction.count({where: {matchId: payoutId}}) === 0) {
        const untagged = await tx.transaction.findMany({
            where: {...legacy.where, matchId: null, revertsId: null, revertedBy: {is: null}},
            orderBy: {createdAt: 'desc'},
            take: legacy.take,
            select: {id: true},
        })
        if (untagged.length > 0) {
            await tx.transaction.updateMany({where: {id: {in: untagged.map((t) => t.id)}}, data: {matchId: payoutId}})
        }
    }
    await reverseMatchTransactions(payoutId, tx)
}

function toStringArray(json: Prisma.JsonValue | null | undefined): string[] {
    if (!json) return []
    if (Array.isArray(json)) {
        return (json as Prisma.JsonArray).filter((v): v is string => typeof v === 'string')
    }
    return []
}

export async function getGroomStats() {
    const [total, answered, correct] = await Promise.all([
        prisma.quizQuestion.count({where: {kind: 'GROOM', active: true}}),
        prisma.quizQuestion.count({where: {kind: 'GROOM', active: true, answeredAt: {not: null}}}),
        prisma.quizQuestion.count({where: {kind: 'GROOM', active: true, groomCorrect: true}}),
    ])
    const incorrect = Math.max(0, answered - correct)
    return {
        total,
        answered,
        correct,
        incorrect,
        pointsEarned: correct * GROOM_POINTS,
        shots: incorrect,
    }
}

export async function undoLastGroom(outerTx?: Tx) {
    return withTx(async (tx) => {
        const last = await tx.quizQuestion.findFirst({
            where: {kind: 'GROOM', active: true, answeredAt: {not: null}},
            orderBy: [{answeredAt: 'desc'}, {number: 'desc'}],
        })
        if (!last) throw badRequest('Brak odpowiedzi do cofnięcia')

        const {count} = await tx.quizQuestion.updateMany({
            where: {id: last.id, answeredAt: {not: null}},
            data: {answeredAt: null, groomCorrect: null},
        })
        if (count === 0) throw conflict('Ta odpowiedź została już cofnięta')

        if (last.groomCorrect) {
            await reversePayout(tx, last.id, {where: {reason: groomReason(last.number)}, take: 1})
        }

        return {undoneQuestionNumber: last.number}
    }, outerTx)
}

export async function undoLastAudience(outerTx?: Tx) {
    return withTx(async (tx): Promise<{undoneBonus: true} | {undoneQuestionNumber: number; participantId: string}> => {
        const meta = await tx.quizMeta.findUnique({where: {id: 'singleton'}})
        if (meta?.audienceBonusGranted) {
            const {count} = await tx.quizMeta.updateMany({
                where: {id: 'singleton', audienceBonusGranted: true},
                data: {audienceBonusGranted: false},
            })
            if (count === 0) throw conflict('Bonus został już cofnięty')
            await reversePayout(tx, AUDIENCE_BONUS_PAYOUT_ID, {where: {reason: {startsWith: AUDIENCE_BONUS_REASON}}})
            return {undoneBonus: true}
        }

        const last = await tx.quizQuestion.findFirst({
            where: {kind: 'AUDIENCE', active: true, answeredAt: {not: null}, awardedParticipantId: {not: null}},
            orderBy: [{answeredAt: 'desc'}, {number: 'desc'}],
        })
        if (!last) throw badRequest('Brak odpowiedzi do cofnięcia')

        const winnerId = last.awardedParticipantId!

        const {count} = await tx.quizQuestion.updateMany({
            where: {id: last.id, answeredAt: {not: null}},
            data: {answeredAt: null, awardedParticipantId: null},
        })
        if (count === 0) throw conflict('Ta odpowiedź została już cofnięta')

        await reversePayout(tx, last.id, {where: {reason: audienceReason(last.number), participantId: winnerId}, take: 1})

        return {undoneQuestionNumber: last.number, participantId: winnerId}
    }, outerTx)
}

export async function getAudienceStandings() {
    return prisma.$transaction(async (tx) => {
        const cfg = await tx.shopConfig.findUnique({where: {id: 'singleton'}})
        const excludeIds = toStringArray(cfg?.audienceExcludeIds)

        const rows = await tx.quizQuestion.groupBy({
            by: ['awardedParticipantId'],
            where: {kind: 'AUDIENCE', active: true, awardedParticipantId: {not: null}},
            _count: {_all: true},
        })

        const counts = rows
            .filter(r => r.awardedParticipantId && !excludeIds.includes(r.awardedParticipantId))
            .map(r => ({participantId: r.awardedParticipantId as string, correct: r._count._all}))

        const candidates = await tx.participant.findMany({
            where: {id: {notIn: excludeIds}},
            select: {id: true, name: true},
            orderBy: {name: 'asc'},
        })

        const byId = new Map(counts.map(c => [c.participantId, c.correct]))
        const full = candidates.map(c => ({
            id: c.id,
            name: c.name,
            correct: byId.get(c.id) ?? 0,
        }))

        full.sort((a, b) => b.correct - a.correct || a.name.localeCompare(b.name))

        const maxCorrect = full.length ? Math.max(...full.map(x => x.correct)) : 0

        const meta = await tx.quizMeta.findUnique({where: {id: 'singleton'}})
        const bonusGranted = !!meta?.audienceBonusGranted
        const winners = bonusGranted
            ? full.filter(x => x.correct === maxCorrect && maxCorrect > 0).map(x => x.id)
            : []

        return {standings: full, maxCorrect, bonusGranted, winners}
    })
}

export async function getNextQuestion(kind: 'GROOM' | 'AUDIENCE') {
    const [q, total, answered] = await Promise.all([
        prisma.quizQuestion.findFirst({where: {kind, active: true, answeredAt: null}, orderBy: {number: 'asc'}}),
        prisma.quizQuestion.count({where: {kind, active: true}}),
        prisma.quizQuestion.count({where: {kind, active: true, answeredAt: {not: null}}}),
    ])
    return {
        question: q ? {
            id: q.id, number: q.number, text: q.text, audioUrl: q.audioUrl, kind: q.kind,
        } : null,
        progress: {total, answered, nextIndex: (answered + 1), done: answered >= total},
    }
}

export async function markGroom(questionId: string, correct: boolean, outerTx?: Tx) {
    return withTx(async (tx) => {
        const [cfg, q] = await Promise.all([
            tx.shopConfig.findUnique({where: {id: 'singleton'}}),
            tx.quizQuestion.findUnique({where: {id: questionId}}),
        ])
        if (!q || q.kind !== 'GROOM' || !q.active) throw badRequest('Nieprawidłowe pytanie')

        const {count} = await tx.quizQuestion.updateMany({
            where: {id: q.id, answeredAt: null},
            data: {answeredAt: new Date(), groomCorrect: correct},
        })
        if (count === 0) throw conflict('Pytanie już ocenione')

        if (correct && cfg?.groomParticipantId) {
            await applyLedgerEntry(tx, {
                participantId: cfg.groomParticipantId,
                amount: GROOM_POINTS,
                reason: groomReason(q.number),
                matchId: q.id,
            })
        }

        return true
    }, outerTx)
}

export async function awardAudience(questionId: string, participantId: string, outerTx?: Tx) {
    return withTx(async (tx) => {
        const q = await tx.quizQuestion.findUnique({where: {id: questionId}})
        if (!q || q.kind !== 'AUDIENCE' || !q.active) throw badRequest('Nieprawidłowe pytanie')

        const {count} = await tx.quizQuestion.updateMany({
            where: {id: q.id, answeredAt: null},
            data: {answeredAt: new Date(), awardedParticipantId: participantId},
        })
        if (count === 0) throw conflict('Pytanie już rozliczone')

        await applyLedgerEntry(tx, {
            participantId,
            amount: AUDIENCE_POINTS,
            reason: audienceReason(q.number),
            matchId: q.id,
        })

        return true
    }, outerTx)
}

export async function finalizeAudienceBonus(outerTx?: Tx) {
    return withTx(async (tx) => {
        const meta = await tx.quizMeta.findUnique({where: {id: 'singleton'}})
        if (meta?.audienceBonusGranted) {
            return computeAudienceWinners(tx, false)
        }

        const [total, answered] = await Promise.all([
            tx.quizQuestion.count({where: {kind: 'AUDIENCE', active: true}}),
            tx.quizQuestion.count({where: {kind: 'AUDIENCE', active: true, answeredAt: {not: null}}}),
        ])
        if (total === 0 || answered < total) {
            throw badRequest('Nie wszystkie pytania do publiki zostały jeszcze rozliczone')
        }

        await tx.quizMeta.createMany({data: [{id: 'singleton'}], skipDuplicates: true})
        const {count} = await tx.quizMeta.updateMany({
            where: {id: 'singleton', audienceBonusGranted: false},
            data: {audienceBonusGranted: true},
        })
        return computeAudienceWinners(tx, count === 1)
    }, outerTx)
}

async function computeAudienceWinners(
    tx: Prisma.TransactionClient,
    grant: boolean
) {
    const cfg = await tx.shopConfig.findUnique({where: {id: 'singleton'}})
    const excludeIds = toStringArray(cfg?.audienceExcludeIds)

    const rows = await tx.quizQuestion.groupBy({
        by: ['awardedParticipantId'],
        where: {kind: 'AUDIENCE', active: true, awardedParticipantId: {not: null}},
        _count: {_all: true},
    })

    const counts = rows
        .filter(r => r.awardedParticipantId && !excludeIds.includes(r.awardedParticipantId))
        .map(r => ({participantId: r.awardedParticipantId as string, correct: r._count._all}))

    if (counts.length === 0) return {winners: [], maxCorrect: 0}

    const maxCorrect = Math.max(...counts.map(c => c.correct))
    const winners = counts.filter(c => c.correct === maxCorrect)

    if (grant) {
        await lockParticipantsInOrder(tx, winners.map((w) => w.participantId))
        for (const w of winners) {
            const exists = await tx.participant.findUnique({where: {id: w.participantId}, select: {id: true}})
            if (!exists) continue
            await applyLedgerEntry(tx, {
                participantId: w.participantId,
                amount: AUDIENCE_BONUS,
                reason: `${AUDIENCE_BONUS_REASON} (${w.correct}) - bonus`,
                matchId: AUDIENCE_BONUS_PAYOUT_ID,
            })
        }
    }

    const enriched = await tx.participant.findMany({
        where: {id: {in: winners.map(w => w.participantId)}},
        select: {id: true, name: true},
    })

    return {
        winners: winners.map(w => ({
            participantId: w.participantId,
            name: enriched.find(e => e.id === w.participantId)?.name ?? '-',
            correct: w.correct,
        })),
        maxCorrect,
    }
}

