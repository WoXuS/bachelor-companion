const HOUR_MS = 60 * 60 * 1000
const STALE_AFTER_MS = 2 * HOUR_MS

export function isDemoMode(): boolean {
    return process.env.DEMO_MODE === 'true'
}

export function describeNextReset(lastResetAt: string | null, now: number): string {
    const last = lastResetAt ? Date.parse(lastResetAt) : NaN
    if (Number.isNaN(last) || now - last > STALE_AFTER_MS) return 'Data resets roughly every hour.'

    const currentHourStart = Math.floor(now / HOUR_MS) * HOUR_MS
    if (last < currentHourStart) return 'Next reset any minute now.'

    const minutes = Math.max(1, Math.ceil((currentHourStart + HOUR_MS - now) / 60_000))
    return `Next reset in about ${minutes} min.`
}
