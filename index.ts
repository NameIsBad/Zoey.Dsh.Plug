/**
 * 本文件是插件的 Host 半边。
 *
 * 浏览器端拿不到文件系统、git 与 Windows 通知平台，这几类能力必须由 Host 提供：
 * 这里注册一条本插件自己的前缀路由，按子路径分发。
 *
 *   GET  /feature-hub/git?cwd=<绝对目录>        读取分支状态
 *   POST /feature-hub/git  { cwd, action, ... }  读取、切换或创建分支
 *   GET  /feature-hub/notify/prefs               读取「任务提醒」偏好
 *   POST /feature-hub/notify/prefs { enabled, … } 保存「任务提醒」偏好
 *   POST /feature-hub/notify { title, body, tag } 弹一条 Windows 系统通知
 *   GET  /feature-hub/retry/prefs                读取「失败重试」规则
 *   POST /feature-hub/retry/prefs { enabled, rules } 保存「失败重试」规则
 *   GET  /feature-hub/retry/events               最近触发的重试
 *   POST /feature-hub/retry/events               清空重试记录
 *   POST /feature-hub/retry/simulate { code, message } 试算哪条规则会命中
 *
 * 除了路由，Host 还接管 `agent/request-error` waterfall：模型请求失败时按用户
 * 配置的规则先等待再让循环重跑同一步，用来吃掉「并发限流」这类等一会儿就好
 * 的错误。判断能不能重试只看稳定失败码与文案，不看 HTTP 状态——pi-ai 适配器
 * 拿不到状态码，只能把错误文本归一化成失败码。
 *
 * 通知为什么要绕到 Host：渲染进程的 `Notification` 在 `dsh-app://` 页面上
 * 能构造、权限也显示 granted，但不会进入 Windows 通知中心；而 Host 用
 * PowerShell 调 WinRT（AUMID 用 Electron 默认的 `electron.app.<应用名>`，
 * 与安装器的开始菜单快捷方式一致）可以正常投递，并且窗口最小化 / 关闭到
 * 托盘时 Host 仍在运行。
 *
 * 提醒偏好也放在 Host：同一个应用可能同时有多个渲染进程（主窗口、浏览器
 * 镜像页、远程访问的客户端），各自的 localStorage 互不相通；把偏好落到
 * `$DSH_HOME/feature-hub/notify-prefs.json` 后，`/notify` 自己就能按总开关
 * 拒绝对任何客户端弹通知，「关掉开关」才是全局生效的。
 *
 * 安全边界：
 *   - 路由先做认证检查，未认证请求拿不到任何能力；
 *   - 只接受「绝对路径 + 真实存在的目录 + 确实是 git 工作树」；
 *   - git 一律通过 `execFile` 传参数组执行，绝不拼接 shell 字符串；
 *   - 分支名在服务端再次校验（字母数字与 `._/-`，长度不超过 120）；
 *   - 通知文案通过环境变量传给 PowerShell（`-EncodedCommand` + 固定脚本），
 *     不拼接命令，标题/正文都有长度上限；
 *   - 重试规则的文案匹配是普通包含匹配，不是正则：用户输入永远不可能让
 *     Host 陷入灾难性回溯。
 */

import { execFile, spawn } from 'node:child_process'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

import type {
  GitActionInput,
  NotifyPrefs,
  RepoState,
  RetryEventRecord,
  RetryPrefs,
  RetryRule,
  RetrySimulation,
} from './types/wire'

const runFile = promisify(execFile)

/** 本插件占用的路由前缀。 */
export const ROUTE_PREFIX = '/feature-hub'

/** git 命令的硬超时：一条卡住的命令不能把 HTTP 请求一直挂住。 */
const GIT_TIMEOUT_MS = 10_000

/** 允许创建的分支名：与 git 的 ref 规则大致对齐，同时挡住注入字符。 */
const BRANCH_NAME = /^[A-Za-z0-9._/-]{1,120}$/

/** 通知标题/正文/分组标识的长度上限，避免一次请求把环境变量撑爆。 */
const NOTIFY_TITLE_MAX = 120
const NOTIFY_BODY_MAX = 300
const NOTIFY_TAG_MAX = 200

/** 同一 tag 的重复投递合并窗口：多个窗口对同一事件各发一次时只弹一条。 */
const NOTIFY_DEDUPE_MS = 2_000

/** PowerShell 弹 toast 的超时：脚本起不来时别把 HTTP 请求挂死。 */
const TOAST_TIMEOUT_MS = 15_000

/** 没有存过偏好时的默认值：全部开启，功能装好即可见。 */
const DEFAULT_NOTIFY_PREFS: NotifyPrefs = {
  enabled: true,
  completed: true,
  failed: true,
  asked: true,
  system: true,
}

