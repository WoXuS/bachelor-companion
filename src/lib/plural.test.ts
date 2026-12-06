import {describe, expect, it} from 'vitest'
import {plural} from './plural'

const option = ['opcja', 'opcje', 'opcji'] as const

describe('plural', () => {
    it('uses the singular for one', () => {
        expect(plural(1, option)).toBe('opcja')
        expect(plural(-1, option)).toBe('opcja')
    })

    it('uses the nominative plural for 2 to 4, except 12 to 14', () => {
        for (const n of [2, 3, 4, 22, 34, 102, 1004]) expect(plural(n, option)).toBe('opcje')
    })

    it('uses the genitive plural everywhere else', () => {
        for (const n of [0, 5, 11, 12, 13, 14, 20, 21, 50, 112, 214]) expect(plural(n, option)).toBe('opcji')
    })
})
