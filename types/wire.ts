/**
 * 两半边共享的线上数据结构。
 *
 * Host 路由与 Client 胶囊必须对同一组字段达成一致，所以只保留一份声明：
 * 改字段名时是类型检查报错，而不是运行时界面坏掉。纯类型文件，不会被编译进
 * 任何一个运行时产物。
 */

/** 一个仓库的分支状态（Host 读出来、Client 显示）。 */
export interface RepoState {
  /** 工作树根目录。 */
  readonly root: string
  /** 当前分支名；游离 HEAD 时为 `HEAD`。 */
  readonly branch: string
  /** 是否处于游离 HEAD。 */
  readonly detached: boolean
  /** 是否还没有任何提交（此时分支尚未成为 ref）。 */
  readonly unborn: boolean
  /** 本地分支名列表（未出生时会包含当前分支）。 */
  readonly branches: readonly string[]
  /** 未提交改动的文件数。 */
  readonly dirty: number
}

/** `/feature-hub/git` 的响应外壳。 */
export interface GitPayload {
  /** 是否成功。 */
  readonly ok: boolean
  /** 成功时的最新状态。 */
  readonly state?: RepoState
  /** 失败时的错误码与可直接展示的原文。 */
  readonly error?: { readonly code: string; readonly message: string }
}

/** 任务提醒的全部偏好；Host 是这份数据的唯一真相，客户端只做缓存。 */
export interface NotifyPrefs {
  /** 总开关；关闭后任何客户端都不许再弹提醒。 */
  readonly enabled: boolean
  /** 任务完成时提醒。 */
  readonly completed: boolean
  /** 任务失败时提醒。 */
  readonly failed: boolean
  /** 等待用户确认或回答时提醒。 */
  readonly asked: boolean
  /** 使用 Windows 系统通知；关闭时只留窗口内提醒。 */
  readonly system: boolean
}

/** `/feature-hub/notify` 的请求体。 */
export interface NotifyInput {
  /** 通知标题（Host 会裁剪到 120 字）。 */
  readonly title: string
  /** 通知正文（Host 会裁剪到 300 字）。 */
  readonly body?: string
  /** 同一事件的分组标识；Host 用它合并多个客户端对同一事件的重复投递。 */
  readonly tag?: string
}

/** `/feature-hub/notify` 的响应外壳。 */
export interface NotifyPayload {
  /** 是否成功处理请求。 */
  readonly ok: boolean
  /** 是否成功交给 Windows 通知平台。 */
  readonly shown?: boolean
  /** 被偏好拦下（总开关关了）：调用方不应再退到窗口内提醒。 */
  readonly blocked?: boolean
  /** 命中去重窗口：同样的 tag 刚刚弹过。 */
  readonly duplicate?: boolean
  /** 失败时的错误码与可直接展示的原文。 */
  readonly error?: { readonly code: string; readonly message: string }
}

/** `/feature-hub/notify/prefs` 的响应外壳（GET 与 POST 共用）。 */
export interface NotifyPrefsPayload {
  /** 是否成功处理请求。 */
  readonly ok: boolean
  /** Host 上是否已经有一份存下来的偏好；false 表示调用方可以把自己那份推上来做初始值。 */
  readonly stored?: boolean
  /** 当前生效的偏好。 */
  readonly prefs?: NotifyPrefs
  /** 失败时的错误码与可直接展示的原文。 */
  readonly error?: { readonly code: string; readonly message: string }
}

/**
 * 一条「失败重试」规则。
 *
 * 匹配口径只有两条，且都是「空值 = 任意」：失败码精确相等、错误文案
 * 不区分大小写的包含匹配。没有正则表达式——用户写错一个括号不该让整条
 * 重试链路静默失效。
 */