/** 一条重试规则里可调的上下限；Host 收敛与界面控件共用同一组数字。 */
const RETRY_MAX_RULES = 20
const RETRY_MAX_ATTEMPTS = 20
const RETRY_MIN_DELAY_MS = 500
const RETRY_MAX_DELAY_MS = 600_000
const RETRY_CODE_MAX = 40
const RETRY_MATCH_MAX = 200
const RETRY_MESSAGE_MAX = 400
/** 设置页「最近触发」保留多少条：足够看出规律，又不会把内存当日志攒。 */
const RETRY_EVENT_LIMIT = 50
/** 同一步骤的重试计数表上限；真正的键按 agent/轮/步分，清空只会在极端情况下发生。 */
const RETRY_BUDGET_LIMIT = 512

/**
 * 没有配置时的默认规则：只拦「并发限流」这一种失败。
 *
 * 选它当默认值，是因为它是这套组合里唯一**等一会儿就必然恢复**的失败：pi-ai
 * 适配器把「Concurrency limit exceeded for user」归进了不可重试的
 * `PI_AI_ERROR`，于是整轮回答直接失败；而它是网关的并发槽位满了，退避几十秒
 * 就能过去。其余 `PI_AI_ERROR` 文案（协议错误、响应缺失）默认仍不重试，
 * 用户要放宽可在设置页改码或清空文案条件。
 */
const DEFAULT_RETRY_PREFS: RetryPrefs = {
  enabled: true,
  rules: [
    {
      id: 'concurrency-limit',
      enabled: true,
      code: 'PI_AI_ERROR',
      match: 'concurrency limit',
      maxRetries: 6,
      initialDelayMs: 5_000,
      maxDelayMs: 120_000,
      jitterRatio: 0.2,
    },
  ],
}

/** 最近弹过的通知 tag → 时间戳；只在 Host 进程内存在，用来合并多窗口的重复投递。 */
const recentNotifyTags = new Map<string, number>()

/**
 * 在 Windows 上弹一条原生通知的 PowerShell 脚本（固定内容）。
 *
 * 文案只通过 `FH_TITLE` / `FH_BODY` 环境变量传入，脚本本身不含任何调用方
 * 数据，因此不存在命令注入；`launch` 指向应用已注册的 `dsh://open`，
 * 点击通知会把窗口从最小化/托盘里拉回来。
 */
const TOAST_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
  '$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)',
  "$texts = $xml.GetElementsByTagName('text')",
  '$texts.Item(0).AppendChild($xml.CreateTextNode($env:FH_TITLE)) | Out-Null',
  '$texts.Item(1).AppendChild($xml.CreateTextNode($env:FH_BODY)) | Out-Null',
  "$xml.DocumentElement.SetAttribute('launch', 'dsh://open')",
  "$xml.DocumentElement.SetAttribute('activationType', 'protocol')",
  '$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)',
  '[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($env:FH_AUMID).Show($toast)',
].join('; ')

/** 预先编码成 PowerShell `-EncodedCommand` 需要的 UTF-16LE Base64。 */
const TOAST_COMMAND = Buffer.from(TOAST_SCRIPT, 'utf16le').toString('base64')

/**
 * 本应用在 Windows 通知平台里的 AUMID。
 *
 * Electron 打包应用默认使用 `electron.app.<应用名>`；安装器写进开始菜单
 * 快捷方式的正是这个值（实测与 `Get-StartApps` 一致）。
 * @returns AUMID 字符串。
 */
function toastAppId(): string {
  const exe = process.execPath
  return `electron.app.${basename(exe, extname(exe))}`
}

/**
 * 启动 PowerShell 弹 toast 的子进程。
 * @param title 通知标题。
 * @param body 通知正文。
 * @returns 子进程；spawn 同步失败时返回 undefined。
 */
function spawnToastProcess(title: string, body: string): ReturnType<typeof spawn> | undefined {
  try {
    return spawn(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        TOAST_COMMAND,
      ],
      {
        windowsHide: true,
        stdio: 'ignore',
        env: { ...process.env, FH_TITLE: title, FH_BODY: body, FH_AUMID: toastAppId() },
      },
    )
  } catch (_error) {
    return undefined
  }
}

/**
 * 用 PowerShell + WinRT 投递一条 Windows 系统通知。
 * @param title 通知标题（已裁剪）。
 * @param body 通知正文（已裁剪）。
 * @returns 是否成功投递；非 Windows 或 PowerShell 失败时返回 false。
 */
function showWindowsToast(title: string, body: string): Promise<boolean> {
  if (process.platform !== 'win32') return Promise.resolve(false)
  return new Promise((resolve) => {
    let settled = false
    /** 只结算一次，避免 exit 与 timeout 双触发。 */
    const finish = (shown: boolean): void => {
      if (settled) return
      settled = true
      resolve(shown)
    }
    const child = spawnToastProcess(title, body)
    if (child === undefined) {
      finish(false)
      return
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch (_error) {
        // 已经退出时 kill 会抛错，忽略即可。
      }
      finish(false)
    }, TOAST_TIMEOUT_MS)
    child.once('error', () => {
      clearTimeout(timer)
      finish(false)
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      finish(code === 0)
    })
    child.unref()
  })
}

