// Browser smoke test: drives the built site in the installed Google Chrome.
// Usage: npm run build && npm run smoke   (screenshots land in ./smoke-out)
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright-core'

const PORT = Number(process.env.SMOKE_PORT ?? 4173)
const BASE = `http://localhost:${PORT}/`
const OUT = process.env.SMOKE_OUT ?? 'smoke-out'
mkdirSync(OUT, { recursive: true })

const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' })
const stop = () => server.kill()
process.on('exit', stop)

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(BASE)).ok) return
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error('preview server did not start')
}

const problems = []
const note = (ok, msg) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`)
  if (!ok) problems.push(msg)
}

async function answerGate(page, id) {
  await page.getByRole('button', { name: /Start the quiz|Take the quiz again/ }).click()
  for (let q = 0; q < 10; q++) {
    const panel = page.locator('.panel', { hasText: `Question ${q + 1} of 10` })
    await panel.waitFor()
    if (await panel.locator('.q-number input').count()) {
      await panel.locator('.q-number input').fill('1')
      await panel.getByRole('button', { name: 'Check' }).click()
    } else {
      await panel.locator('.q-option').first().click()
    }
    await panel.locator('.q-feedback').waitFor()
    await panel.getByRole('button', { name: /Next question|See result/ }).click()
  }
  const result = page.locator('.panel', { hasText: '/ 10 ·' })
  await result.waitFor()
  note(true, `${id}: gate quiz runs to a result (${(await result.locator('h3').last().innerText()).trim()})`)
}

await waitForServer()
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' })
const page = await ctx.newPage()
// The list of extra solved spots is optional (the site falls back to the main spots without it).
page.on('console', (m) => m.type() === 'error' && !m.location().url.endsWith('/postflop/v1/spots.json') && problems.push(`console error: ${m.text()}`))
page.on('pageerror', (e) => problems.push(`page error: ${e.message}`))

await page.goto(BASE)
await page.getByRole('heading', { level: 1 }).waitFor()
await page.screenshot({ path: `${OUT}/home.png` })
note((await page.locator('.pillar').count()) === 3, 'home shows three pillars')

// Gates: module 1 is locked until module 0 is passed.
await page.goto(`${BASE}#/study/m1`)
note(await page.getByText('This module unlocks when you pass').isVisible(), 'module 1 is locked for a new visitor')

await page.goto(`${BASE}#/settings`)
await page.getByLabel(/Unlock every module/).check()
await page.goto(`${BASE}#/study`)
await page.screenshot({ path: `${OUT}/study.png`, fullPage: true })
note((await page.locator('a.module-row').count()) === 15, 'fifteen modules are open after unlocking')

