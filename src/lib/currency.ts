export function tokenWord(amount: number) {
    const n = Math.abs(Math.trunc(amount))
    if (n === 1) return 'żeton'
    const lastDigit = n % 10
    const lastTwoDigits = n % 100
    if (lastDigit >= 2 && lastDigit <= 4 && (lastTwoDigits < 12 || lastTwoDigits > 14)) return 'żetony'
    return 'żetonów'
}
