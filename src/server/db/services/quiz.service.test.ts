import {describe, expect, it, vi} from 'vitest'
import {Prisma} from '@prisma/client'
import type {Tx} from '../transaction'
import {AppError} from '@/lib/errors'
import {awardAudience, finalizeAudienceBonus, markGroom, undoLastAudience, undoLastGroom} from './quiz.service'

type Question = {
    id: string
    kind: 'GROOM' | 'AUDIENCE'
    number: number
    active: boolean
    answeredAt: Date | null
    groomCorrect: boolean | null
    awardedParticipantId: string | null
}
type Row = {id: string; participantId: string; amount: number; reason: string; matchId: string | null; revertsId: string | null}
type ReasonFilter = string | {startsWith: string}

const notFound = () => new Prisma.PrismaClientKnownRequestError('Record to update not found', {code: 'P2025', clientVersion: 'test'})
const reasonMatches = (reason: string, filter: ReasonFilter) =>
    typeof filter === 'string' ? reason === filter : reason.startsWith(filter.startsWith)

function quizDb(opts: {
    balances: Record<string, number>
    names?: Record<string, string>
    questions?: Array<Partial<Question> & Pick<Question, 'id' | 'kind' | 'number'>>
    groomId?: string | null
    bonusGranted?: boolean
    ledger?: Array<Partial<Row> & Pick<Row, 'participantId' | 'amount' | 'reason'>>
}) {
    const balances = {...opts.balances}
    const names = opts.names ?? {}
    const config = {groomParticipantId: opts.groomId ?? null, audienceExcludeIds: []}
    let meta = opts.bonusGranted === undefined ? null : {id: 'singleton', audienceBonusGranted: opts.bonusGranted}
    let clock = 0
    const questions: Question[] = (opts.questions ?? []).map((q) => ({
        active: true, answeredAt: null, groomCorrect: null, awardedParticipantId: null, ...q,
    }))
    let ledger: Row[] = (opts.ledger ?? []).map((r, i) => ({id: `old${i}`, matchId: null, revertsId: null, ...r}))
    let nextId = 0

    const answered = (q: Question, filter: unknown) =>
        filter === undefined ? true : filter === null ? q.answeredAt === null : q.answeredAt !== null

    const tx = {
        shopConfig: {findUnique: vi.fn(async () => config)},
        quizMeta: {
            findUnique: vi.fn(async () => meta && {...meta}),
            createMany: vi.fn(async () => {
                if (meta) return {count: 0}
                meta = {id: 'singleton', audienceBonusGranted: false}
                return {count: 1}
            }),
            updateMany: vi.fn(async ({where, data}: {where: {audienceBonusGranted: boolean}; data: {audienceBonusGranted: boolean}}) => {
                if (!meta || meta.audienceBonusGranted !== where.audienceBonusGranted) return {count: 0}
                meta.audienceBonusGranted = data.audienceBonusGranted
                return {count: 1}
            }),
        },
        quizQuestion: {
            findUnique: vi.fn(async ({where}: {where: {id: string}}) => {
                const q = questions.find((x) => x.id === where.id)
                return q ? {...q} : null
            }),
            findFirst: vi.fn(async ({where}: {where: {kind: string; answeredAt: unknown; awardedParticipantId?: unknown}}) => {
                const hits = questions
                    .filter((q) => q.kind === where.kind && q.active && answered(q, where.answeredAt))
                    .filter((q) => where.awardedParticipantId === undefined || q.awardedParticipantId !== null)
                    .sort((a, b) => (b.answeredAt?.getTime() ?? 0) - (a.answeredAt?.getTime() ?? 0))
                return hits[0] ? {...hits[0]} : null
            }),
            updateMany: vi.fn(async ({where, data}: {where: {id: string; answeredAt: unknown}; data: Partial<Question>}) => {
                const q = questions.find((x) => x.id === where.id)
                if (!q || !answered(q, where.answeredAt)) return {count: 0}
                Object.assign(q, data, data.answeredAt ? {answeredAt: new Date(++clock)} : {})
                return {count: 1}
            }),
            count: vi.fn(async ({where}: {where: {kind: string; answeredAt?: unknown}}) =>
                questions.filter((q) => q.kind === where.kind && q.active && answered(q, where.answeredAt)).length,
            ),
            groupBy: vi.fn(async () => {
                const counts = new Map<string, number>()
                for (const q of questions) {
                    if (q.kind === 'AUDIENCE' && q.active && q.awardedParticipantId) {
                        counts.set(q.awardedParticipantId, (counts.get(q.awardedParticipantId) ?? 0) + 1)
                    }
                }
                return [...counts].map(([awardedParticipantId, n]) => ({awardedParticipantId, _count: {_all: n}}))
            }),
        },
        participant: {
            findUnique: vi.fn(async ({where}: {where: {id: string}}) =>
                where.id in balances ? {id: where.id, name: names[where.id] ?? where.id} : null,
            ),
            findMany: vi.fn(async ({where}: {where: {id: {in: string[]}}}) =>
                where.id.in.filter((id) => id in balances).map((id) => ({id, balance: balances[id], name: names[id] ?? id})),
            ),
            update: vi.fn(async ({where, data}: {where: {id: string; balance: {gte: number}}; data: {balance: {increment: number}}}) => {
                if (!(where.id in balances) || balances[where.id] < where.balance.gte) throw notFound()
                balances[where.id] += data.balance.increment
                return {balance: balances[where.id]}
            }),
        },
        transaction: {
            create: vi.fn(async ({data}: {data: Omit<Row, 'id' | 'revertsId'>}) => {
                const row = {id: `t${nextId++}`, revertsId: null, ...data}
                ledger.push(row)
                return row
            }),
            count: vi.fn(async ({where}: {where: {matchId: string}}) => ledger.filter((r) => r.matchId === where.matchId).length),
            findMany: vi.fn(async ({where, take}: {where: {reason: ReasonFilter; participantId?: string}; take?: number}) => {
                const reverted = new Set(ledger.map((r) => r.revertsId))
                const hits = ledger
                    .filter((r) => r.matchId === null && r.revertsId === null && !reverted.has(r.id))
                    .filter((r) => reasonMatches(r.reason, where.reason))
                    .filter((r) => where.participantId === undefined || r.participantId === where.participantId)
                    .reverse()
                return hits.slice(0, take ?? hits.length).map((r) => ({id: r.id}))
            }),
            updateMany: vi.fn(async ({where, data}: {where: {id: {in: string[]}}; data: {matchId: string}}) => {
                for (const r of ledger) if (where.id.in.includes(r.id)) r.matchId = data.matchId
                return {count: where.id.in.length}
            }),
            deleteMany: vi.fn(async ({where}: {where: {matchId: string}}) => {
                const before = ledger.length
                ledger = ledger.filter((r) => r.matchId !== where.matchId)
                return {count: before - ledger.length}
            }),
        },
        $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) =>
            strings.join('?').includes('FROM "Transaction"')
                ? ledger.filter((r) => r.matchId === values[0]).map(({participantId, amount}) => ({participantId, amount}))
                : [],
        ),
    }

    return {
        tx: tx as unknown as Tx,
        mocks: tx,
        balances,
        ledger: () => ledger,
        question: (id: string) => questions.find((q) => q.id === id)!,
        bonusGranted: () => !!meta?.audienceBonusGranted,
        setGroom: (id: string) => { config.groomParticipantId = id },
    }
}