for (const id of ['m0', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10', 'm11', 'm12', 'm13', 'm14']) {
  await page.goto(`${BASE}#/study/${id}`)
  await page.locator('.lesson').waitFor()
  note((await page.locator('.lesson-section').count()) >= 4, `${id}: lesson sections render`)

  if (id === 'm0') {
    await page.getByRole('button', { name: 'After the flop' }).click()
    await page.locator('.seat', { hasText: 'UTG' }).click()
    note(await page.getByText('UTG · Under the gun.').isVisible(), 'm0: seat description updates')
  }
  if (id === 'm1') {
    const outs = page.locator('.panel', { hasText: 'Count the outs' })
    await outs.getByLabel('Number of outs').fill('15')
    await outs.getByRole('button', { name: 'Check' }).click()
    note(await outs.getByText('Correct · 15 outs').isVisible(), 'm1: outs counter grades 15 outs')
    await page.locator('.panel', { hasText: 'The price of a call' }).locator('input[type=range]').nth(1).fill('100')
    note(await page.locator('.panel', { hasText: 'The price of a call' }).getByText('33.3%').isVisible(), 'm1: pot-sized bet needs 33.3%')
  }
  if (id === 'm2') {
    const painter = page.locator('.panel', { hasText: 'Build a range' })
    await painter.getByLabel('Range notation').fill('AA,KK')
    await painter.getByLabel('Range notation').press('Enter')
    note((await painter.locator('.stat-value').first().innerText()) === '12', 'm2: AA,KK counts 12 combos')
    const cell = painter.locator('.rcell[title="QQ"]')
    await cell.click()
    note((await painter.locator('.stat-value').first().innerText()) === '18', 'm2: painting QQ adds 6 combos')
  }
  if (id === 'm3') {
    const lab = page.locator('.panel', { hasText: 'Rock-paper-scissors lab' })
    for (let i = 0; i < 20; i++) await lab.getByRole('button', { name: 'paper', exact: true }).click()
    await lab.getByRole('button', { name: /Reveal the bot/ }).click()
    note(await lab.getByText('Best reply: always').isVisible(), 'm3: bot leak is revealed after 20 rounds')
  }
  if (id === 'm4') {
    const ex = page.locator('.panel', { hasText: 'Clairvoyance game explorer' })
    await ex.getByRole('button', { name: 'Snap to equilibrium' }).click()
    note(await ex.getByText('The bluffing rate is balanced').isVisible(), 'm4: equilibrium shows a balanced bluffing rate')
    const play = page.locator('.panel', { hasText: 'Play it: you hold the bluff-catcher' })
    for (let i = 0; i < 40; i++) {
      const call = play.getByRole('button', { name: 'Call 100' })
      if (await call.count()) await call.click()
      await play.getByRole('button', { name: 'Next hand' }).click()
    }
    await play.getByRole('button', { name: 'Reveal the bot' }).click()
    note(await play.getByText(/The bot bluffed \d+% of its air hands/).isVisible(), 'm4: caller game reveals the bot')
  }
  if (id === 'm13') {
    const ex = page.locator('.panel', { hasText: 'Best response to the button' })
    await ex.getByRole('button', { name: '½' }).click()
    note((await ex.locator('.col-chart .col').count()) === 8, 'm13: best-response chart shows eight bluff factors')
    note(await page.locator('.panel', { hasText: 'The cost of being wrong' }).getByText('best').first().isVisible(), 'm13: cost table renders')
  }
  if (id === 'm14') {
    const calc = page.locator('.panel', { hasText: 'ICM calculator' })
    await calc.getByLabel('Player A chips').fill('3000')
    note((await calc.locator('tbody tr').count()) === 4, 'm14: ICM calculator lists four players')
    const pf = page.locator('.panel', { hasText: 'Heads-up push/fold' })
    note(await pf.getByText(/the small blind shoves \d+% of hands/).isVisible(), 'm14: push/fold chart renders')
  }
  if (id === 'm12') {
    const t = page.locator('.panel', { hasText: 'Realization by hand on the turn' })
    note((await t.locator('tbody tr').count()) === 5, 'm12: realization table lists five hand types')
    await t.getByRole('button', { name: 'By equity' }).click()
    note((await t.locator('tbody tr').count()) === 10, 'm12: realization table switches to equity buckets')
  }
  if (id === 'm11') {
    const ex = page.locator('.panel', { hasText: 'River explorer' })
    note((await ex.locator('.bucket-chart tbody tr').count()) === 10, 'm11: river explorer shows ten equity buckets')
    await ex.getByRole('button', { name: 'BB facing the bet' }).click()
    note(await ex.getByText('Calls or raises').isVisible(), 'm11: river explorer switches to the caller')
  }
  if (id === 'm10') {
    const ex = page.locator('.panel', { hasText: 'Turn explorer' })
    note((await ex.locator('tbody tr').count()) >= 3, 'm10: turn explorer lists turn-card classes')
    await ex.getByRole('button', { name: 'Flop checked through' }).click()
    note(await ex.getByRole('link', { name: 'Open this line in the solver' }).isVisible(), 'm10: turn explorer switches lines')
  }
  if (id === 'm9') {
    const menus = page.locator('.panel', { hasText: 'One river, four size menus' })
    note((await menus.locator('tbody tr').count()) >= 4, 'm9: river size-menu table renders')
    const geo = page.locator('.panel', { hasText: 'Geometric bet size' })
    await geo.getByRole('button', { name: '3-bet pot, flop' }).click()
    note(await geo.getByText('57%').isVisible(), 'm9: geometric calculator gives 57% for a 3-bet pot')
  }
  if (id === 'm8') {
    const ex = page.locator('.panel', { hasText: 'Flop explorer' })
    note((await ex.locator('.pf-bar').count()) >= 2, 'm8: flop explorer shows strategy bars')
    const drill = page.locator('.panel', { hasText: 'Drill: how often does the raiser bet?' })
    await drill.locator('.btn-row button').first().click()
    note(await drill.getByRole('button', { name: 'Next flop' }).isVisible(), 'm8: c-bet drill reveals the answer')
  }
  if (id === 'm7') {
    const ex = page.locator('.panel', { hasText: 'Opening ranges by seat' })
    note((await ex.locator('.scell').count()) === 169, 'm7: opening-range grid has 169 hands')
    await ex.getByRole('button', { name: 'BTN', exact: true }).click()
    note(await ex.getByText(/^40\.9%$/).isVisible(), 'm7: button opens 40.9%')
    const drill = page.locator('.panel', { hasText: 'Open or fold?' })
    await drill.getByRole('button', { name: 'Fold', exact: true }).click()
    note(await drill.getByText(/of the time\./).first().isVisible(), 'm7: open-or-fold drill reveals the answer')
  }
  if (id === 'm6') {
    const w = page.locator('.panel', { hasText: 'Call or fold from the big blind' }).first()
    note((await w.count()) === 1, 'm6: big-blind widget is present')
  }

  await answerGate(page, id)
  await page.screenshot({ path: `${OUT}/${id}.png`, fullPage: true })
}

// Review: with modules passed three days ago, a full mixed session runs to a summary.
{
  const at = Date.now() - 3 * 86400000
  await page.evaluate((at) => {
    const modules = Object.fromEntries(['m0', 'm1', 'm4', 'm8'].map((m) => [m, { attempts: [{ at, score: 9, total: 10, passed: true }] }]))
    localStorage.setItem('gto-study/progress/v1', JSON.stringify({ version: 1, modules, settings: { theme: 'system', fourColour: true, unlockAll: true } }))
    localStorage.removeItem('gto-study/review/v1')
  }, at)
  await page.goto(`${BASE}#/study`)
  await page.reload()
  note(await page.locator('.review-banner').getByText(/\d+ skills due for review/).isVisible(), 'review: the study index shows what is due')
  await page.locator('.review-banner').getByRole('link', { name: 'Review now' }).click()
  await page.getByRole('button', { name: /Start a review/ }).click()
  for (let q = 0; q < 10; q++) {
    const panel = page.locator('.panel', { hasText: `Question ${q + 1} of 10` })
    await panel.waitFor()
    if (await panel.locator('.q-number input').count()) {
      await panel.locator('.q-number input').fill('1')
      await panel.getByRole('button', { name: 'Check' }).click()
    } else await panel.locator('.q-option').first().click()
    await panel.locator('.q-feedback').waitFor()
    await panel.getByRole('button', { name: /Next question|See the summary/ }).click()
  }
  const done = page.locator('.panel', { hasText: 'Session done' })
  await done.waitFor()
  note(await done.getByText(/\d+ \/ 10 right/).isVisible(), `review: a session runs to a summary (${await done.locator('h3').last().innerText()})`)
  const stored = await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('gto-study/review/v1') ?? '{}').topics ?? {}).length)
  note(stored >= 9, `review: the session is scheduled (${stored} skills stored)`)
  await page.screenshot({ path: `${OUT}/review.png`, fullPage: true })
}

