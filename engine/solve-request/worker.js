// Cloudflare Worker: takes a flop-solve request from the site and starts the "Custom flop solve"
// GitHub workflow. A request names a library spot (its preflop ranges) or "custom" with its own
// ranges, pot and stack, which are stored next to the result as request.json for the workflow. Requests need the shared passcode. The same request (spot, flop, sizes) always
// gets the same id, so asking twice reuses the first solve.
//
// Bindings (wrangler.toml): BUCKET (the R2 bucket). Secrets: GH_TOKEN (fine-grained token with
// Actions read and write on the repository), PASSCODE. Vars: REPO, WORKFLOW, ALLOWED_ORIGINS, DAILY_LIMIT.

const SIZE_LIST = /^\s*(\d+(\.\d+)?(%|x|c)|a|e)(\s*,\s*(\d+(\.\d+)?(%|x|c)|a|e)){0,2}\s*$/i
const FLOP = /^([2-9TJQKA][cdhs]){3}$/
const NAME = /^[A-Z0-9+]{1,6}$/
// postflop-solver range syntax as the site writes it: "AA,AKs:0.52,AKo".
const RANGE = /^[2-9TJQKA]{2}[so]?(:(0(\.\d{1,4})?|1(\.0{1,4})?))?(,[2-9TJQKA]{2}[so]?(:(0(\.\d{1,4})?|1(\.0{1,4})?))?)*$/
const SPOTS = ['srp-btn-bb', 'srp-co-bb', 'srp-sb-bb', '3bp-bb-btn', 'srp-hj-bb', 'srp-utg-bb', '3bp-bb-sb', '3bp-sb-btn', '3bp-btn-co']

const json = (body, status, cors) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...cors } })

async function sha256Hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Constant-time comparison of two strings via their hashes. */
async function same(a, b) {
  const [x, y] = await Promise.all([sha256Hex(a), sha256Hex(b)])
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i)
  return diff === 0
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('origin') ?? ''
    const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim())
    const cors = allowed.includes(origin)
      ? { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type', vary: 'origin' }
      : {}
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
    const url = new URL(request.url)
    if (request.method !== 'POST' || url.pathname !== '/solve') return json({ error: 'Not found.' }, 404, cors)

    let body
    try {
      body = await request.json()
    } catch {
      return json({ error: 'The request is not JSON.' }, 400, cors)
    }
    if (typeof body?.passcode !== 'string' || !env.PASSCODE || !(await same(body.passcode, env.PASSCODE)))
      return json({ error: 'Wrong passcode.' }, 403, cors)

    const { spot, flop } = body
    const s = body.sizes ?? {}
    const lists = [s.flopBet, s.flopRaise, s.turnBet, s.turnRaise, s.riverBet, s.riverRaise]
    if (!SPOTS.includes(spot) && spot !== 'custom') return json({ error: 'Unknown spot.' }, 400, cors)
    // A built spot ("custom") brings its own ranges, pot and stack (chips, 1bb = 10).
    let custom = null
    if (spot === 'custom') {
      const c = body.custom ?? {}
      const names = Array.isArray(c.players) ? c.players : []
      if (names.length !== 2 || !names.every((n) => typeof n === 'string' && NAME.test(n)))
        return json({ error: 'Each player needs a short name, like BB or BTN.' }, 400, cors)
      if (![c.oop, c.ip].every((r) => typeof r === 'string' && r.length > 0 && r.length <= 3000 && RANGE.test(r)))
        return json({ error: 'A range could not be read.' }, 400, cors)
      if (!Number.isInteger(c.pot) || c.pot < 1 || c.pot > 10000 || !Number.isInteger(c.stack) || c.stack < 1 || c.stack > 5000)
        return json({ error: 'The pot must be up to 1000bb and the stack up to 500bb.' }, 400, cors)
      custom = { players: names, oop: c.oop, ip: c.ip, pot: c.pot, stack: c.stack }
    }
    if (typeof flop !== 'string' || !FLOP.test(flop) || new Set([flop.slice(0, 2), flop.slice(2, 4), flop.slice(4)]).size !== 3)
      return json({ error: 'The flop must be three different cards, like Qh8h3c.' }, 400, cors)
    if (lists.some((l) => typeof l !== 'string' || !SIZE_LIST.test(l)))
      return json({ error: 'Each size list needs one to three sizes, like "33%, 75%" or "3x".' }, 400, cors)
    const sizes = lists.map((l) => l.split(',').map((x) => x.trim().toLowerCase()).join(', ')).join('/')
    const key = custom ? `custom|${flop}|${sizes}|${custom.players.join(',')}|${custom.oop}|${custom.ip}|${custom.pot}|${custom.stack}` : `${spot}|${flop}|${sizes}`
    const id = (await sha256Hex(key)).slice(0, 16)
    const statusKey = `postflop/v1/custom/${id}/status.json`

    const existing = await env.BUCKET.get(statusKey)
    if (existing) {
      const st = await existing.json()
      if (st.state !== 'failed') return json({ id, state: st.state, reused: true }, 200, cors)
    }

    // A small daily cap, so a leaked passcode cannot queue hundreds of runs.
    const day = new Date().toISOString().slice(0, 10)
    const countKey = `requests/${day}.json`
    const countObj = await env.BUCKET.get(countKey)
    const count = countObj ? (await countObj.json()).count : 0
    if (count >= Number(env.DAILY_LIMIT ?? 20)) return json({ error: 'The daily limit of solves is used up. Try again tomorrow.' }, 429, cors)

    // The workflow reads a built spot's ranges from here (too long for a workflow input).
    if (custom)
      await env.BUCKET.put(`postflop/v1/custom/${id}/request.json`, JSON.stringify(custom), {
        httpMetadata: { contentType: 'application/json', cacheControl: 'no-cache' },
      })

    const r = await fetch(`https://api.github.com/repos/${env.REPO}/actions/workflows/${env.WORKFLOW}/dispatches`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.GH_TOKEN}`,
        accept: 'application/vnd.github+json',
        'user-agent': 'gto-study-solve-request',
        'x-github-api-version': '2022-11-28',
      },
      body: JSON.stringify({ ref: 'main', inputs: { id, spot, flop, sizes } }),
    })
    if (!r.ok) return json({ error: `GitHub refused to start the solve (${r.status}).` }, 502, cors)

    await env.BUCKET.put(countKey, JSON.stringify({ count: count + 1 }))
    const now = new Date().toISOString()
    await env.BUCKET.put(statusKey, JSON.stringify({ id, state: 'queued', message: '', spot, flop, sizes, updatedAt: now }), {
      httpMetadata: { contentType: 'application/json', cacheControl: 'no-cache' },
    })
    return json({ id, state: 'queued', reused: false }, 200, cors)
  },
}
