import {plural} from './plural'

export function tokenWord(amount: number) {
    return plural(amount, ['żeton', 'żetony', 'żetonów'])
}