// Weak spots before any postflop drill: the empty state.
await page.goto(`${BASE}#/practice/weak-spots`)
note(await page.getByText(/Nothing here yet/).isVisible(), 'weak spots: empty state before any postflop decision')

// Solver and trainer: either the solved ranges load, or the page says they are not generated yet.
for (const [route, ready] of [['#/solver', '.sgrid'], ['#/practice', 'button:has-text("Start ·")']]) {
  await page.goto(`${BASE}${route}`)
  const state = await Promise.race([
    page.locator(ready).first().waitFor().then(() => 'data'),
    page.getByText(/Not generated yet|Waiting for solved ranges/).waitFor().then(() => 'pending'),
  ])
  note(true, `${route}: renders (${state === 'data' ? 'solved ranges loaded' : 'ranges not published yet'})`)
}

/** The primary button (Next hand, Continue) sits directly under the table and above the feedback. */
async function barUnderTable(pg, tag) {
  const g = await pg.evaluate(() => {
    const t = [...document.querySelectorAll('.ftable')].pop()?.getBoundingClientRect()
    const story = [...document.querySelectorAll('.trainer-story')].pop()?.getBoundingClientRect()
    const bar = document.querySelector('[data-testid=next-bar]')?.getBoundingClientRect()
    const fb = document.querySelector('.q-feedback')?.getBoundingClientRect()
    return t && bar ? { gap: bar.top - t.bottom, afterStory: !story || bar.top >= story.bottom - 1, aboveFeedback: !fb || bar.bottom <= fb.top + 1 } : null
  })
  note(!!g && g.gap >= 0 && g.gap < 160 && g.afterStory && g.aboveFeedback, `${tag}: the primary button sits directly under the table, above the feedback (${JSON.stringify(g)})`)
}

/** Back to the hub's menu (leaving and coming back resets a running drill). */
async function toHub(pg) {
  await pg.goto(`${BASE}#/`)
  await pg.locator('.hero').waitFor()
  await pg.goto(`${BASE}#/practice`)
  await pg.getByRole('radiogroup', { name: 'Drill' }).waitFor()
}

