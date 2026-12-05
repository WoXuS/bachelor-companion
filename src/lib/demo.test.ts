import {describe, expect, it} from 'vitest'
import {describeNextReset} from './demo'

const at = (iso: string) => Date.parse(iso)

describe('describeNextReset', () => {
    it('counts down to the next full hour after a reset in the current hour', () => {
        expect(describeNextReset('2026-12-05T18:12:00Z', at('2026-12-05T18:37:30Z'))).toBe('Next reset in about 23 min.')
    })

    it('never shows less than a minute', () => {
        expect(describeNextReset('2026-12-05T18:12:00Z', at('2026-12-05T18:59:50Z'))).toBe('Next reset in about 1 min.')
    })

    it('admits the scheduled reset is late when this hour has not reset yet', () => {
        expect(describeNextReset('2026-12-05T17:44:00Z', at('2026-12-05T18:20:00Z'))).toBe('Next reset any minute now.')
    })

    it('falls back to a vague note when resets stopped or never happened', () => {
        expect(describeNextReset('2026-12-05T15:00:00Z', at('2026-12-05T18:20:00Z'))).toBe('Data resets roughly every hour.')
        expect(describeNextReset(null, at('2026-12-05T18:20:00Z'))).toBe('Data resets roughly every hour.')
        expect(describeNextReset('garbage', at('2026-12-05T18:20:00Z'))).toBe('Data resets roughly every hour.')
    })
})