/**
 * 本插件在 `$DSH_HOME` 下的数据目录。
 *
 * 放在 `$DSH_HOME/feature-hub/`（默认 `~/.dsh`），与 profile 无关：同一台机器
 * 上的所有渲染进程、所有 profile 共享同一份配置，才符合「总开关」的语义。
 * DSH 没给环境变量时退回用户目录，避免写到相对路径上。
 * @returns 数据目录的绝对路径。
 */
function featureHubDir(): string {
  const home =
    process.env.DSH_HOME === undefined || process.env.DSH_HOME === ''
      ? join(homedir(), '.dsh')
      : process.env.DSH_HOME
  return join(home, 'feature-hub')
}

/**
 * 拼出数据目录里某个文件的绝对路径。
 * @param name 文件名（不含目录）。
 * @returns 绝对路径。
 */
function featureHubFile(name: string): string {
  return join(featureHubDir(), name)
}

/**
 * 「任务提醒」偏好文件的位置。
 * @returns 偏好文件的绝对路径。
 */
function notifyPrefsFile(): string {
  return featureHubFile('notify-prefs.json')
}

/** 把一个未知值收敛成布尔；不是布尔时用回退值。 */
function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * 读取 Host 上保存的提醒偏好。
 * @returns `stored` 表示文件是否真的存在（false 时调用方可以把自己那份推上来做初始值）；
 *   `prefs` 是逐字段校验后的偏好，文件缺失或损坏时全是默认值。
 */
function readNotifyPrefs(): { stored: boolean; prefs: NotifyPrefs } {
  let raw: string
  try {
    raw = readFileSync(notifyPrefsFile(), 'utf8')
  } catch (_error) {
    return { stored: false, prefs: DEFAULT_NOTIFY_PREFS }
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object') return { stored: true, prefs: DEFAULT_NOTIFY_PREFS }
    const record = parsed as Record<string, unknown>
    return {
      stored: true,
      prefs: {
        enabled: booleanOr(record.enabled, DEFAULT_NOTIFY_PREFS.enabled),
        completed: booleanOr(record.completed, DEFAULT_NOTIFY_PREFS.completed),
        failed: booleanOr(record.failed, DEFAULT_NOTIFY_PREFS.failed),
        asked: booleanOr(record.asked, DEFAULT_NOTIFY_PREFS.asked),
        system: booleanOr(record.system, DEFAULT_NOTIFY_PREFS.system),
      },
    }
  } catch (_error) {
    return { stored: true, prefs: DEFAULT_NOTIFY_PREFS }
  }
}

/**
 * 保存提醒偏好并回读实际内容。
 * @param prefs 完整偏好。
 * @returns 实际生效的偏好（读不出来时返回入参）。
 * @throws 目录或文件无法写入时抛错（调用方会把它折成 JSON 错误）。
 */
