/**
 * 「输入框高度」的纯计算：合法区间、夹紧、以及拖动时的高度换算。
 *
 * 为什么单独一个文件：这些规则是功能里唯一"错了会让人用废"的部分（下限太低
 * 会把一行文字挤没、上限太高会把会话正文顶掉），把它们写成不碰 DOM 的纯函数，
 * `pnpm run verify` 就能在 Node 里把边界全部跑一遍，不必开浏览器。
 *
 * 边界：不读偏好、不写 localStorage、不碰 DOM；调用方把视口高度与候选值交进来。
 */

/** 输入框文本区的最小高度（px）：与宿主停靠态的一行下限（36px）一致。 */
export const COMPOSER_HEIGHT_MIN = 36

/** 设置页在「自动高度」时给步进器的起始数字（px）：宿主默认的文本区上限（14 行）。 */
export const COMPOSER_HEIGHT_AUTO_BASE = 336

/** 高度上限占视口高度的比例：再高就把会话正文挤没了。 */
const VIEWPORT_RATIO = 0.7

/** 视口高度不可用时的兜底值（px）；只在没有 `window` 的环境（自检）里用到。 */
const FALLBACK_VIEWPORT = 800

/** 上限的绝对下限（px）：极矮窗口里也留出一点可拖空间，否则滑杆全程贴在最小值上。 */
const MAX_FLOOR = 240

/**
 * 计算当前视口允许的最大高度。
 * @param viewportHeight 视口高度（px）；缺省或非法时用 800 兜底。
 * @returns 上限（px，整数），永远不小于 {@link COMPOSER_HEIGHT_MIN}。
 */
export function composerHeightMax(viewportHeight?: number): number {
  const base =
    typeof viewportHeight === 'number' && Number.isFinite(viewportHeight) && viewportHeight > 0
      ? viewportHeight
      : FALLBACK_VIEWPORT
  const ratio = Math.round(base * VIEWPORT_RATIO)
  return Math.max(COMPOSER_HEIGHT_MIN, MAX_FLOOR, ratio)
}

/**
 * 把候选高度夹进合法区间并取整。
 *
 * 非数字（NaN / Infinity / undefined）一律按最小值处理：宁可给一行，也不要写出
 * `min-height: NaNpx` 这种让宿主样式整条失效的值。
 * @param value 候选高度（px）。
 * @param viewportHeight 视口高度（px）；缺省时按兜底视口算上限。
 * @returns `[COMPOSER_HEIGHT_MIN, composerHeightMax()]` 内的整数。
 */
export function clampComposerHeight(value: number, viewportHeight?: number): number {
  if (!Number.isFinite(value)) return COMPOSER_HEIGHT_MIN
  const max = composerHeightMax(viewportHeight)
  return Math.min(max, Math.max(COMPOSER_HEIGHT_MIN, Math.round(value)))
}
