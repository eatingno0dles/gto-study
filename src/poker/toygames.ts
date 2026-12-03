// Small solved games used to teach equilibrium ideas. All EVs are in chips, measured
// from the start of the river: the pot P is up for grabs and both players' EVs sum to P.

// ---------------------------------------------------------------------------
// Clairvoyance game: the bettor holds the nuts a fraction `v` of the time and air
// otherwise; the caller always holds a bluff-catcher. The bettor may bet B or check.
// ---------------------------------------------------------------------------

export interface ClairvoyanceSetup {
  pot: number
  bet: number
  /** Fraction of the bettor's range that is the nuts. */
  valueFraction: number
}

export interface ClairvoyanceStrategy {
  /** How often the bettor bets with air. Value hands always bet. */
  bluffFreq: number
  /** How often the caller calls a bet. */
  callFreq: number
}

export function clairvoyanceEV(g: ClairvoyanceSetup, s: ClairvoyanceStrategy) {
  const { pot: P, bet: B, valueFraction: v } = g
  const { bluffFreq: b, callFreq: c } = s
  const valueEV = P + c * B // per value hand
  const bluffEV = (1 - c) * P - c * B // per air hand that bets
  const bettor = v * valueEV + (1 - v) * b * bluffEV
  return { bettor, caller: P - bettor, valueEV, bluffEV }
}

/** Equilibrium of the clairvoyance game. */
export function clairvoyanceEquilibrium(g: ClairvoyanceSetup): ClairvoyanceStrategy & { bettorEV: number } {
  const { pot: P, bet: B, valueFraction: v } = g
  if (v >= 1) return { bluffFreq: 0, callFreq: 0, bettorEV: P }
  // Bluffs wanted per value hand is B / (P + B). If there is not enough air to reach
  // that, the bettor bets everything and the caller should always fold.
  const wanted = (v * B) / ((P + B) * (1 - v))
  if (wanted >= 1) return { bluffFreq: 1, callFreq: 0, bettorEV: P }
  const callFreq = P / (P + B)
  const bettorEV = clairvoyanceEV(g, { bluffFreq: wanted, callFreq }).bettor
  return { bluffFreq: wanted, callFreq, bettorEV }
}

/** Share of the betting range that is a bluff, given the bettor's bluffing frequency. */
export function bluffFractionOfBets(g: ClairvoyanceSetup, bluffFreq: number): number {
  const bluffs = (1 - g.valueFraction) * bluffFreq
  const total = g.valueFraction + bluffs
  return total > 0 ? bluffs / total : 0
}

/** The caller's most profitable reply to a fixed bluffing frequency: 1 = always call, 0 = always fold. */
export function bestCallResponse(g: ClairvoyanceSetup, bluffFreq: number): { callFreq: number; indifferent: boolean } {
  const need = g.bet / (g.pot + 2 * g.bet)
  const have = bluffFractionOfBets(g, bluffFreq)
  if (Math.abs(have - need) < 1e-9) return { callFreq: g.pot / (g.pot + g.bet), indifferent: true }
  return { callFreq: have > need ? 1 : 0, indifferent: false }
}

/** The bettor's most profitable reply to a fixed calling frequency: 1 = always bluff, 0 = never. */
export function bestBluffResponse(g: ClairvoyanceSetup, callFreq: number): { bluffFreq: number; indifferent: boolean } {
  const ev = (1 - callFreq) * g.pot - callFreq * g.bet
  if (Math.abs(ev) < 1e-9) return { bluffFreq: clairvoyanceEquilibrium(g).bluffFreq, indifferent: true }
  return { bluffFreq: ev > 0 ? 1 : 0, indifferent: false }
}

/**
 * How much each player gives up against a perfect counter-strategy.
 * `bettorLoss`: equilibrium EV minus what the bettor earns once the caller best-responds.
 * `callerLoss`: the same from the caller's side.
 */
export function clairvoyanceExploitability(g: ClairvoyanceSetup, s: ClairvoyanceStrategy) {
  const eq = clairvoyanceEquilibrium(g)
  const callerEq = g.pot - eq.bettorEV
  const vsBestCaller = clairvoyanceEV(g, {
    bluffFreq: s.bluffFreq,
    callFreq: bestCallResponse(g, s.bluffFreq).callFreq,
  }).bettor
  const vsBestBettor = clairvoyanceEV(g, {
    bluffFreq: bestBluffResponse(g, s.callFreq).bluffFreq,
    callFreq: s.callFreq,
  }).caller
  return {
    bettorLoss: Math.max(0, eq.bettorEV - vsBestCaller),
    callerLoss: Math.max(0, callerEq - vsBestBettor),
  }
}

// ---------------------------------------------------------------------------
// AKQ game (half-street): each player is dealt one of A, K, Q with no repeats.
// Player 1 may bet B or check; player 2 may only call or fold. With the dominated
// plays removed, player 1 bets every Ace, checks every King and bluffs Queens with
// frequency `bluffQ`; player 2 calls with every Ace, folds every Queen and calls
// with Kings at frequency `callK`.
// ---------------------------------------------------------------------------