const refusal = (run: Promise<unknown>) => run.then(() => null, (e: unknown) => e)

describe('quiz payouts carry the question id and undo nets them', () => {
    it('nets the payout of the question on undo and keeps no rows', async () => {
        const db = quizDb({balances: {p1: 0}, questions: [{id: 'q3', kind: 'AUDIENCE', number: 3}]})

        await awardAudience('q3', 'p1', db.tx)
        expect(db.ledger()).toEqual([expect.objectContaining({participantId: 'p1', amount: 40, matchId: 'q3'})])

        await expect(undoLastAudience(db.tx)).resolves.toEqual({undoneQuestionNumber: 3, participantId: 'p1'})
        expect(db.balances.p1).toBe(0)
        expect(db.ledger()).toEqual([])
        expect(db.question('q3')).toMatchObject({answeredAt: null, awardedParticipantId: null})
    })

    it('takes a groom payout back from whoever got it, even after the groom changes', async () => {
        const db = quizDb({balances: {g1: 0, g2: 0}, groomId: 'g1', questions: [{id: 'q1', kind: 'GROOM', number: 1}]})

        await markGroom('q1', true, db.tx)
        db.setGroom('g2')
        await undoLastGroom(db.tx)

        expect(db.balances).toEqual({g1: 0, g2: 0})
        expect(db.ledger()).toEqual([])
    })

    it('adopts a payout written before payouts carried the question id, and only the latest one', async () => {
        const reason = 'Pytanie do publiki #3 - poprawna odpowiedź'
        const db = quizDb({
            balances: {p1: 40},
            questions: [{id: 'q3', kind: 'AUDIENCE', number: 3, answeredAt: new Date(0), awardedParticipantId: 'p1'}],
            ledger: [
                {participantId: 'p1', amount: 40, reason},
                {participantId: 'p1', amount: -40, reason: 'COFNIĘCIE - Pytanie do publiki #3'},
                {participantId: 'p1', amount: 40, reason},
            ],
        })

        await undoLastAudience(db.tx)

        expect(db.balances.p1).toBe(0)
        expect(db.ledger().map((r) => r.id)).toEqual(['old0', 'old1'])
    })

    it('refuses an undo that would overdraw, naming the participant', async () => {
        const db = quizDb({balances: {p1: 0}, names: {p1: 'Antoni'}, questions: [{id: 'q3', kind: 'AUDIENCE', number: 3}]})
        await awardAudience('q3', 'p1', db.tx)
        db.balances.p1 = 10

        await expect(undoLastAudience(db.tx)).rejects.toThrow('Nie można cofnąć: saldo spadłoby poniżej zera (Antoni).')
        expect(db.balances.p1).toBe(10)
        expect(db.ledger()).toHaveLength(1)
    })
})

