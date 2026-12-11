/**
 * 「失败重试」设置面板与 Host 之间的读写层。
 *
 * Host 是这份配置的唯一真相（`$DSH_HOME/feature-hub/retry-prefs.json`）：
 * 规则要在没有浏览器窗口时也能生效，所以不能只存在 localStorage 里。本文件
 * 只负责把 `/feature-hub/retry/*` 三条路由折成 Promise，所有失败都退化成
 * `null` / `false`，由面板决定怎么提示——不让一次网络失败把整张卡片炸掉。
 *
 * 边界：不保存任何本地副本；页面关闭后想再看规则，就从 Host 重新读。
 */

import type {
  RetryEventRecord,
  RetryEventsPayload,
  RetryPrefs,
  RetryPrefsPayload,
  RetryRule,
  RetrySimulation,
  RetrySimulatePayload,
} from '../../../../types/wire'

/** 规则字段的可调范围；与 Host 的收敛口径一致，界面不给出会被悄悄改写的值。 */
export const RETRY_LIMITS = {
  /** 重试次数上限。 */
  maxRetries: 20,
  /** 首次等待（秒）的范围。 */
  initialDelaySec: { min: 1, max: 600 },
  /** 单次等待封顶（秒）的范围。 */
  maxDelaySec: { min: 1, max: 600 },
} as const

/**
 * 造一条新规则的初始值。
 *
 * 默认码填 `PI_AI_ERROR`：绝大多数想重试的失败都落在它下面（DSH 的适配器
 * 把网关文案识别不出来的一律归到这里），文案留空让用户自己收窄。
 * @returns 可直接放进列表的规则；id 按时间生成，避免与已有规则撞键。
 */
export function newRetryRule(): RetryRule {
  return {
    id: `rule-${Date.now().toString(36)}`,
    enabled: true,
    code: 'PI_AI_ERROR',
    match: '',
    maxRetries: 5,
    initialDelayMs: 5_000,
    maxDelayMs: 120_000,
    jitterRatio: 0.2,
  }
}

/**
 * 拼一条 Host 路由的绝对地址（相对当前页面解析，网页版与桌面版都能用）。
 * @param path `/feature-hub/retry/` 之后的子路径。
 * @returns 完整 URL。
 */
function routeUrl(path: string): string {
  const base = typeof document === 'undefined' ? 'http://dsh.internal/' : document.baseURI
  return new URL(`feature-hub/retry/${path}`, base).href
}

/**
 * 读取 Host 上的重试配置。
 * @returns 配置与「是否已经存过」；Host 不可达或返回异常时返回 null。
 */
export async function loadRetryPrefs(): Promise<{
  readonly stored: boolean
  readonly prefs: RetryPrefs
} | null> {
  try {
    const response = await fetch(routeUrl('prefs'), {
      method: 'GET',
      headers: { accept: 'application/json' },
    })
    if (!response.ok) return null
    const payload = (await response.json()) as RetryPrefsPayload
    if (payload.ok !== true || payload.prefs === undefined) return null
    return { stored: payload.stored === true, prefs: payload.prefs }
  } catch (_error) {
    return null
  }
}

/**
 * 把整份配置写到 Host。
 * @param prefs 完整配置（规则列表是整体替换语义）。
 * @returns Host 收敛后的配置；失败返回 null。
 */
export async function saveRetryPrefs(prefs: RetryPrefs): Promise<RetryPrefs | null> {
  try {
    const response = await fetch(routeUrl('prefs'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(prefs),
    })
    if (!response.ok) return null
    const payload = (await response.json()) as RetryPrefsPayload
    if (payload.ok !== true || payload.prefs === undefined) return null
    return payload.prefs
  } catch (_error) {
    return null
  }
}

/**
 * 读取最近真实发生的重试。
 * @returns 记录列表（新的在前）；Host 不可达时返回 null。
 */
export async function loadRetryEvents(): Promise<readonly RetryEventRecord[] | null> {
  try {
    const response = await fetch(routeUrl('events'), {
      method: 'GET',
      headers: { accept: 'application/json' },
    })
    if (!response.ok) return null
    const payload = (await response.json()) as RetryEventsPayload
    if (payload.ok !== true || payload.events === undefined) return null
    return payload.events
  } catch (_error) {
    return null
  }
}

/**
 * 清空 Host 上的重试记录。
 * @returns 是否成功清空。
 */
export async function clearRetryEvents(): Promise<boolean> {
  try {
    const response = await fetch(routeUrl('events'), {
      method: 'POST',
      headers: { accept: 'application/json' },
    })
    if (!response.ok) return false
    const payload = (await response.json()) as RetryEventsPayload
    return payload.ok === true
  } catch (_error) {
    return false
  }
}

/** 试算结果：命中（带规则）或未命中；请求本身失败时为 null。 */
export type RetrySimulationResult = { readonly matched: RetrySimulation | null }

/**
 * 用手写的一次失败试算哪条规则会命中。
 * @param code 失败码。
 * @param message 错误文案。
 * @returns 试算结果；Host 不可达或返回异常时返回 null。
 */
export async function simulateRetry(code: string, message: string): Promise<RetrySimulationResult | null> {
  try {
    const response = await fetch(routeUrl('simulate'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ code, message }),
    })
    if (!response.ok) return null
    const payload = (await response.json()) as RetrySimulatePayload
    if (payload.ok !== true) return null
    return { matched: payload.matched ?? null }
  } catch (_error) {
    return null
  }
}