function writeNotifyPrefs(prefs: NotifyPrefs): NotifyPrefs {
  const file = notifyPrefsFile()
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(prefs)}\n`, 'utf8')
  return prefs
}

/**
 * 把请求体里出现的布尔字段合并进当前偏好；没出现的字段保持原值。
 * @param current 当前偏好。
 * @param body 请求体（字段类型未知）。
 * @returns 合并后的完整偏好。
 */
function mergeNotifyPrefs(current: NotifyPrefs, body: Record<string, unknown>): NotifyPrefs {
  return {
    enabled: booleanOr(body.enabled, current.enabled),
    completed: booleanOr(body.completed, current.completed),
    failed: booleanOr(body.failed, current.failed),
    asked: booleanOr(body.asked, current.asked),
    system: booleanOr(body.system, current.system),
  }
}

/**
 * 判断同一个 tag 是否刚刚弹过，并顺手清掉过期记录。
 * @param tag 调用方给的事件分组标识。
 * @param now 当前时间。
 * @returns 命中合并窗口时返回 true。
 */
function isDuplicateTag(tag: string, now: number): boolean {
  if (recentNotifyTags.size > 200) {
    for (const [key, stamp] of recentNotifyTags) {
      if (now - stamp > 60_000) recentNotifyTags.delete(key)
    }
  }
  const previous = recentNotifyTags.get(tag)
  if (previous !== undefined && now - previous < NOTIFY_DEDUPE_MS) return true
  recentNotifyTags.set(tag, now)
  return false
}

/**
 * 处理 `/feature-hub/notify/prefs`：读取或保存提醒偏好。
 * @param req 已通过认证的请求。
 * @param res 响应对象。
 */
async function prefsRoute(req: HostRequest, res: HostResponse): Promise<void> {
  try {
    if (req.method === 'GET') {
      const { stored, prefs } = readNotifyPrefs()
      json(res, 200, { ok: true, stored, prefs })
      return
    }
    if (req.method !== 'POST') {
      json(res, 405, { ok: false, error: { code: 'method-not-allowed', message: 'use GET or POST' } })
      return
    }
    const body = await readJson(req)
    const saved = writeNotifyPrefs(mergeNotifyPrefs(readNotifyPrefs().prefs, body))
    json(res, 200, { ok: true, stored: true, prefs: saved })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    json(res, 200, { ok: false, error: { code: 'prefs-failed', message } })
  }
}

/**
 * 处理 `/feature-hub/notify`：按 Host 上的偏好决定是否投递通知。
 *
 * 三道门依次是：总开关（关了就谁也别弹）、分组去重（同一事件的多个客户端
 * 只弹一次）、系统通知开关（关了就不弹 toast，由客户端退回窗口内提醒）。
 *
 * @param req 已通过认证的请求。
 * @param res 响应对象。
 */
async function notifyRoute(req: HostRequest, res: HostResponse): Promise<void> {
  if (req.method !== 'POST') {
    json(res, 405, { ok: false, error: { code: 'method-not-allowed', message: 'use POST' } })
    return
  }
  try {
    const body = await readJson(req)
    const { prefs } = readNotifyPrefs()
    if (!prefs.enabled) {
      json(res, 200, { ok: true, shown: false, blocked: true })
      return
    }
    const tag = typeof body.tag === 'string' ? body.tag.trim().slice(0, NOTIFY_TAG_MAX) : ''
    if (tag !== '' && isDuplicateTag(tag, Date.now())) {
      json(res, 200, { ok: true, shown: false, duplicate: true })
      return
    }
    if (!prefs.system) {
      json(res, 200, { ok: true, shown: false })
      return
    }
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, NOTIFY_TITLE_MAX) : ''
    const text = typeof body.body === 'string' ? body.body.trim().slice(0, NOTIFY_BODY_MAX) : ''
    if (title === '') throw new Error('title is required')
    const shown = await showWindowsToast(title, text)
    json(res, 200, { ok: true, shown })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    json(res, 200, { ok: false, error: { code: 'notify-failed', message } })
  }
}

// ---------------------------------------------------------------------------
// 「失败重试」：模型请求失败后的等待与重跑
// ---------------------------------------------------------------------------

/**
 * 「失败重试」偏好文件的位置。
 * @returns 偏好文件的绝对路径。
 */
function retryPrefsFile(): string {
  return featureHubFile('retry-prefs.json')
}

/**
 * 把一个未知值收敛成区间内的整数。
 * @param value 待收敛的值（可能来自 JSON，类型不可信）。
 * @param fallback 不合法时的回退值。
 * @param min 下界。
 * @param max 上界。
 * @returns 区间内的整数。
 */
function intInRange(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

/**
 * 把一个未知值收敛成 0–1 之间的有限数。
 * @param value 待收敛的值。
 * @param fallback 不合法时的回退值。
 * @returns 区间内的有限数。
 */
function ratioInRange(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(1, Math.max(0, value))
}

/**
 * 把一个未知值收敛成裁剪过空白的字符串。
 * @param value 待收敛的值。
 * @param fallback 不是字符串时的回退值。
 * @param max 最大长度。
 * @returns 裁剪后的字符串。
 */
function textOr(value: unknown, fallback: string, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : fallback
}

/**
 * 把一条来历不明的规则收敛成合法规则。
 *
 * id 不合法的规则不能直接丢掉：用户在设置页删掉一条、又加一条时，前端可能
 * 复用 `rule-<n>` 这类 id；这里改成按位置补一个稳定 id，至少不会让整份配置
 * 因为一个字段坏掉而失效。
 * @param value 待收敛的值。
 * @param index 规则在列表里的位置（用于生成回退 id）。
 * @returns 合法规则。
 */
function sanitizeRetryRule(value: unknown, index: number): RetryRule {
  const record = value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const rawId = textOr(record.id, '', 64)
  const id = /^[A-Za-z0-9._-]{1,64}$/.test(rawId) ? rawId : `rule-${index + 1}`
  const initialDelayMs = intInRange(
    record.initialDelayMs,
    DEFAULT_RETRY_PREFS.rules[0]?.initialDelayMs ?? 5_000,
    RETRY_MIN_DELAY_MS,
    RETRY_MAX_DELAY_MS,
  )
  const maxDelayMs = Math.max(
    initialDelayMs,
    intInRange(record.maxDelayMs, 120_000, RETRY_MIN_DELAY_MS, RETRY_MAX_DELAY_MS),
  )
  return {
    id,
    enabled: typeof record.enabled === 'boolean' ? record.enabled : true,
    // 失败码在 DSH 里全是大写；用户小写输入也按大写比对，省得「看着一样却不命中」。
    code: textOr(record.code, '', RETRY_CODE_MAX).toUpperCase(),
    match: textOr(record.match, '', RETRY_MATCH_MAX),
    maxRetries: intInRange(record.maxRetries, 5, 0, RETRY_MAX_ATTEMPTS),
    initialDelayMs,
    maxDelayMs,
    jitterRatio: ratioInRange(record.jitterRatio, 0.2),
  }
}

/**
 * 把一串来历不明的规则收敛成合法列表。
 *
 * 重复 id 会让前端的列表键冲突、Host 的重试计数串味，所以按出现顺序补后缀。
 * @param value 待收敛的值。
 * @param fallback 不是数组时返回的列表（存量配置或内置默认值）。
 * @returns 合法规则列表，长度不超过 `RETRY_MAX_RULES`。
 */
function normalizeRetryRules(value: unknown, fallback: readonly RetryRule[]): readonly RetryRule[] {
  if (!Array.isArray(value)) return fallback
  const rules: RetryRule[] = []
  const seen = new Set<string>()
  for (const [index, entry] of value.slice(0, RETRY_MAX_RULES).entries()) {
    const rule = sanitizeRetryRule(entry, index)
    let id = rule.id
    let suffix = 2
    while (seen.has(id)) {
      id = `${rule.id}-${suffix}`
      suffix += 1
    }
    seen.add(id)
    rules.push(id === rule.id ? rule : { ...rule, id })
  }
  return rules
}

/**
 * 把一份来历不明的配置收敛成合法配置。
 * @param value 待收敛的值（文件内容或请求体）。
 * @returns 逐字段校验后的配置；字段缺失时用内置默认值。
 */
function normalizeRetryPrefs(value: unknown): RetryPrefs {
  if (value === null || typeof value !== 'object') return DEFAULT_RETRY_PREFS
  const record = value as Record<string, unknown>
  return {
    enabled: booleanOr(record.enabled, DEFAULT_RETRY_PREFS.enabled),
    rules: normalizeRetryRules(record.rules, DEFAULT_RETRY_PREFS.rules),
  }
}

/**
 * 读取 Host 上保存的重试配置。
 * @returns `stored` 表示文件是否真的存在；`prefs` 是逐字段校验后的配置，
 *   文件缺失或损坏时是内置默认值（默认只拦并发限流）。
 */
function readRetryPrefs(): { stored: boolean; prefs: RetryPrefs } {
  let raw: string
  try {
    raw = readFileSync(retryPrefsFile(), 'utf8')
  } catch (_error) {
    return { stored: false, prefs: DEFAULT_RETRY_PREFS }
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return { stored: true, prefs: normalizeRetryPrefs(parsed) }
  } catch (_error) {
    return { stored: true, prefs: DEFAULT_RETRY_PREFS }
  }
}

/**
 * 保存重试配置。
 * @param prefs 已收敛的完整配置。
 * @returns 实际生效的配置（与入参相同）。
 * @throws 目录或文件无法写入时抛错（调用方会把它折成 JSON 错误）。
 */
function writeRetryPrefs(prefs: RetryPrefs): RetryPrefs {
  const file = retryPrefsFile()
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(prefs)}\n`, 'utf8')
  return prefs
}