// Practice hub: one menu with four drills; the preflop drill runs on its own, and the old
// "weakest first" table is gone.
{
  await toHub(page)
  note((await page.locator('.drill-card').count()) === 4, 'practice hub: four drill cards')
  note((await page.getByText(/weakest first/i).count()) === 0, 'practice hub: no "weakest first" table')
  await page.getByRole('radio', { name: /Preflop ranges/ }).click()
  const start = page.getByRole('button', { name: /^Start · \d+ spots?$/ })
  if (await start.isVisible().catch(() => false)) {
    await start.click()
    await page.locator('.act-bar .act-btn').first().waitFor()
    note((await page.locator('.drill-cards').count()) === 0, 'preflop drill: the menu is not on the page while it runs')
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('1')
      await page.locator('.q-verdict').waitFor()
      if (i === 0) await barUnderTable(page, 'preflop drill')
      await page.keyboard.press('Space')
      await page.locator('.act-bar .act-btn').first().waitFor()
    }
    note(true, 'preflop drill: three hands answered with the keyboard')
    await page.getByRole('button', { name: '← Change drill' }).click()
    await page.getByRole('radiogroup', { name: 'Drill' }).waitFor()
    note((await page.getByText(/weakest first/i).count()) === 0 && (await page.getByText(/Your spots/).count()) === 0, 'preflop drill: no "weakest first" table after answering')
    note(/spots? practised/.test(await page.locator('.drill-card', { hasText: 'Preflop ranges' }).innerText()), 'practice hub: the preflop card shows saved progress')
  } else note(true, 'preflop drill: solved ranges not published, skipped')
}

// Postflop browser: load a flop from the R2 library, take one action and deal a turn card.
// Skipped (not failed) when the library cannot be reached from this machine.
{
  await page.goto(`${BASE}#/solver`)
  const sel = page.getByLabel('Solved flop')
  const state = await Promise.race([
    sel.waitFor({ timeout: 20000 }).then(() => 'index'),
    page.getByText('Flop library unavailable').waitFor({ timeout: 20000 }).then(() => 'offline'),
  ]).catch(() => 'offline')
  if (state === 'offline') note(true, 'postflop: library unreachable from here, skipped')
  else {
    await sel.selectOption({ index: 1 })
    const view = page.getByTestId('pf-view')
    await view.locator('.sgrid').waitFor({ timeout: 45000 })
    note((await view.locator('.scell').count()) === 169, 'postflop: flop loads into a 169-hand grid')
    await view.locator('.act-row').first().getByRole('button', { name: 'Play →' }).click()
    await view.locator('.line-step').nth(1).waitFor()
    // Play until a turn deal appears (check-check or bet-call), then deal a turn card.
    for (let i = 0; i < 3 && !(await view.locator('.turn-picker').count()); i++) {
      const row = view.locator('.act-row').filter({ hasText: /^(Check|Call)/ }).first()
      await row.getByRole('button', { name: 'Play →' }).click()
    }
    await view.locator('.turn-picker').waitFor()
    await view.locator('.turn-card:not([disabled])').first().click()
    await view.locator('.sgrid').waitFor()
    note(await view.getByText('to act on the turn').isVisible(), 'postflop: a turn card leads to a turn decision')
    note(page.url().includes('pl='), 'postflop: the line is kept in the URL')
    // Check or call through the turn to the river deal, then solve a river in the browser.
    for (let i = 0; i < 3 && !(await view.getByRole('group', { name: 'River card' }).count()); i++) {
      const row = view.locator('.act-row').filter({ hasText: /^(Check|Call)/ }).first()
      await row.getByRole('button', { name: 'Play →' }).click()
    }
    const rivers = view.getByRole('group', { name: 'River card' })
    await rivers.waitFor()
    const t0 = Date.now()
    await rivers.locator('.turn-card:not([disabled])').first().click()
    const solved = await Promise.race([
      view.getByText(/River solved in your browser/).waitFor({ timeout: 30000 }).then(() => true),
      view.getByText(/river solver is not available|could not be solved/).waitFor({ timeout: 30000 }).then(() => false),
    ]).catch(() => false)
    note(solved && (await view.getByText('to act on the river').isVisible()), `postflop: a river is solved in the browser (${Date.now() - t0} ms)`)
    await page.screenshot({ path: `${OUT}/postflop.png`, fullPage: true })
  }
}

// Postflop browser: guess first, and per-hand EVs on a flop that has them (AsKh7d) and one that does not.
{
  await page.goto(`${BASE}#/solver?pf=srp-btn-bb&f=AsKh7d&pl=x`)
  await page.reload()
  const view = page.getByTestId('pf-view')
  const loaded = await view.locator('.sgrid').waitFor({ timeout: 45000 }).then(() => true, () => false)
  if (!loaded) note(true, 'guess first / EV: library unreachable from here, skipped')
  else {
    await view.getByLabel(/Guess first/).check()
    const guess = view.locator('.panel', { hasText: 'Strategy hidden' })
    await guess.waitFor()
    note(!/· \d+%/.test(await view.locator('.table-actions').innerText()), 'guess first: frequencies are hidden until the guess')
    await guess.locator('input[type=range]').fill('60')
    await guess.getByRole('button', { name: 'Reveal' }).click()
    note(await view.locator('.q-feedback').getByText(/You said 60%, the range (bets|raises|calls|checks|goes all-in) \d+%/).isVisible(), 'guess first: the reveal gives the signed error')
    await view.getByLabel(/Guess first/).uncheck()
    note(/· \d+%/.test(await view.locator('.table-actions').innerText()), 'guess first: off shows the frequencies again')
    const hasEv = /EV/.test(await page.getByLabel('Solved flop').locator('option:checked').innerText())
    if (!hasEv) note(true, 'EV: AsKh7d has no EVs in the library yet, skipped')
    else {
      await view.getByRole('button', { name: 'EV', exact: true }).click({ timeout: 30000 })
      await view.locator('.scell[aria-label="AKo"]').hover()
      note(await view.getByText(/AKo: [+−][\d.]+bb on average/).isVisible(), 'EV: the grid colours by EV on the flop')
      note(/EV check [+−][\d.]+bb/.test(await view.locator('.combo-ev').first().innerText()), 'EV: hand detail shows each action’s EV on the flop')
      await view.getByRole('button', { name: 'Strategy', exact: true }).click()
    }
  }
}

