/**
 * 「输入框高度」的偏好：是否显示拖动把手、固定高度是多少。
 *
 * 只属于本功能：把手与它自己的设置面板读同一份值，所以放在功能目录里。
 * 默认**关闭**：这是一个会改变输入框行为的开关，用户明确打开后才出现把手。
 * `height` 用 `null` 表示「自动」——即由宿主决定（内容少时一行，内容多时向上
 * 长到上限）。`null` 与某个具体 px 是两种模式，不能合并成一个数字。
 *
 * 存储失败（隐私模式、localStorage 被禁用）只影响记忆，不影响本次会话内生效；
 * 读取时逐字段校验，坏值回退默认值，避免一条脏数据把输入框卡在奇怪的高度。
 */

/** 把手的全部偏好。 */
export interface ComposerResizePreferences {
  /** 总开关：关掉后把手不渲染，输入框回到宿主默认行为。 */
  readonly enabled: boolean
  /** 固定高度（px）；`null` 表示自动（随内容增长）。 */
  readonly height: number | null
}

/** 默认关闭、自动高度。 */
export const DEFAULT_COMPOSER_RESIZE_PREFERENCES: ComposerResizePreferences = {
  enabled: false,
  height: null,
}

/** 偏好所在的 localStorage 键。 */
const STORAGE_KEY = 'dsh-feature-hub.composer-resize'

/** 偏好变化订阅者（把手与设置面板各订阅一份）。 */
const listeners = new Set<() => void>()

/**
 * 把一个候选值收敛成布尔；不是布尔时用默认值。
 * @param value 存储里读到的原始值。
 * @param fallback 默认值。
 * @returns 布尔值。
 */
function booleanOf(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * 把一个候选值收敛成「正整数 px 或 null」。
 *
 * 只在类型层面收敛，不夹进合法区间：区间随视口变化，真正的夹紧在应用高度时做
 * （`clampComposerHeight`），否则关掉应用再打开时存下的值会被改小。
 * @param value 存储里读到的原始值。
 * @returns 正数或 null（自动）。
 */
function heightOf(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  return Math.round(value)
}

/**
 * 读取本功能的偏好。
 * @returns 合法偏好；未设置、解析失败或字段缺失时对应字段回退默认值。
 */
export function readComposerResizePreferences(): ComposerResizePreferences {
  let parsed: unknown
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === null || raw === '') return DEFAULT_COMPOSER_RESIZE_PREFERENCES
    parsed = JSON.parse(raw)
  } catch (_error) {
    return DEFAULT_COMPOSER_RESIZE_PREFERENCES
  }
  if (parsed === null || typeof parsed !== 'object') return DEFAULT_COMPOSER_RESIZE_PREFERENCES
  const record = parsed as Record<string, unknown>
  const defaults = DEFAULT_COMPOSER_RESIZE_PREFERENCES
  return {
    enabled: booleanOf(record.enabled, defaults.enabled),
    height: heightOf(record.height),
  }
}

/**
 * 保存偏好并通知订阅者。
 * @param preferences 完整偏好；调用方负责合并出完整对象。
 * @returns 实际写入的偏好（与入参相同，调用方可直接作为新状态）。
 */
export function writeComposerResizePreferences(
  preferences: ComposerResizePreferences,
): ComposerResizePreferences {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences))
  } catch (_error) {
    // 存储被禁用只影响持久化，不影响本次生效。
  }
  for (const listener of listeners) listener()
  return preferences
}

/**
 * 清除用户覆盖值，回到默认（关闭、自动高度）。
 * @returns 默认偏好。
 */
export function resetComposerResizePreferences(): ComposerResizePreferences {
  try {
    window.localStorage.removeItem(STORAGE_KEY)
  } catch (_error) {
    // 没有可清除的值时什么也不做。
  }
  for (const listener of listeners) listener()
  return DEFAULT_COMPOSER_RESIZE_PREFERENCES
}

/**
 * 订阅偏好变化。
 * @param listener 每次写入或重置后调用。
 * @returns 取消订阅。
 */
export function subscribeComposerResizePreferences(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