/**
 * 把请求体合并进当前配置；`rules` 出现时整体替换，不出现时保留原列表。
 * @param current 当前配置。
 * @param body 请求体（字段类型未知）。
 * @returns 合并并收敛后的配置。
 */
function mergeRetryPrefs(current: RetryPrefs, body: Record<string, unknown>): RetryPrefs {
  return {
    enabled: booleanOr(body.enabled, current.enabled),
    rules: body.rules === undefined ? current.rules : normalizeRetryRules(body.rules, current.rules),
  }
}

/**
 * 判断一条规则是否命中一次失败。
 *
 * 匹配口径只有两条：失败码精确相等、文案不区分大小写包含；空值表示任意。
 * 这不是正则，所以用户输入不会带来回溯风险。
 * @param rule 规则。
 * @param failure 失败码与文案。
 * @returns 命中返回 true。
 */
function ruleMatches(rule: RetryRule, failure: { readonly code: string; readonly message: string }): boolean {
  if (!rule.enabled) return false
  if (rule.code !== '' && rule.code !== failure.code.toUpperCase()) return false
  if (rule.match === '') return true
  return failure.message.toLowerCase().includes(rule.match.toLowerCase())
}

/**
 * 算出第 `attempt` 次重试前要等多久。
 *
 * 提供方给了合法的 `Retry-After` 就听它的（封顶在规则的 `maxDelayMs`）；
 * 否则按 `initialDelayMs × 2^(attempt-1)` 指数退避，并加对称抖动：多个会话
 * 同时被限流时，抖动能把它们错开，不至于一起撞回去。
 * @param rule 命中的规则。
 * @param attempt 这是第几次重试（从 1 开始）。
 * @param providerRetryAfterMs 提供方给出的等待毫秒数（可缺省）。
 * @returns 等待毫秒数，落在 `[RETRY_MIN_DELAY_MS, rule.maxDelayMs]` 内。
 */
function retryDelayMs(rule: RetryRule, attempt: number, providerRetryAfterMs: number | undefined): number {
  if (
    providerRetryAfterMs !== undefined &&
    Number.isFinite(providerRetryAfterMs) &&
    providerRetryAfterMs > 0
  ) {
    return Math.min(Math.max(Math.round(providerRetryAfterMs), RETRY_MIN_DELAY_MS), rule.maxDelayMs)
  }
  const exponent = Math.min(Math.max(attempt - 1, 0), 20)
  const grown = Math.min(rule.initialDelayMs * 2 ** exponent, rule.maxDelayMs)
  const jitter = 1 - rule.jitterRatio + 2 * rule.jitterRatio * Math.random()
  return Math.min(Math.max(Math.round(grown * jitter), RETRY_MIN_DELAY_MS), rule.maxDelayMs)
}