// Postflop trainer: deal two hands, answer each, and check that a new hand is dealt.
{
  await toHub(page)
  await page.getByRole('radio', { name: /Single decisions/ }).click()
  await page.getByRole('button', { name: 'Turn', exact: true }).click()
  await page.getByRole('button', { name: 'Start', exact: true }).click()
  const dealt = await Promise.race([
    page.locator('.pf-table .fseat.hero').waitFor({ timeout: 45000 }).then(() => true),
    page.getByText('Could not deal a hand').waitFor({ timeout: 45000 }).then(() => false),
  ]).catch(() => false)
  if (!dealt) note(true, 'postflop trainer: library unreachable from here, skipped')
  else {
    const first = await page.locator('.trainer-story').last().textContent()
    await page.keyboard.press('1')
    await page.locator('.q-verdict').waitFor()
    note((await page.locator('.why li').count()) >= 4, 'postflop trainer: an answer is graded with reasons')
    await barUnderTable(page, 'postflop single decision')
    await page.keyboard.press('Space')
    await page.waitForFunction((prev) => !document.querySelector('.q-verdict') && [...document.querySelectorAll('.trainer-story')].pop()?.textContent !== prev, first, { timeout: 45000 })
    note(true, 'postflop trainer: the next hand is dealt')
  }
}

// Postflop trainer, full hands: play one hand to the end, taking non-fold actions; with feedback
// after each decision, then at the end of the hand (nothing shown while it is played).
async function fullHand(pg, feedback) {
  const tag = `postflop full hand (feedback ${feedback})`
  const end = feedback === 'end'
  await toHub(pg)
  await pg.getByRole('radio', { name: /Play full hands/ }).click()
  await pg.getByRole('button', { name: end ? 'At the end of the hand' : 'After each decision' }).click()
  await pg.getByRole('button', { name: 'Start', exact: true }).click()
  if (!end) {
    // The preflop action plays out first: seats act one at a time, then the flop takes its place.
    const skip = pg.getByRole('button', { name: 'Skip to the flop' })
    const seen = await skip.waitFor({ timeout: 45000 }).then(() => true).catch(() => false)
    const early = seen ? await pg.locator('.replay-story').innerText().catch(() => '') : ''
    const flopHidden = seen && (await pg.locator('.pf-table').count()) === 0
    await pg.locator('.pf-table').waitFor({ timeout: 60000 }).catch(() => {})
    note(seen && flopHidden && /Preflop:/.test(early) && (await skip.count()) === 0, `${tag}: the preflop action is replayed before the flop ("${early.replace(/\s+/g, ' ').slice(0, 70)}")`)
  }
  let finished = false
  let decisions = 0
  let leaked = false
  let tilesMoved = false
  let barChecked = false
  for (let hand = 0; hand < 4 && !finished; hand++) {
    if (hand > 0) await pg.getByRole('button', { name: 'Next hand' }).click()
    decisions = 0
    for (let guard = 0; guard < 30; guard++) {
      const state = await Promise.race([
        pg.locator('.act-bar .act-btn:not([disabled])').first().waitFor({ timeout: 60000 }).then(() => 'decide'),
        pg.getByRole('button', { name: 'Continue the hand' }).waitFor({ timeout: 60000 }).then(() => 'feedback'),
        pg.getByRole('button', { name: 'Next hand' }).waitFor({ timeout: 60000 }).then(() => 'over'),
        pg.getByText('Something went wrong').waitFor({ timeout: 60000 }).then(() => 'error'),
      ]).catch(() => 'timeout')
      if (state === 'decide') {
        const tiles = await pg.locator('.stats').innerText()
        const btns = pg.locator('.act-bar .act-btn:not([disabled])')
        const texts = await btns.allTextContents()
        await btns.nth(Math.max(0, texts.findIndex((t) => !/Fold/.test(t)))).click()
        decisions++
        if (end) {
          await pg.waitForTimeout(150)
          // Until the hand is over (its summary has a verdict of its own), nothing grades the decision.
          const seen = (await pg.locator('.q-verdict, .q-feedback').count()) > 0 || (await pg.getByRole('button', { name: 'Continue the hand' }).count()) > 0
          const moved = (await pg.locator('.stats').innerText()) !== tiles
          if (!(await pg.getByRole('button', { name: 'Next hand' }).count())) {
            leaked ||= seen
            // The tiles only move when the hand is over.
            tilesMoved ||= moved
          }
        }
      } else if (state === 'feedback') {
        if (!barChecked) {
          await barUnderTable(pg, `${tag}, Continue the hand`)
          barChecked = true
        }
        await pg.getByRole('button', { name: 'Continue the hand' }).click()
        await pg.waitForTimeout(300)
      } else {
        if (state !== 'over') note(false, `${tag}: ${state}`)
        break
      }
    }
    // End-of-hand mode needs a hand with a decision to open; a hand can end before you act.
    finished = !end || decisions > 0
  }
  note(finished && (await pg.getByText(/Showdown|folds/).first().isVisible()), `${tag}: played to the end (${decisions} decisions)`)
  await barUnderTable(pg, `${tag}, Next hand`)
  const off = pg.locator('.stat', { hasText: 'Off the best possible EV' })
  note((await off.isVisible()) && /[\d.]+%|–/.test(await off.innerText()), `${tag}: the share of the best possible EV given up is shown after the hand (${(await off.locator('.stat-value').innerText()).trim()})`)
  note(await pg.locator('.hand-result').getByText(/Off the best possible EV/).isVisible(), `${tag}: the hand summary shows it too`)
  note(/Preflop: .*(open|3-bet|4-bet)/.test(await pg.locator('.trainer-story').last().innerText()), `${tag}: the story tells the preflop action`)
  if (end) {
    note(!leaked, `${tag}: no grade or feedback while the hand is played`)
    note(!tilesMoved, `${tag}: session tiles do not move mid-hand`)
    const rows = pg.locator('table.hand-log tbody tr')
    note((await rows.count()) === decisions, `${tag}: the summary lists every decision (${await rows.count()})`)
    await rows.first().click()
    note(await pg.locator('.q-verdict').isVisible() && (await pg.locator('.why li').count()) >= 4, `${tag}: a summary row opens the full feedback`)
    await pg.getByRole('button', { name: /Back to the hand summary/ }).click()
    note(await pg.locator('table.hand-log').isVisible(), `${tag}: back to the summary`)
  }
  await pg.screenshot({ path: `${OUT}/full-hand-${feedback}.png`, fullPage: true })
}
await fullHand(page, 'step')
await fullHand(page, 'end')