export interface RetryRule {
  /** 规则 id（Host 用来在一步之内累计重试次数，也用作前端列表键）。 */
  readonly id: string
  /** 规则自身开关；关闭后这条规则不参与匹配。 */
  readonly enabled: boolean
  /** 失败码，例如 `PI_AI_ERROR`；空串表示任意码。 */
  readonly code: string
  /** 错误文案的包含匹配子串（不区分大小写）；空串表示任意文案。 */
  readonly match: string
  /** 同一步骤最多重试几次；0 表示不重试。 */
  readonly maxRetries: number
  /** 第一次重试前的等待毫秒数；之后按次数翻倍。 */
  readonly initialDelayMs: number
  /** 单次等待的封顶毫秒数。 */
  readonly maxDelayMs: number
  /** 退避抖动的对称比例（0–1）；抖动让多个会话不会同时撞回限流。 */
  readonly jitterRatio: number
}

/** 「失败重试」的全部偏好；Host 是唯一真相，客户端只读写 Host 上的这一份。 */
export interface RetryPrefs {
  /** 总开关；关闭后恢复 DSH 原本的「本轮失败」行为。 */
  readonly enabled: boolean
  /** 按顺序匹配的规则；第一条命中的规则生效。 */
  readonly rules: readonly RetryRule[]
}

/** 一次真实发生的重试（Host 内存里的最近记录，供设置页观察）。 */
export interface RetryEventRecord {
  /** 记录时间（毫秒时间戳）。 */
  readonly time: number
  /** 提供方路由名，例如 `gs`。 */
  readonly provider: string
  /** 失败码。 */
  readonly code: string
  /** 失败文案（Host 已裁剪）。 */
  readonly message: string
  /** 命中的规则 id。 */
  readonly ruleId: string
  /** 这是同一步骤的第几次重试（从 1 开始）。 */
  readonly attempt: number
  /** 该规则允许的最大重试次数。 */
  readonly maxRetries: number
  /** 本次实际等待的毫秒数。 */
  readonly delayMs: number
}

/** `/feature-hub/retry/simulate` 的请求体：手写一份失败，看哪条规则会命中。 */
export interface RetrySimulateInput {
  /** 失败码。 */
  readonly code: string
  /** 错误文案。 */
  readonly message: string
}

/** 试算命中结果：命中的规则与它第一次重试前会等待多久。 */
export interface RetrySimulation {
  /** 命中的规则 id。 */
  readonly ruleId: string
  /** 第一次重试前的等待毫秒数。 */
  readonly delayMs: number
  /** 该规则允许的最大重试次数。 */
  readonly maxRetries: number
}

/** `/feature-hub/retry/prefs` 的响应外壳（GET 与 POST 共用）。 */
export interface RetryPrefsPayload {
  /** 是否成功处理请求。 */
  readonly ok: boolean
  /** Host 上是否已经存过一份配置；false 表示返回的是内置默认值。 */
  readonly stored?: boolean
  /** 当前生效的配置。 */
  readonly prefs?: RetryPrefs
  /** 失败时的错误码与可直接展示的原文。 */
  readonly error?: { readonly code: string; readonly message: string }
}

/** `/feature-hub/retry/events` 的响应外壳。 */
export interface RetryEventsPayload {
  /** 是否成功处理请求。 */
  readonly ok: boolean
  /** 最近的触发记录（新的在前）。 */
  readonly events?: readonly RetryEventRecord[]
  /** 失败时的错误码与可直接展示的原文。 */
  readonly error?: { readonly code: string; readonly message: string }
}

/** `/feature-hub/retry/simulate` 的响应外壳。 */
export interface RetrySimulatePayload {
  /** 是否成功处理请求。 */
  readonly ok: boolean
  /** 命中的规则；`null` 表示没有规则命中这次失败。 */
  readonly matched?: RetrySimulation | null
  /** 失败时的错误码与可直接展示的原文。 */
  readonly error?: { readonly code: string; readonly message: string }
}

/** 会改动仓库的请求体。 */
export interface GitActionInput {
  /** 绝对工作目录。 */
  readonly cwd: string
  /** 动作：读取、切换、创建；缺省为读取。 */
  readonly action?: 'read' | 'branches' | 'checkout' | 'create'
  /** 目标分支名（切换或创建时必填）。 */
  readonly branch?: string
  /** 创建分支时的起点（缺省从当前 HEAD 拉出）。 */
  readonly from?: string
}
