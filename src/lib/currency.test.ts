import {describe, expect, it} from 'vitest'
import {tokenWord} from './currency'

describe('tokenWord', () => {
    it('uses the singular for exactly one', () => {
        expect(tokenWord(1)).toBe('żeton')
        expect(tokenWord(-1)).toBe('żeton')
    })

    it('uses the paucal form for 2-4 outside the teens', () => {
        for (const n of [2, 3, 4, 22, 34, 102, 1004]) expect(tokenWord(n)).toBe('żetony')
        expect(tokenWord(-23)).toBe('żetony')
    })

    it('uses the genitive plural everywhere else', () => {
        for (const n of [0, 5, 11, 12, 13, 14, 20, 21, 50, 112, 214, 1000]) expect(tokenWord(n)).toBe('żetonów')
    })
})