// Postflop trainer, Work it out: one whole hand from preflop on one screen, estimating or painting
// each number, deciding, and continuing to the end; with feedback after each step, or at the end
// (then the debrief); then the phone width, with no sideways scrolling and a page that does not grow.
async function workItOut(pg, label, { detail, input, feedback }) {
  const tag = `work it out (${label}, ${input}, feedback ${feedback})`
  await toHub(pg)
  await pg.getByRole('radio', { name: /Work it out/ }).click()
  const setup = pg.locator('.drill-options')
  await setup.getByRole('button', { name: detail }).click()
  await setup.getByRole('button', { name: input === 'paint' ? 'Paint the range' : 'Type a percentage' }).click()
  await setup.getByRole('button', { name: feedback === 'step' ? 'After each step' : 'At the end of the hand' }).click()
  await setup.getByRole('button', { name: 'Start', exact: true }).click()
  const end = feedback === 'end'
  let estimates = 0
  let paints = 0
  let compared = false
  let locked = false
  let decisions = 0
  let evTable = false
  let breakdown = false
  const heights = []
  let state = ''
  for (let guard = 0; guard < 90; guard++) {
    state = await Promise.race([
      pg.locator('.walk .pgrid:not(.compare)').first().waitFor({ timeout: 90000 }).then(() => 'paint'),
      pg.locator('.walk .ws-step input.field').first().waitFor({ timeout: 90000 }).then(() => 'input'),
      pg.locator('.walk .ws-card.current .btn-row .btn-sm:not(.btn-primary)').first().waitFor({ timeout: 90000 }).then(() => 'choice'),
      pg.getByRole('button', { name: 'Next →' }).waitFor({ timeout: 90000 }).then(() => 'next'),
      pg.locator('.walk .ws-step .act-btn:not([disabled])').first().waitFor({ timeout: 90000 }).then(() => 'decide'),
      pg.getByRole('button', { name: /Continue the hand|Finish the hand/ }).waitFor({ timeout: 90000 }).then(() => 'carry'),
      pg.getByRole('button', { name: 'Next hand' }).waitFor({ timeout: 90000 }).then(() => 'over'),
      pg.getByText('Something went wrong').waitFor({ timeout: 90000 }).then(() => 'error'),
    ]).catch(() => 'timeout')
    if (state === 'paint') {
      const cells = pg.locator('.walk .pgrid:not(.compare) .pcell:not(.out)')
      await cells.first().click()
      if ((await cells.count()) > 2) await cells.nth(2).click()
      await pg.locator('.walk .painter').getByRole('button', { name: /^(Check|Lock it in)$/ }).click()
      await pg.waitForTimeout(150)
      paints++
      estimates++
      compared ||= (await pg.locator('.walk .pgrid.compare').count()) > 0
      locked ||= (await pg.locator('.walk .locked').count()) > 0
    } else if (state === 'input') {
      await pg.locator('.walk .ws-step input.field').first().fill('30')
      await pg.keyboard.press('Enter')
      await pg.waitForTimeout(100)
      estimates++
    } else if (state === 'choice') {
      await pg.locator('.walk .ws-card.current .btn-row .btn-sm:not(.btn-primary)').first().click()
      estimates++
    } else if (state === 'next') {
      locked ||= (await pg.locator('.walk .locked').count()) > 0
      await pg.getByRole('button', { name: 'Next →' }).click()
    } else if (state === 'decide') {
      heights.push(await pg.evaluate(() => document.documentElement.scrollHeight))
      const btns = pg.locator('.walk .ws-step .act-btn:not([disabled])')
      const texts = await btns.allTextContents()
      await btns.nth(Math.max(0, texts.findIndex((t) => !/Fold/.test(t)))).click()
      decisions++
      await pg.waitForTimeout(150)
      if (end) evTable ||= await pg.getByRole('columnheader', { name: 'Solver’s EV' }).first().isVisible().catch(() => false)
    } else if (state === 'carry') {
      evTable ||= await pg.getByRole('columnheader', { name: 'Solver’s EV' }).last().isVisible()
      breakdown ||= (await pg.locator('.walk .wf-total').count()) > 0
      await pg.getByRole('button', { name: /Continue the hand|Finish the hand/ }).click()
    } else break
  }
  if (state !== 'over') {
    await pg.screenshot({ path: `${OUT}/work-it-out-${label}-${input}-${feedback}-stuck.png`, fullPage: true })
    const step = await pg.locator('.walk .ws-step').innerText().catch(() => '(no step)')
    return note(false, `${tag}: ${state} after ${decisions} decisions; the step shows: ${step.slice(0, 200).replace(/\s+/g, ' ')}`)
  }
  note(estimates >= 3 && decisions >= 1, `${tag}: a whole hand played, ${estimates} estimates (${paints} painted) and ${decisions} decisions`)
  if (input === 'paint') note(paints >= 1, `${tag}: range questions are painted on the grid`)
  if (end) {
    note(!evTable && locked, `${tag}: no EVs or true values during the hand, answers are locked in`)
    note(await pg.locator('.walk .debrief').getByText('Where it went').isVisible(), `${tag}: the debrief shows where it went`)
    note((await pg.locator('.walk .lg-true', { hasText: 'locked' }).count()) === 0, `${tag}: the ledger shows the true values at the end`)
    const d = pg.locator('.walk .lg-line.decision').first()
    if (await d.count()) {
      if (!(await d.isVisible())) await pg.locator('.walk .ws-sec-head', { hasText: 'Your numbers' }).click()
      await d.click()
      note(await pg.getByRole('columnheader', { name: 'Solver’s EV' }).first().isVisible(), `${tag}: a decision opened from the ledger shows every action’s EV`)
      await pg.getByRole('button', { name: /Back to the hand/ }).click()
    }
  } else {
    note(evTable && breakdown, `${tag}: decisions show every action’s EV and an EV breakdown`)
    if (input === 'paint') note(compared, `${tag}: a painting is compared with the solver on the grid`)
    const line = pg.locator('.walk .lg-line:not(.note)').first()
    if (!(await line.isVisible())) await pg.locator('.walk .ws-sec-head', { hasText: 'Your numbers' }).click()
    await line.click()
    note(await pg.getByRole('button', { name: /Back to the hand/ }).isVisible(), `${tag}: a past step opens from the ledger`)
    await pg.getByRole('button', { name: /Back to the hand/ }).click()
  }
  note(await pg.getByText('Your calibration').isVisible(), `${tag}: the summary shows your calibration`)
  if (heights.length >= 2) {
    const grow = heights[heights.length - 1] - heights[0]
    note(grow <= 200, `${tag}: the page does not grow from decision to decision (${heights[0]} → ${heights[heights.length - 1]}px)`)
  }
  const overflow = await pg.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  note(overflow <= 1, `${tag}: no sideways scroll (overflow ${overflow}px)`)
  await pg.screenshot({ path: `${OUT}/work-it-out-${label}-${input}-${feedback}.png`, fullPage: true })
}
await workItOut(page, 'desktop', { detail: 'Every step', input: 'paint', feedback: 'step' })
await workItOut(page, 'desktop', { detail: 'Every step', input: 'type', feedback: 'step' })

