import {isDemoMode} from '@/lib/demo'
import {defineRoute} from '@/server/api/route'
import {prisma} from '@/server/db/prisma'

export const dynamic = 'force-dynamic'

export const GET = defineRoute({
    handler: async () => {
        if (!isDemoMode()) return {demo: false, lastResetAt: null}
        const meta = await prisma.demoMeta.findUnique({where: {id: 'singleton'}})
        return {demo: true, lastResetAt: meta?.lastResetAt.toISOString() ?? null}
    },
})