export interface AkqSetup {
  pot: number
  bet: number
}

export interface AkqStrategy {
  bluffQ: number
  callK: number
}

export type AkqCard = 'A' | 'K' | 'Q'
const AKQ: AkqCard[] = ['A', 'K', 'Q']
const beats = (a: AkqCard, b: AkqCard) => AKQ.indexOf(a) < AKQ.indexOf(b)

export interface AkqDeal {
  p1: AkqCard
  p2: AkqCard
  /** Player 1's EV for this deal, in chips. */
  p1EV: number
  line: string
}

export function akqDeals(g: AkqSetup, s: AkqStrategy): AkqDeal[] {
  const { pot: P, bet: B } = g
  const out: AkqDeal[] = []
  for (const p1 of AKQ) {
    for (const p2 of AKQ) {
      if (p1 === p2) continue
      const showdown = beats(p1, p2) ? P : 0
      const betFreq = p1 === 'A' ? 1 : p1 === 'Q' ? s.bluffQ : 0
      const callFreq = p2 === 'A' ? 1 : p2 === 'K' ? s.callK : 0
      const called = beats(p1, p2) ? P + B : -B
      const whenBet = callFreq * called + (1 - callFreq) * P
      const p1EV = betFreq * whenBet + (1 - betFreq) * showdown
      const line =
        betFreq === 0
          ? 'checks, showdown'
          : `${betFreq === 1 ? 'bets' : `bets ${(betFreq * 100).toFixed(0)}%`}, ${
              callFreq === 1 ? 'called' : callFreq === 0 ? 'folds out' : `called ${(callFreq * 100).toFixed(0)}%`
            }`
      out.push({ p1, p2, p1EV, line })
    }
  }
  return out
}

/** Player 1's average EV over the six equally likely deals. */
export function akqEV(g: AkqSetup, s: AkqStrategy): number {
  const deals = akqDeals(g, s)
  return deals.reduce((sum, d) => sum + d.p1EV, 0) / deals.length
}

/**
 * Equilibrium of the AKQ game. For bets up to the pot, Queens bluff so the King is
 * indifferent to calling, and Kings call so the Queen is indifferent to bluffing. The Ace
 * already supplies half of the required calls, which is why callK is (P - B) / (P + B).
 * Above a pot-sized bet the Aces alone call often enough to make every bluff lose, so
 * Queens never bluff and Kings never call.
 */
export function akqEquilibrium(g: AkqSetup): AkqStrategy {
  const { pot: P, bet: B } = g
  if (B > P) return { bluffQ: 0, callK: 0 }
  return { bluffQ: B / (P + B), callK: (P - B) / (P + B) }
}

/** Player 1's EV if player 2 switches to the best reply against `bluffQ`, and vice versa. */
export function akqBestResponses(g: AkqSetup, s: AkqStrategy) {
  const candidates = [0, 1]
  const p2Best = candidates.reduce((best, c) =>
    akqEV(g, { bluffQ: s.bluffQ, callK: c }) < akqEV(g, { bluffQ: s.bluffQ, callK: best }) ? c : best,
  )
  const p1Best = candidates.reduce((best, b) =>
    akqEV(g, { bluffQ: b, callK: s.callK }) > akqEV(g, { bluffQ: best, callK: s.callK }) ? b : best,
  )
  const eq = akqEquilibrium(g)
  const eqEV = akqEV(g, eq)
  return {
    equilibriumEV: eqEV,
    /** What player 1 earns once player 2 counters perfectly. */
    p1VsBestReply: akqEV(g, { bluffQ: s.bluffQ, callK: p2Best }),
    /** What player 1 earns by countering player 2 perfectly. */
    p1BestReply: akqEV(g, { bluffQ: p1Best, callK: s.callK }),
    p2BestCallK: p2Best,
    p1BestBluffQ: p1Best,
  }
}

// ---------------------------------------------------------------------------
// Rock-paper-scissors: the simplest mixed-strategy equilibrium.
// ---------------------------------------------------------------------------

export type Rps = 'rock' | 'paper' | 'scissors'
export const RPS: Rps[] = ['rock', 'paper', 'scissors']
const RPS_BEATS: Record<Rps, Rps> = { rock: 'scissors', paper: 'rock', scissors: 'paper' }

export const rpsResult = (a: Rps, b: Rps): number => (a === b ? 0 : RPS_BEATS[a] === b ? 1 : -1)

/** EV per game of each pure reply against a mixed strategy [rock, paper, scissors]. */
export function rpsReplyEVs(freqs: readonly number[]): Record<Rps, number> {
  const [r, p, s] = freqs
  return { rock: s - p, paper: r - s, scissors: p - r }
}

/** How much a perfect opponent wins per game against these frequencies. Zero only at 1/3 each. */
export function rpsExploitability(freqs: readonly number[]): { ev: number; reply: Rps } {
  const evs = rpsReplyEVs(freqs)
  let reply: Rps = 'rock'
  for (const m of RPS) if (evs[m] > evs[reply]) reply = m
  return { ev: evs[reply], reply }
}