/**
 * 可取消的等待。
 * @param delayMs 等待毫秒数。
 * @param signal 取消信号（用户中断本轮，或插件卸载）。
 * @returns 正常等完返回 true；被取消返回 false。
 */
function waitForRetry(delayMs: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve(true)
    }, delayMs)
    /** 取消时立刻收掉定时器，别让等待继续占着事件循环。 */
    function onAbort(): void {
      clearTimeout(timer)
      resolve(false)
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** 最近发生的重试（新的在前）；只在 Host 进程内存在，供设置页观察。 */
const recentRetries: RetryEventRecord[] = []

/**
 * 记一条重试记录，并裁掉超出上限的旧记录。
 * @param record 本次重试的事实。
 */
function recordRetry(record: RetryEventRecord): void {
  recentRetries.unshift(record)
  if (recentRetries.length > RETRY_EVENT_LIMIT) recentRetries.length = RETRY_EVENT_LIMIT
}

/** 一次挂载期内重试监听器需要的运行态。 */
interface RetryRuntime {
  /** 插件生命周期信号：卸载后不再接管任何失败。 */
  readonly lifetime: AbortSignal
  /** 「agent + 轮 + 步 + 规则」→ 已经重试过几次。 */
  readonly budget: Map<string, number>
}

/**
 * `agent/request-error` waterfall 的监听体：决定这次失败要不要等一会儿重跑。
 *
 * 顺序上是「先看总开关，再看第一条命中的规则，再看这条规则还剩几次额度」；
 * 任何一步不满足都把决定交回下游（`next()`），让 DSH 自己去结束这一轮。
 * 等待期间不写会话日志：失败与等待都不该进入模型可见内容。
 * @param payload 失败事实。
 * @param next 下游的决定（可能是 dsh-llm-retry 自己的策略）。
 * @param runtime 插件生命周期与重试计数。
 * @returns 接管时返回 `{ kind: 'retry' }`；放弃时返回下游结论或 `undefined`。
 */
async function recoverRequestError(
  payload: HostRequestErrorPayload,
  next: () => Promise<HostRequestErrorAction>,
  runtime: RetryRuntime,
): Promise<HostRequestErrorAction> {
  if (runtime.lifetime.aborted) return undefined
  const { prefs } = readRetryPrefs()
  if (!prefs.enabled) return next()
  const rule = prefs.rules.find((candidate) => ruleMatches(candidate, payload.failure))
  if (rule === undefined) return next()
  // 计数键带上轮与步：新一轮、下一步自然重新开始记额度，不需要事件驱动的清理。
  const key = `${payload.agent.id}\u0000${payload.turn}\u0000${payload.step}\u0000${rule.id}`
  const used = runtime.budget.get(key) ?? 0
  if (used >= rule.maxRetries) return next()
  if (runtime.budget.size >= RETRY_BUDGET_LIMIT) runtime.budget.clear()
  const attempt = used + 1
  runtime.budget.set(key, attempt)
  const delayMs = retryDelayMs(rule, attempt, payload.failure.providerRetryAfterMs)
  recordRetry({
    time: Date.now(),
    provider: payload.provider,
    code: payload.failure.code,
    message: payload.failure.message.slice(0, RETRY_MESSAGE_MAX),
    ruleId: rule.id,
    attempt,
    maxRetries: rule.maxRetries,
    delayMs,
  })
  const waited = await waitForRetry(delayMs, AbortSignal.any([payload.signal, runtime.lifetime]))
  return waited ? { kind: 'retry' } : undefined
}

/**
 * 处理 `/feature-hub/retry/prefs`：读取或保存重试规则。
 * @param req 已通过认证的请求。
 * @param res 响应对象。
 */
async function retryPrefsRoute(req: HostRequest, res: HostResponse): Promise<void> {
  try {
    if (req.method === 'GET') {
      const { stored, prefs } = readRetryPrefs()
      json(res, 200, { ok: true, stored, prefs })
      return
    }
    if (req.method !== 'POST') {
      json(res, 405, { ok: false, error: { code: 'method-not-allowed', message: 'use GET or POST' } })
      return
    }
    const body = await readJson(req)
    const saved = writeRetryPrefs(mergeRetryPrefs(readRetryPrefs().prefs, body))
    json(res, 200, { ok: true, stored: true, prefs: saved })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    json(res, 200, { ok: false, error: { code: 'retry-prefs-failed', message } })
  }
}

/**
 * 处理 `/feature-hub/retry/events`：读取或清空最近的重试记录。
 * @param req 已通过认证的请求。
 * @param res 响应对象。
 */
async function retryEventsRoute(req: HostRequest, res: HostResponse): Promise<void> {
  if (req.method === 'GET') {
    json(res, 200, { ok: true, events: recentRetries })
    return
  }
  if (req.method === 'POST') {
    recentRetries.length = 0
    json(res, 200, { ok: true, events: recentRetries })
    return
  }
  json(res, 405, { ok: false, error: { code: 'method-not-allowed', message: 'use GET or POST' } })
}

/**
 * 处理 `/feature-hub/retry/simulate`：用手写的失败试算哪条规则会命中。
 *
 * 设置页靠它验证规则写得对不对，不用真的等一次线上失败。试算不消耗重试额度，
 * 也不再写一条「最近触发」——它没有真的重试过。
 * @param req 已通过认证的请求。
 * @param res 响应对象。
 */
async function retrySimulateRoute(req: HostRequest, res: HostResponse): Promise<void> {
  if (req.method !== 'POST') {
    json(res, 405, { ok: false, error: { code: 'method-not-allowed', message: 'use POST' } })
    return
  }
  try {
    const body = await readJson(req)
    const failure = {
      code: textOr(body.code, '', RETRY_CODE_MAX).toUpperCase(),
      message: textOr(body.message, '', RETRY_MESSAGE_MAX),
    }
    const { prefs } = readRetryPrefs()
    const rule = prefs.enabled ? prefs.rules.find((candidate) => ruleMatches(candidate, failure)) : undefined
    const matched: RetrySimulation | null =
      rule === undefined
        ? null
        : { ruleId: rule.id, delayMs: retryDelayMs(rule, 1, undefined), maxRetries: rule.maxRetries }
    json(res, 200, { ok: true, matched })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    json(res, 200, { ok: false, error: { code: 'retry-simulate-failed', message } })
  }
}

/** Host 侧 `connection` 服务里本插件用到的那一小部分。 */
interface ConnectionFace {
  requestRejection?(request: {
    headers: Record<string, string | string[] | undefined>
  }): 401 | 403 | undefined
}

/**
 * 在指定目录里执行一条 git 命令。
 * @param cwd 绝对工作目录（作为 `git -C` 的目标）。
 * @param args `-C cwd` 之后的参数，按数组传递，不经过 shell。
 * @returns 去掉首尾空白的标准输出。
 */
async function git(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await runFile('git', ['-C', cwd, ...args], {
    timeout: GIT_TIMEOUT_MS,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  })
  return String(stdout)
}

/**
 * 校验调用方传来的目录参数。
 * @param value 待校验值。
 * @returns 校验通过的绝对路径。
 * @throws 路径缺失、不是绝对路径、不存在或不是目录时抛错。
 */
function directory(value: unknown): string {
  if (typeof value !== 'string' || value === '') throw new Error('cwd is required')
  if (!isAbsolute(value)) throw new Error('cwd must be an absolute path')
  const info = statSync(value)
  if (!info.isDirectory()) throw new Error('cwd is not a directory')
  return value
}

/**
 * 读取一个仓库的分支状态。
 * @param cwd 工作树内的绝对目录。
 * @returns `{ root, branch, detached, unborn, branches, dirty }`。
 * @throws 目录不在 git 工作树内时抛错。
 */
async function readState(cwd: string): Promise<RepoState> {
  const inside = (await git(cwd, ['rev-parse', '--is-inside-work-tree'])).trim()
  if (inside !== 'true') throw new Error('not a git work tree')
  const root = (await git(cwd, ['rev-parse', '--show-toplevel'])).trim()
  // 还没有任何提交的仓库是「未出生 HEAD」：`symbolic-ref` 仍能给出分支名，
  // 而 `rev-parse HEAD` 会直接失败，所以两条路径要分开走。
  let branch: string
  let unborn = false
  try {
    branch = (await git(cwd, ['symbolic-ref', '--short', 'HEAD'])).trim()
    unborn = await git(cwd, ['rev-parse', '--verify', 'HEAD']).then(
      () => false,
      () => true,
    )
  } catch (_error) {
    branch = (await git(cwd, ['rev-parse', '--short', 'HEAD'])).trim()
  }
  const listed = await git(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])
  const branches: string[] = listed
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
  const status = await git(cwd, ['status', '--porcelain'])
  const dirty = status.split('\n').filter((line) => line.trim() !== '').length
  // 首次提交前分支还没有 ref，`for-each-ref` 会是空的；把当前分支补进列表，
  // 否则全新仓库的分支面板就是一个空框。
  if (branch !== 'HEAD' && !branches.includes(branch)) branches.unshift(branch)
  return { root, branch, detached: branch === 'HEAD', unborn, branches, dirty }
}

