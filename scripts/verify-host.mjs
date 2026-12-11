/**
 * Host self-check for the git route and the request-retry policy.
 *
 * Loads `index.js` with a fake Cordis context, captures the registered route and
 * the `agent/request-error` listener, and drives both with synthetic inputs. It
 * proves the parts a browser cannot: the route is registered under this package's
 * prefix, git is read for a real repository, a bad path or branch name is refused
 * without running a mutation, and a matching failure waits then asks the loop to
 * retry while an unrelated one is delegated.
 *
 * A repository argument may be passed; the default is this checkout's parent
 * repository when it exists, otherwise the script skips the read assertion.
 * The retry checks write into a throwaway `$DSH_HOME`, never the real profile data.
 */
import { mkdtempSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve as resolvePath } from 'node:path'
import { apply } from '../index.js'

// 偏好文件写在 `$DSH_HOME/feature-hub/` 下；自检必须用临时目录，不能碰真实配置。
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'fh-host-verify-'))

const failures = []
function check(label, condition, detail) {
  if (condition) {
    console.log(`  ok   ${label}`)
    return
  }
  failures.push(label)
  console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`)
}

let route
let requestErrorListener
const ctx = {
  effect(factory) {
    factory()
  },
  get() {
    return undefined
  },
  on(event, listener) {
    if (event === 'agent/request-error') requestErrorListener = listener
    return () => {}
  },
  webServer: {
    register(definition) {
      route = definition
      return () => {}
    },
  },
}
apply(ctx)

check('registers one prefix route', route !== undefined && route.kind === 'prefix')
check('route lives under the package prefix', route.path === '/feature-hub', String(route.path))

/**
 * Build a fake request.
 * @param {string} method - HTTP method.
 * @param {string} url - request URL.
 * @param {object} [body] - JSON body for a POST.
 * @returns {object} request face.
 */
function request(method, url, body) {
  const payload = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
  return {
    method,
    url,
    headers: {},
    async *[Symbol.asyncIterator]() {
      for (const chunk of payload) yield chunk
    },
  }
}

/**
 * Drive the captured handler once.
 * @param {object} req - request face.
 * @returns {Promise<{status: number, body: object}>} captured response.
 */
async function call(req) {
  let status = 0
  let text = ''
  const res = {
    writeHead(code) {
      status = code
    },
    write(chunk) {
      text += String(chunk)
      return true
    },
    end(chunk) {
      if (chunk !== undefined) text += String(chunk)
    },
  }
  await route.handler(req, res)
  return { status, body: JSON.parse(text) }
}

check('unknown path answers 404', (await call(request('GET', '/feature-hub/nope'))).status === 404)

const missing = await call(request('GET', '/feature-hub/git?cwd='))
check('a missing cwd is refused', missing.body.ok === false, JSON.stringify(missing.body))

const relative = await call(request('GET', '/feature-hub/git?cwd=relative/path'))
check('a relative cwd is refused', relative.body.ok === false, JSON.stringify(relative.body))

const outside = await call(request('GET', `/feature-hub/git?cwd=${encodeURIComponent(resolvePath('/'))}`))
check(
  'a directory outside git is answered without throwing',
  outside.status === 200 && (outside.body.ok === true || outside.body.ok === false),
)

const badBranch = await call(
  request('POST', '/feature-hub/git', { cwd: process.cwd(), action: 'checkout', branch: 'a; rm -rf /' }),
)
check(
  'a branch name with shell syntax is refused',
  badBranch.body.ok === false,
  JSON.stringify(badBranch.body),
)

const repositories = ['D:\\repos\\ConsoleApp1', 'E:\\djd\\project\\Zoey.Article.Autopilot', process.cwd()]
const repository = repositories.find((path) => {
  try {
    return statSync(join(path, '.git')).isDirectory() || statSync(join(path, '.git')).isFile()
  } catch (_error) {
    return false
  }
})

if (repository === undefined) {
  console.log('  skip read assertion (no local git repository found)')
} else {
  const read = await call(request('GET', `/feature-hub/git?cwd=${encodeURIComponent(repository)}`))
  check(
    `reads a real repository (${repository})`,
    read.body.ok === true,
    JSON.stringify(read.body).slice(0, 200),
  )
  if (read.body.ok === true) {
    const state = read.body.state
    check(
      'state names a branch',
      typeof state.branch === 'string' && state.branch !== '',
      String(state.branch),
    )
    check(
      'state lists local branches',
      Array.isArray(state.branches) && state.branches.length > 0,
      String(state.branches && state.branches.length),
    )
    check(
      'the current branch is in the list',
      state.branches.includes(state.branch),
      `${state.branch} not in ${state.branches.length} branches`,
    )
    check('state reports a dirty count', Number.isInteger(state.dirty), String(state.dirty))
    check(
      'state names the work tree root',
      typeof state.root === 'string' && state.root !== '',
      String(state.root),
    )
  }
}

// An unborn repository (git init, no commit yet) must still answer with a
// branch name instead of failing the whole read.
const unbornRepo = repositories.find((path) => {
  try {
    const gitDir = join(path, '.git')
    return statSync(gitDir).isDirectory() && readdirSync(join(gitDir, 'refs', 'heads')).length === 0
  } catch (_error) {
    return false
  }
})
if (unbornRepo === undefined) {
  console.log('  skip unborn-HEAD assertion (no empty repository found)')
} else {
  const unborn = await call(request('GET', `/feature-hub/git?cwd=${encodeURIComponent(unbornRepo)}`))
  check(
    `reads a repository without commits (${unbornRepo})`,
    unborn.body.ok === true,
    JSON.stringify(unborn.body).slice(0, 200),
  )
  if (unborn.body.ok === true) {
    check(
      'an unborn HEAD still names a branch',
      typeof unborn.body.state.branch === 'string' && unborn.body.state.branch !== '',
      String(unborn.body.state.branch),
    )
    check('an unborn HEAD is flagged', unborn.body.state.unborn === true, String(unborn.body.state.unborn))
    check(
      'an unborn repository still lists its current branch',
      Array.isArray(unborn.body.state.branches) &&
        unborn.body.state.branches.includes(unborn.body.state.branch),
      JSON.stringify(unborn.body.state.branches),
    )
  }
}

// ---- 「失败重试」：默认规则、试算、保存收敛与 waterfall 接管 ----

const preset = await call(request('GET', '/feature-hub/retry/prefs'))
check(
  'serves the built-in retry preset before anything is saved',
  preset.body.ok === true && preset.body.stored === false,
  JSON.stringify(preset.body).slice(0, 200),
)
const presetRules =
  preset.body.ok === true && Array.isArray(preset.body.prefs.rules) ? preset.body.prefs.rules : []
check(
  'the preset targets the concurrency limit under PI_AI_ERROR',
  presetRules.some(
    (rule) => rule.code === 'PI_AI_ERROR' && String(rule.match).toLowerCase() === 'concurrency limit',
  ),
  JSON.stringify(presetRules),
)

const simulated = await call(
  request('POST', '/feature-hub/retry/simulate', {
    code: 'PI_AI_ERROR',
    message: 'Concurrency limit exceeded for user, please retry later',
  }),
)
check(
  'a concurrency-limit failure matches the preset with a bounded delay',
  simulated.body.ok === true &&
    simulated.body.matched !== null &&
    simulated.body.matched.delayMs >= 500 &&
    simulated.body.matched.maxRetries >= 1,
  JSON.stringify(simulated.body),
)

const simulatedMiss = await call(
  request('POST', '/feature-hub/retry/simulate', {
    code: 'PI_AI_ERROR',
    message: 'pi-ai stream ended pending',
  }),
)
check(
  'an unrelated failure matches nothing',
  simulatedMiss.body.ok === true && simulatedMiss.body.matched === null,
  JSON.stringify(simulatedMiss.body),
)

const clamped = await call(
  request('POST', '/feature-hub/retry/prefs', {
    enabled: true,
    rules: [
      {
        id: 'fast',
        enabled: true,
        code: 'pi_ai_error',
        match: 'concurrency limit',
        maxRetries: 999,
        initialDelayMs: 1,
        maxDelayMs: 1,
        jitterRatio: 4,
      },
    ],
  }),
)
const clampedRule = clamped.body.ok === true ? clamped.body.prefs.rules[0] : undefined
check(
  'saved rules are clamped and upper-cased',
  clampedRule !== undefined &&
    clampedRule.code === 'PI_AI_ERROR' &&
    clampedRule.maxRetries === 20 &&
    clampedRule.initialDelayMs === 500 &&
    clampedRule.maxDelayMs === 500 &&
    clampedRule.jitterRatio === 1,
  JSON.stringify(clamped.body).slice(0, 300),
)

check('registers one agent/request-error listener', typeof requestErrorListener === 'function')

const nextCalls = []
/** 下游结论：`undefined` 表示「我不恢复，让这一轮失败」。 */
const next = async () => {
  nextCalls.push(1)
  return undefined
}

/**
 * Build one synthetic request-error payload.
 * @param {object} overrides - fields to override on the default payload.
 * @returns {object} waterfall payload.
 */
function requestError(overrides) {
  return {
    agent: { id: 'agent-a' },
    turn: 1,
    step: 1,
    provider: 'gs',
    failure: { code: 'PI_AI_ERROR', message: 'Concurrency limit exceeded for user, please retry later' },
    signal: new AbortController().signal,
    ...overrides,
  }
}

const delegated = await requestErrorListener(
  requestError({ failure: { code: 'AUTH', message: 'invalid api key' } }),
  next,
)
check(
  'a non-matching failure is delegated downstream',
  delegated === undefined && nextCalls.length === 1,
  JSON.stringify({ delegated, nextCalls: nextCalls.length }),
)

const retried = await requestErrorListener(requestError({ step: 2 }), next)
check(
  'a matching failure waits then asks the loop to retry',
  retried !== undefined && retried.kind === 'retry' && nextCalls.length === 1,
  JSON.stringify({ retried, nextCalls: nextCalls.length }),
)

await call(
  request('POST', '/feature-hub/retry/prefs', {
    enabled: true,
    rules: [
      {
        id: 'off',
        enabled: true,
        code: 'PI_AI_ERROR',
        match: '',
        maxRetries: 0,
        initialDelayMs: 500,
        maxDelayMs: 500,
        jitterRatio: 0,
      },
    ],
  }),
)
const noBudget = await requestErrorListener(requestError({ step: 3 }), next)
check(
  'a rule with no attempts left delegates',
  noBudget === undefined && nextCalls.length === 2,
  JSON.stringify({ noBudget, nextCalls: nextCalls.length }),
)

await call(
  request('POST', '/feature-hub/retry/prefs', {
    enabled: true,
    rules: [
      {
        id: 'abortable',
        enabled: true,
        code: 'PI_AI_ERROR',
        match: '',
        maxRetries: 1,
        initialDelayMs: 500,
        maxDelayMs: 500,
        jitterRatio: 0,
      },
    ],
  }),
)
const aborted = new AbortController()
aborted.abort()
const cancelled = await requestErrorListener(requestError({ step: 4, signal: aborted.signal }), next)
check(
  // 取消不再调用下游：这一轮已经被用户中断，谁来恢复都没意义（与 dsh-llm-retry 一致）。
  'an aborted turn ends the wait without retrying or delegating',
  cancelled === undefined && nextCalls.length === 2,
  JSON.stringify({ cancelled, nextCalls: nextCalls.length }),
)

const events = await call(request('GET', '/feature-hub/retry/events'))
const recorded = events.body.ok === true && Array.isArray(events.body.events) ? events.body.events : []
check(
  'the retries that waited show up in the recent list',
  recorded.length >= 1 &&
    recorded.every((event) => event.code === 'PI_AI_ERROR') &&
    recorded[0].delayMs >= 500,
  JSON.stringify(recorded).slice(0, 300),
)

const cleared = await call(request('POST', '/feature-hub/retry/events'))
check(
  'clearing the recent list empties it',
  cleared.body.ok === true && Array.isArray(cleared.body.events) && cleared.body.events.length === 0,
  JSON.stringify(cleared.body).slice(0, 200),
)

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed`)
  process.exitCode = 1
} else {
  console.log('\nall host checks passed')
}
