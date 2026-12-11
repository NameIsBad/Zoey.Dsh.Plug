/**
 * 把「高度」落到宿主输入框上的那层胶水：找座位、写变量、量当前高度、拖动期间换光标。
 *
 * 为什么能这样做（都是读宿主源码确认过的，见下方注释）：
 *   - 宿主的输入框座位 `[data-composer-seat]` 上声明了
 *     `--dsh-composer-text-max-height: 336px`（14 行），草稿滚动区
 *     （`.scroll`）用 `max-height: var(--dsh-composer-text-max-height)` 消费它；
 *   - 草稿本体是 `[data-composer-input]` 的 contenteditable，`min-height` 由
 *     它自己的 class 声明（停靠态 36px、hero 态 52px）。
 *
 * 所以本功能只需要两件事：在座位上把那个变量改成用户要的高度，并用一条带更高
 * 特异性的规则把草稿本体的 `min-height` 也改成同一个值——于是"上限 = 下限 =
 * 拖动值"，输入框卡片高度就等于拖动值，内容超出时在框内滚动。
 *
 * 两个属性都是宿主的稳定钩子（不是 CSS module 的哈希类名），DSH 升级时只要它们
 * 还在，本功能就不受影响；`scripts/verify-client.mjs` 会检查产物里仍然用它们。
 *
 * 边界：只动这一个座位上的一个自定义属性 + 一个标记属性，**不读也不改宿主的
 * DOM 结构**；卸载/关闭时把痕迹全部清掉，输入框回到宿主默认行为。
 */

import { COMPOSER_HEIGHT_AUTO_BASE, clampComposerHeight } from './height'

/** 宿主的输入框座位（`ConversationRoot` 里的 `.composerSeat`）。 */
const SEAT_SELECTOR = '[data-composer-seat]'

/** 宿主的草稿编辑区（contenteditable）。 */
const INPUT_SELECTOR = '[data-composer-input]'

/** 宿主用来给草稿滚动区封顶的自定义属性。 */
const HOST_CAP_VARIABLE = '--dsh-composer-text-max-height'

/** 本功能写在座位上的高度变量（由 styles.ts 的规则消费）。 */
const HEIGHT_VARIABLE = '--fh-composer-height'

/** 本功能写在座位上的标记属性：有这个属性才代表「用户设了固定高度」。 */
const HEIGHT_ATTRIBUTE = 'data-fh-composer-height'

/** 拖动期间挂在 `<html>` 上的标记：让整个页面保持上下拖动光标。 */
const RESIZING_ATTRIBUTE = 'data-fh-composer-resizing'

/**
 * 从一个 DOM 节点向上找输入框座位。
 * @param element 起点（通常是把手按钮）。
 * @returns 座位元素；不在输入框里时为 null。
 */
export function seatOf(element: Element | null): HTMLElement | null {
  if (element === null) return null
  const seat = element.closest(SEAT_SELECTOR)
  return seat instanceof HTMLElement ? seat : null
}

/**
 * 读取座位当前生效的文本区上限（宿主或本功能设的）。
 * @param seat 输入框座位。
 * @returns 上限（px）；变量缺失或非法时退回宿主的 14 行默认值。
 */
function readComposerCap(seat: HTMLElement): number {
  const raw = getComputedStyle(seat).getPropertyValue(HOST_CAP_VARIABLE)
  const parsed = Number.parseFloat(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : COMPOSER_HEIGHT_AUTO_BASE
}

/**
 * 量出输入框**当前看得见的高度**。
 *
 * 不能直接量 contenteditable：它是随内容长高的那块，内容超出上限时它的矩形比
 * 滚动区高得多。先找包住它的滚动区（`overflow-y` 为 auto/scroll 的祖先，宿主的
 * `.scroll`），它的 `clientHeight` 就是可见高度；找不到再退回「内容高度与上限取小」。
 * @param seat 输入框座位。
 * @returns 可见高度（px，整数）。
 */
export function readComposerHeight(seat: HTMLElement): number {
  const input = seat.querySelector<HTMLElement>(INPUT_SELECTOR)
  const cap = readComposerCap(seat)
  if (input === null) return Math.round(cap)
  // 宿主的草稿滚动区就在座位里：优先用它，别去猜 class 名。
  let node: HTMLElement | null = input.parentElement
  while (node !== null && node !== seat) {
    const overflow = getComputedStyle(node).overflowY
    if (overflow === 'auto' || overflow === 'scroll') {
      const visible = node.clientHeight
      if (visible > 0) return Math.round(visible)
      break
    }
    node = node.parentElement
  }
  const measured = input.getBoundingClientRect().height
  if (!(measured > 0)) return Math.round(cap)
  return Math.round(Math.min(measured, cap))
}

/**
 * 把高度写到座位上；`null` 表示回到自动高度。
 *
 * 写入的是「变量 + 标记属性」两个东西：只写变量没有标记时规则不生效，所以两者
 * 必须同进同退，否则会留下一条改了却没应用的变量，让后续调试看起来自相矛盾。
 *
 * 写之前再夹一次区间：存下的值可能是窗口还很大时定的，窗口缩小后它必须跟着收敛，
 * 否则一条 700px 的旧偏好会把小窗口里的正文挤没。
 * @param seat 输入框座位。
 * @param height 固定高度（px）；`null` 清除本功能的全部痕迹。
 */
export function applyComposerHeight(seat: HTMLElement, height: number | null): void {
  if (height === null) {
    seat.removeAttribute(HEIGHT_ATTRIBUTE)
    seat.style.removeProperty(HEIGHT_VARIABLE)
    return
  }
  const next = clampComposerHeight(height, typeof window === 'undefined' ? undefined : window.innerHeight)
  seat.setAttribute(HEIGHT_ATTRIBUTE, '')
  seat.style.setProperty(HEIGHT_VARIABLE, `${next}px`)
}

/**
 * 拖动期间把全局光标切成上下箭头。
 *
 * 指针捕获之后，光标仍由指针下的元素决定：不这样做，指针一离开把手那 14px
 * 条带，光标就会在文本光标与箭头之间乱跳。
 * @param active 是否处于拖动中。
 */
export function setResizingCursor(active: boolean): void {
  const root = document.documentElement
  if (active) root.setAttribute(RESIZING_ATTRIBUTE, '')
  else root.removeAttribute(RESIZING_ATTRIBUTE)
}