/**
 * 以 JSON 形式回写一条响应。
 * @param res 响应对象。
 * @param status HTTP 状态码。
 * @param body 可序列化的响应体。
 */
function json(res: HostResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(text)),
  })
  res.end(text)
}

/**
 * 读取并解析 JSON 请求体（有大小上限）。
 * @param req 请求对象（异步可迭代）。
 * @returns 解析出的对象；空请求体返回空对象。
 * @throws 请求体超过 64 KiB 或不是 JSON 对象时抛错。
 */
async function readJson(req: HostRequest): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const bytes: Buffer = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk)
    size += bytes.length
    if (size > 64 * 1024) throw new Error('request body too large')
    chunks.push(bytes)
  }
  if (size === 0) return {}
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (parsed === null || typeof parsed !== 'object') throw new Error('body must be an object')
  return parsed as Record<string, unknown>
}

/**
 * 执行一次 git 操作并返回操作后的最新状态。
 * @param input 调用参数：目录、动作、分支名，创建时可选起点。
 * @returns 操作完成后的仓库状态。
 * @throws 目录非法、分支名非法或 git 命令失败时抛错（错误信息来自 git 原文）。
 */
async function applyAction(input: GitActionInput): Promise<RepoState> {
  const cwd = directory(input.cwd)
  const action = input.action === undefined ? 'read' : input.action
  if (action === 'read' || action === 'branches') return readState(cwd)
  const branch = typeof input.branch === 'string' ? input.branch.trim() : ''
  if (!BRANCH_NAME.test(branch)) throw new Error('invalid branch name')
  if (action === 'checkout') {
    await git(cwd, ['checkout', branch])
    return readState(cwd)
  }
  if (action === 'create') {
    const from = typeof input.from === 'string' && input.from !== '' ? input.from : ''
    // 默认从当前 HEAD 拉新分支；显式给起点时支持「从某个分支切出来」。
    await git(cwd, from === '' ? ['checkout', '-b', branch] : ['checkout', '-b', branch, from])
    return readState(cwd)
  }
  throw new Error(`unknown action: ${String(action)}`)
}