// Weak spots, with the decisions logged by the drills above: rows appear, and Drill preselects the hub.
{
  const logged = await page.evaluate(() => JSON.parse(localStorage.getItem('gto-study/postflop/decisions/v1') ?? '{"recs":[]}').recs.length)
  await page.goto(`${BASE}#/practice/weak-spots`)
  if (!logged) note(true, 'weak spots: no postflop decisions were logged (library unreachable), skipped')
  else {
    await page.locator('[data-testid=weak-row]').first().waitFor()
    const rows = await page.locator('[data-testid=weak-row]').count()
    note(rows >= 3, `weak spots: ${logged} logged decisions give ${rows} rows`)
    note(await page.getByRole('heading', { name: 'Situations' }).isVisible(), 'weak spots: situations are listed')
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    note(overflow <= 1, `weak spots: no sideways scroll (overflow ${overflow}px)`)
    await page.screenshot({ path: `${OUT}/weak-spots.png`, fullPage: true })
    await page.getByRole('link', { name: 'Drill' }).first().click()
    const picked = page.getByRole('radio', { name: /Single decisions|Play full hands/, checked: true })
    await picked.waitFor()
    note(await page.getByText('From weak spots').isVisible(), `weak spots: Drill opens the hub with ${(await picked.locator('.drill-name').innerText()).trim()} preselected`)
    note((await page.locator('.drill-options .spot-group .chip.on').count()) >= 1, 'weak spots: the drill’s spots are preselected')
  }
}

