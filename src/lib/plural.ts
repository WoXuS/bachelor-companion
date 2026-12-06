export type PluralForms = readonly [one: string, few: string, many: string]

export function plural(count: number, [one, few, many]: PluralForms) {
    const n = Math.abs(Math.trunc(count))
    if (n === 1) return one
    const lastDigit = n % 10
    const lastTwoDigits = n % 100
    if (lastDigit >= 2 && lastDigit <= 4 && (lastTwoDigits < 12 || lastTwoDigits > 14)) return few
    return many
}