describe('the audience bonus', () => {
    const scored = () => quizDb({
        balances: {p1: 0, p2: 0},
        questions: [{id: 'q1', kind: 'AUDIENCE', number: 1}, {id: 'q2', kind: 'AUDIENCE', number: 2}],
    })

    it('pays the bonus with its own id and undoes the bonus before any question', async () => {
        const db = scored()
        await awardAudience('q1', 'p1', db.tx)
        await awardAudience('q2', 'p1', db.tx)
        await finalizeAudienceBonus(db.tx)
        expect(db.balances.p1).toBe(130)

        await expect(undoLastAudience(db.tx)).resolves.toEqual({undoneBonus: true})
        expect(db.balances.p1).toBe(80)
        expect(db.bonusGranted()).toBe(false)
        expect(db.question('q2').answeredAt).not.toBeNull()

        await expect(undoLastAudience(db.tx)).resolves.toEqual({undoneQuestionNumber: 2, participantId: 'p1'})
        expect(db.balances.p1).toBe(40)
    })

    it('can be granted again after its undo', async () => {
        const db = scored()
        await awardAudience('q1', 'p1', db.tx)
        await awardAudience('q2', 'p2', db.tx)
        await finalizeAudienceBonus(db.tx)
        await undoLastAudience(db.tx)
        await finalizeAudienceBonus(db.tx)

        expect(db.balances).toEqual({p1: 90, p2: 90})
        expect(db.bonusGranted()).toBe(true)
    })

    it('adopts a bonus paid before bonuses carried an id', async () => {
        const db = quizDb({
            balances: {p1: 130},
            bonusGranted: true,
            questions: [{id: 'q1', kind: 'AUDIENCE', number: 1, answeredAt: new Date(0), awardedParticipantId: 'p1'}],
            ledger: [
                {participantId: 'p1', amount: 40, reason: 'Pytanie do publiki #1 - poprawna odpowiedź', matchId: 'q1'},
                {participantId: 'p1', amount: 50, reason: 'Najwięcej poprawnych odpowiedzi w quizie publiki (1) - bonus'},
            ],
        })

        await undoLastAudience(db.tx)

        expect(db.balances.p1).toBe(80)
        expect(db.ledger().map((r) => r.amount)).toEqual([40])
    })
})