// Spot builder: a narrow BTN range on a turn, solved in the browser, then a river.
{
  await page.goto(`${BASE}#/`)
  await page.locator('.hero').waitFor()
  await page.goto(`${BASE}#/solver/build`)
  const solveBtn = page.getByRole('button', { name: /Solve the turn/ })
  const ready = await solveBtn.waitFor({ timeout: 20000 }).then(() => true, () => false)
  if (!ready) note(false, 'spot builder: the starting ranges did not load')
  else {
    await page.getByRole('button', { name: 'BTN', exact: true }).click()
    await page.getByLabel('BTN range as text').fill('88+, ATs+, KQs, AJo+')
    await page.getByRole('button', { name: 'Apply text' }).click()
    const t0 = Date.now()
    await solveBtn.click()
    const view = page.getByTestId('built-view')
    const solved = await view.waitFor({ timeout: 120000 }).then(() => true, (e) => (note(false, `spot builder: ${e.message}`), false))
    if (solved) {
      note((await view.locator('.scell').count()) === 169, `spot builder: a turn is solved in the browser (${Date.now() - t0} ms)`)
      for (let i = 0; i < 2; i++) await page.locator('.table-actions button', { hasText: /check/i }).first().click()
      await page.getByRole('button', { name: '3c', exact: true }).click()
      const river = await view.getByText('to act on the river').waitFor({ timeout: 30000 }).then(() => true, () => false)
      note(river, 'spot builder: a river after the built turn is solved')
      note(page.url().includes('#/solver/build?') && page.url().includes('r1='), 'spot builder: the spot is kept in the URL')
    }
  }
}

// Phone width: nothing should force sideways scrolling.
const phone = await browser.newContext({ viewport: { width: 390, height: 800 }, colorScheme: 'light' })
const p2 = await phone.newPage()
await p2.goto(BASE)
await p2.evaluate(() =>
  localStorage.setItem(
    'gto-study/progress/v1',
    JSON.stringify({ version: 1, modules: {}, settings: { theme: 'system', fourColour: true, unlockAll: true } }),
  ),
)
await p2.evaluate(() =>
  localStorage.setItem(
    'gto-study/progress/v1',
    JSON.stringify({ version: 1, modules: { m8: { attempts: [{ at: Date.now() - 2 * 86400000, score: 9, total: 10, passed: true }] } }, settings: { theme: 'system', fourColour: true, unlockAll: true } }),
  ),
)
for (const id of ['m0', 'm2', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10', 'm11', 'm12', 'm13', 'm14', 'review']) {
  await p2.goto(`${BASE}#/study/${id}`)
  await p2.reload()
  await p2.locator(id === 'review' ? 'h1' : '.lesson').waitFor()
  if (id === 'review') {
    await p2.getByRole('button', { name: /Start a review/ }).click()
    await p2.locator('.q-prompt').waitFor()
  }
  const overflow = await p2.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  note(overflow <= 1, `${id}: no sideways scroll at 390px (overflow ${overflow}px)`)
  await p2.screenshot({ path: `${OUT}/${id}-phone.png`, fullPage: true })
}

await workItOut(p2, 'phone', { detail: 'Key steps', input: 'paint', feedback: 'end' })

await browser.close()
stop()
if (problems.length) {
  console.log(`\n${problems.length} problem(s):\n- ${problems.join('\n- ')}`)
  process.exit(1)
}
console.log('\nAll smoke checks passed.')
