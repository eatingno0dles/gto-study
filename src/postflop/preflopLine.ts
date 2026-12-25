import { stepsOf, type PreflopSolution } from '../preflop/data'

// A spot's preflop line in short words, shared by the drills' story, the preflop replay and Work it out.

export const RAISE_NAMES = ['raise', '3-bet', '4-bet', '5-bet', '6-bet']

const listText = (items: string[]) => (items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`)

/**
 * Preflop actions up to step `upto` of the line (all of it by default), short: "UTG, HJ and CO fold",
 * "BTN opens 2.5bb", "you call". Consecutive folds by other seats share one entry.
 */
export function preflopLineActs(sol: PreflopSolution, line: string, heroName: string, upto = Infinity): string[] {
  const out: string[] = []
  let folds: string[] = []
  let raises = 0
  const flush = () => {
    if (folds.length) out.push(`${listText(folds)} fold${folds.length === 1 ? 's' : ''}`)
    folds = []
  }
  stepsOf(sol, line).forEach((s, i) => {
    if (i > upto) return
    const { node, action: a } = s
    const you = node.actor === heroName
    if (a.kind === 'fold' && !you) {
      folds.push(node.actor)
      return
    }
    flush()
    const to = a.toBb !== undefined ? `${Number(a.toBb.toFixed(2))}bb` : ''
    const nm = RAISE_NAMES[Math.min(raises, RAISE_NAMES.length - 1)]
    const [base, third3] =
      a.kind === 'raise'
        ? raises === 0
          ? [`open ${to}`, `opens ${to}`]
          : [`${nm} to ${to}`, `${nm}s to ${to}`]
        : a.kind === 'allin'
          ? ['go all-in', 'goes all-in']
          : a.kind === 'call'
            ? node.toCallBb > 0
              ? ['call', 'calls']
              : ['check', 'checks']
            : ['fold', 'folds']
    out.push(you ? `you ${base}` : `${node.actor} ${third3}`)
    if (a.kind === 'raise' || a.kind === 'allin') raises++
  })
  flush()
  return out
}