describe('scoring the same thing twice at once pays once', () => {
    it('pays a question once when it is marked twice at the same moment', async () => {
        const db = quizDb({balances: {g1: 0}, groomId: 'g1', questions: [{id: 'q1', kind: 'GROOM', number: 1}]})

        const results = await Promise.allSettled([markGroom('q1', true, db.tx), markGroom('q1', true, db.tx)])

        expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
        expect(results.find((r) => r.status === 'rejected')).toMatchObject({reason: {status: 409}})
        expect(db.balances.g1).toBe(20)
    })

    it('pays an audience question once when it is awarded twice at the same moment', async () => {
        const db = quizDb({balances: {p1: 0, p2: 0}, questions: [{id: 'q1', kind: 'AUDIENCE', number: 1}]})

        await Promise.allSettled([awardAudience('q1', 'p1', db.tx), awardAudience('q1', 'p2', db.tx)])

        expect(db.balances.p1 + db.balances.p2).toBe(40)
    })

    it('pays the bonus once when it is granted twice at the same moment', async () => {
        const db = quizDb({balances: {p1: 40}, questions: [{id: 'q1', kind: 'AUDIENCE', number: 1, answeredAt: new Date(0), awardedParticipantId: 'p1'}]})

        await Promise.all([finalizeAudienceBonus(db.tx), finalizeAudienceBonus(db.tx)])

        expect(db.balances.p1).toBe(90)
    })

    it('takes a payout back once when the same undo is pressed twice at the same moment', async () => {
        const db = quizDb({balances: {g1: 0}, groomId: 'g1', questions: [{id: 'q1', kind: 'GROOM', number: 1}, {id: 'q2', kind: 'GROOM', number: 2}]})
        await markGroom('q1', true, db.tx)
        await markGroom('q2', true, db.tx)

        const results = await Promise.allSettled([undoLastGroom(db.tx), undoLastGroom(db.tx)])

        expect(results.find((r) => r.status === 'rejected')).toMatchObject({reason: {status: 409}})
        expect(db.balances.g1).toBe(20)
    })
})

describe('undo with nothing to undo', () => {
    for (const [name, undo] of [['groom', undoLastGroom], ['audience', undoLastAudience]] as const) {
        it(`answers the ${name} undo with a 400 and the reason, writing nothing`, async () => {
            const db = quizDb({balances: {p1: 0}})

            const error = await refusal(undo(db.tx))

            expect(error).toBeInstanceOf(AppError)
            expect(error).toMatchObject({status: 400, message: 'Brak odpowiedzi do cofnięcia'})
            expect(db.mocks.quizQuestion.updateMany).not.toHaveBeenCalled()
            expect(db.mocks.transaction.create).not.toHaveBeenCalled()
            expect(db.mocks.participant.update).not.toHaveBeenCalled()
        })
    }
})

describe('scoring a quiz question that cannot be scored', () => {
    const answered = new Date(0)
    const cases: Array<[string, (tx: Tx) => Promise<unknown>, Parameters<typeof quizDb>[0]['questions'], number, string]> = [
        ['marking a groom question that does not exist', (tx) => markGroom('q1', true, tx), [], 400, 'Nieprawidłowe pytanie'],
        ['marking a groom question twice', (tx) => markGroom('q1', true, tx),
            [{id: 'q1', kind: 'GROOM', number: 1, answeredAt: answered}], 409, 'Pytanie już ocenione'],
        ['awarding a groom question to the audience', (tx) => awardAudience('q1', 'p1', tx),
            [{id: 'q1', kind: 'GROOM', number: 1}], 400, 'Nieprawidłowe pytanie'],
        ['awarding an audience question twice', (tx) => awardAudience('q1', 'p1', tx),
            [{id: 'q1', kind: 'AUDIENCE', number: 1, answeredAt: answered, awardedParticipantId: 'p2'}], 409, 'Pytanie już rozliczone'],
        ['granting the audience bonus before every question is scored', (tx) => finalizeAudienceBonus(tx),
            [{id: 'q1', kind: 'AUDIENCE', number: 1, answeredAt: answered, awardedParticipantId: 'p1'}, {id: 'q2', kind: 'AUDIENCE', number: 2}],
            400, 'Nie wszystkie pytania do publiki zostały jeszcze rozliczone'],
    ]

    for (const [name, run, questions, status, message] of cases) {
        it(`answers ${name} with a ${status} and the reason, paying nothing`, async () => {
            const db = quizDb({balances: {p1: 0, p2: 0}, groomId: 'p1', questions})

            const error = await refusal(run(db.tx))

            expect(error).toBeInstanceOf(AppError)
            expect(error).toMatchObject({status, message})
            expect(db.mocks.transaction.create).not.toHaveBeenCalled()
            expect(db.mocks.participant.update).not.toHaveBeenCalled()
            expect(db.bonusGranted()).toBe(false)
        })
    }
})