/**
 * 注册本插件的 Host 路由（git 与通知）。
 * @param ctx Host 上下文（需要 `webServer`，可能提供 `connection`）。
 */
export function apply(ctx: HostContext): void {
  const connection = ctx.get('connection') as ConnectionFace | undefined

  // 「失败重试」：监听模型请求失败，按规则等待后接管重跑。生命周期信号在插件
  // 卸载时 abort，正在等待的重试立刻放行，不留悬空定时器。
  const lifetime = new AbortController()
  const retryBudget = new Map<string, number>()
  ctx.effect(() => {
    const dispose = ctx.on('agent/request-error', (payload, next) =>
      recoverRequestError(payload, next, { lifetime: lifetime.signal, budget: retryBudget }),
    )
    return () => {
      dispose()
      lifetime.abort()
    }
  }, 'feature-hub:retry listener')

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: ROUTE_PREFIX,
        handler: async (req: HostRequest, res: HostResponse) => {
          // 与内置路由一致的准入检查：未认证的请求不允许到达 git。
          if (connection !== undefined && typeof connection.requestRejection === 'function') {
            const rejection = connection.requestRejection(req)
            if (rejection !== undefined) {
              json(res, rejection, {
                ok: false,
                error: { code: 'unauthorized', message: 'authentication required' },
              })
              return
            }
          }
          const url = new URL(req.url === undefined ? '/' : req.url, 'http://dsh.internal')
          if (url.pathname === `${ROUTE_PREFIX}/notify`) {
            await notifyRoute(req, res)
            return
          }
          if (url.pathname === `${ROUTE_PREFIX}/notify/prefs`) {
            await prefsRoute(req, res)
            return
          }
          if (url.pathname === `${ROUTE_PREFIX}/retry/prefs`) {
            await retryPrefsRoute(req, res)
            return
          }
          if (url.pathname === `${ROUTE_PREFIX}/retry/events`) {
            await retryEventsRoute(req, res)
            return
          }
          if (url.pathname === `${ROUTE_PREFIX}/retry/simulate`) {
            await retrySimulateRoute(req, res)
            return
          }
          if (url.pathname !== `${ROUTE_PREFIX}/git`) {
            json(res, 404, { ok: false, error: { code: 'not-found', message: 'unknown route' } })
            return
          }
          try {
            let input: GitActionInput
            if (req.method === 'POST') {
              const body = await readJson(req)
              input = {
                cwd: typeof body.cwd === 'string' ? body.cwd : '',
                action: typeof body.action === 'string' ? (body.action as GitActionInput['action']) : 'read',
                branch: typeof body.branch === 'string' ? body.branch : undefined,
                from: typeof body.from === 'string' ? body.from : undefined,
              }
            } else {
              input = {
                cwd: url.searchParams.get('cwd') ?? '',
                action: (url.searchParams.get('action') ?? 'read') as GitActionInput['action'],
                branch: url.searchParams.get('branch') ?? undefined,
              }
            }
            const state = await applyAction(input)
            json(res, 200, { ok: true, state })
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            json(res, 200, { ok: false, error: { code: 'git-failed', message } })
          }
        },
      }),
    'feature-hub:git route',
  )
}

/** Host 半边依赖的服务：只有 web 服务器；`connection` 通过 `ctx.get` 可选获取。 */
export const inject = ['webServer']
