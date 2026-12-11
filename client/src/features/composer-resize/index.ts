/**
 * 功能：拖动输入框上沿调整高度（`composer-resize`）。
 *
 * 解决的问题：会话里的输入框高度是宿主定的——内容少时贴着一行，最多长到 14 行
 * （336px）就在框内滚动，用户没有任何办法把写作区拉高一点。这里在输入框卡片
 * 正上方加一条把手，上下拖动即可把输入框拉到想要的高度（只改高度，宽度仍由
 * 宿主的列宽设置决定），高度记在 localStorage 里。
 *
 * 展示位置：`conversation.input.dock`（输入框卡片正上方的整行插槽），order 40
 * 意味着它排在 todo / goal / queue 之后，**紧贴输入框卡片**，
 * 看上去就是卡片自己的上沿。
 *
 * 怎么改高度（详见 `seat.ts` 的文件头）：宿主的座位声明
 * `--dsh-composer-text-max-height`，草稿本体是 `[data-composer-input]`。本功能
 * 只往座位上写一个高度变量与一个标记属性，样式表把「上限」和「下限」同时换成
 * 这个值，于是卡片高度就等于拖动值，内容超出时在框内滚动。
 *
 * 交互约定：
 *   - 拖动：指针捕获，上下移动 1px 变化 1px；Esc 取消并回到拖动前的状态；
 *   - 键盘：聚焦把手后 ↑/↓ 每次 24px、PageUp/PageDown 每次 96px、Home/End 到两端；
 *   - 双击：回到「自动高度」，即恢复宿主原本的随内容增长；
 *   - 只点一下不拖：什么都不改，不会把自动高度悄悄变成固定值。
 *
 * 边界：不读写会话数据、不发请求；只在卸载或关掉开关时把自己写在宿主座位上的
 * 变量与属性清干净。
 */

import {
  COMPOSER_HEIGHT_AUTO_BASE,
  COMPOSER_HEIGHT_MIN,
  clampComposerHeight,
  composerHeightMax,
} from './height'
import {
  readComposerResizePreferences,
  subscribeComposerResizePreferences,
  writeComposerResizePreferences,
  type ComposerResizePreferences,
} from './preferences'
import { applyComposerHeight, readComposerHeight, seatOf, setResizingCursor } from './seat'
import { en, zh } from './locale'
import { styles } from './styles'
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement,
} from 'react'

const { useEffect, useRef, useState } = React

/** 本功能的字典命名空间。 */
export const COMPOSER_RESIZE_NS = 'feature-hub.composer-resize'

/** 键盘调整的步长（px）。 */
const KEYBOARD_STEP = 24

/** PageUp/PageDown 的步长（px）。 */
const KEYBOARD_PAGE = 96

/** 指针位移小于这个值就当没拖：避免点一下就把「自动高度」锁死。 */
const DRAG_THRESHOLD = 2

/** 一次拖动过程中的临时状态。 */
interface DragState {
  /** 指针 id：只处理发起拖动的那个指针。 */
  readonly pointerId: number
  /** 按下时的视口 Y 坐标。 */
  readonly startY: number
  /** 按下时输入框的可见高度。 */
  readonly startHeight: number
  /** 当前高度。 */
  readonly height: number
  /** 是否真的拖动过（没拖过就不写偏好）。 */
  readonly moved: boolean
  /** 本次拖动操作的座位：拖动过程中座位若被替换，也只改原来那个。 */
  readonly seat: HTMLElement
}

/**
 * 取当前视口高度，供 `clampComposerHeight` 计算上限。
 * @returns 视口高度（px）；没有 `window` 时返回 undefined（由纯函数兜底）。
 */
function viewportHeight(): number | undefined {
  return typeof window === 'undefined' ? undefined : window.innerHeight
}

/**
 * 输入框高度把手。
 * @param props 插槽标准 props：本功能字典（`t`）。
 * @returns 一行把手；功能关闭时不渲染（返回 null）。
 */
export function ComposerResizeHandle(props: ComposerDockProps): ReactElement | null {
  const { t } = props
  const [prefs, setPrefs] = useState<ComposerResizePreferences>(readComposerResizePreferences)
  const [drag, setDrag] = useState<DragState | null>(null)
  const [focused, setFocused] = useState(false)
  const gripRef = useRef<HTMLButtonElement | null>(null)
  // 事件回调里要读最新状态，但又不想每次渲染都重建监听：用 ref 与 state 并行。
  const dragRef = useRef<DragState | null>(null)

  // 设置页改动即时生效：把手与设置面板读同一份偏好。
  useEffect(() => subscribeComposerResizePreferences(() => setPrefs(readComposerResizePreferences())), [])

  // 把偏好落到当前输入框座位上。关掉开关或回到自动高度时清掉自己的痕迹，
  // 让输入框完全回到宿主默认行为。窗口尺寸变化时重新应用一次：上限跟着视口走，
  // 缩窗口后一条旧的高估值必须立刻收敛。
  useEffect(() => {
    const grip = gripRef.current
    if (grip === null) return
    const seat = seatOf(grip)
    if (seat === null) return
    const apply = (): void => {
      applyComposerHeight(seat, prefs.enabled ? prefs.height : null)
    }
    apply()
    window.addEventListener('resize', apply)
    return () => {
      window.removeEventListener('resize', apply)
      applyComposerHeight(seat, null)
    }
  }, [prefs.enabled, prefs.height])

  // 拖动期间按 Esc 取消：指针可能已经离开窗口，键盘是唯一的退路。
  useEffect(() => {
    if (drag === null) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      cancelDrag()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [drag])

  // 卸载兜底：拖动到一半切会话（插槽随会话重挂）时，不能把全局的上下箭头光标
  // 和半截拖动状态留在页面上。
  useEffect(
    () => () => {
      if (dragRef.current === null) return
      dragRef.current = null
      setResizingCursor(false)
    },
    [],
  )

  /**
   * 结束拖动但回到拖动前的状态（Esc / pointercancel）。
   */
  function cancelDrag(): void {
    const state = dragRef.current
    if (state === null) return
    dragRef.current = null
    setDrag(null)
    setResizingCursor(false)
    const grip = gripRef.current
    if (grip !== null) {
      try {
        grip.releasePointerCapture(state.pointerId)
      } catch (_error) {
        // 指针已经释放时 release 会抛；这里没有补救动作。
      }
    }
    applyComposerHeight(state.seat, readComposerResizePreferences().height)
  }

  /**
   * 把一次拖动结果落盘，或按取消处理。
   * @param event 触发结束的指针事件。
   * @param commit 是否提交（false 表示回滚到拖动前）。
   */
  function finishDrag(event: ReactPointerEvent<HTMLButtonElement>, commit: boolean): void {
    const state = dragRef.current
    if (state === null) return
    dragRef.current = null
    setDrag(null)
    setResizingCursor(false)
    try {
      event.currentTarget.releasePointerCapture(state.pointerId)
    } catch (_error) {
      // 指针已经释放时 release 会抛；这里没有补救动作。
    }
    if (!state.moved) return
    if (commit) {
      // 重新读一次偏好再合并：拖动期间设置页可能刚改过开关。
      writeComposerResizePreferences({ ...readComposerResizePreferences(), height: state.height })
      return
    }
    applyComposerHeight(state.seat, readComposerResizePreferences().height)
  }

  /**
   * 按下把手：记录起点并捕获指针，此时**不改高度**（点一下不应该锁死自动高度）。
   * @param event 指针按下事件。
   */
  function beginDrag(event: ReactPointerEvent<HTMLButtonElement>): void {
    if (!prefs.enabled) return
    const seat = seatOf(event.currentTarget)
    if (seat === null) return
    event.preventDefault()
    const startHeight = readComposerHeight(seat)
    const state: DragState = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight,
      height: startHeight,
      moved: false,
      seat,
    }
    dragRef.current = state
    setDrag(state)
    setResizingCursor(true)
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch (_error) {
      // 不支持指针捕获时退化成普通拖动：事件仍会从按钮上冒泡。
    }
  }

  /**
   * 拖动中：按「起点高度 + 指针上移量」算出新高度并立即应用到输入框。
   * @param event 指针移动事件。
   */
  function moveDrag(event: ReactPointerEvent<HTMLButtonElement>): void {
    const state = dragRef.current
    if (state === null || event.pointerId !== state.pointerId) return
    const delta = state.startY - event.clientY
    if (!state.moved && Math.abs(delta) < DRAG_THRESHOLD) return
    const next = clampComposerHeight(state.startHeight + delta, viewportHeight())
    if (next === state.height && state.moved) return
    const updated: DragState = { ...state, height: next, moved: true }
    dragRef.current = updated
    setDrag(updated)
    applyComposerHeight(state.seat, next)
  }

  /**
   * 用键盘调整高度：以当前可见高度为基准，改完立即生效并落盘。
   * @param target 目标高度（px，未夹紧）。
   */
  function setHeightFromKeyboard(target: number): void {
    const grip = gripRef.current
    if (grip === null) return
    const seat = seatOf(grip)
    if (seat === null) return
    const next = clampComposerHeight(target, viewportHeight())
    applyComposerHeight(seat, next)
    writeComposerResizePreferences({ ...readComposerResizePreferences(), height: next })
  }

  /**
   * 键盘交互：上下箭头 / PageUp / PageDown / Home / End 调整高度。
   * @param event 键盘事件。
   */
  function onGripKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>): void {
    const grip = gripRef.current
    const seat = grip === null ? null : seatOf(grip)
    if (seat === null) return
    const base = readComposerHeight(seat)
    const max = composerHeightMax(viewportHeight())
    if (event.key === 'ArrowUp') setHeightFromKeyboard(base + KEYBOARD_STEP)
    else if (event.key === 'ArrowDown') setHeightFromKeyboard(base - KEYBOARD_STEP)
    else if (event.key === 'PageUp') setHeightFromKeyboard(base + KEYBOARD_PAGE)
    else if (event.key === 'PageDown') setHeightFromKeyboard(base - KEYBOARD_PAGE)
    else if (event.key === 'Home') setHeightFromKeyboard(COMPOSER_HEIGHT_MIN)
    else if (event.key === 'End') setHeightFromKeyboard(max)
    else return
    event.preventDefault()
  }

  /**
   * 双击把手：回到自动高度（宿主原本的随内容增长）。
   */
  function resetHeight(): void {
    const grip = gripRef.current
    if (grip === null) return
    const seat = seatOf(grip)
    if (seat === null) return
    applyComposerHeight(seat, null)
    writeComposerResizePreferences({ ...readComposerResizePreferences(), height: null })
  }

  if (!prefs.enabled) return null

  // 鼠标拖动时显示正在拖的值，键盘聚焦时显示当前生效值；平时不占视觉重量。
  const effective = drag === null ? prefs.height : drag.height
  const readout =
    effective === null ? t('handle.readoutAuto') : t('handle.readout', { px: String(effective) })
  const max = composerHeightMax(viewportHeight())

  return h(
    'div',
    { className: 'fh-cr' },
    h(
      'button',
      {
        ref: gripRef,
        type: 'button',
        className: 'fh-cr-grip',
        role: 'separator',
        'aria-orientation': 'horizontal',
        'aria-label': t('handle.aria'),
        'aria-valuemin': COMPOSER_HEIGHT_MIN,
        'aria-valuemax': max,
        'aria-valuenow': clampComposerHeight(effective ?? COMPOSER_HEIGHT_AUTO_BASE, viewportHeight()),
        'aria-valuetext': readout,
        title: t('handle.title'),
        'data-active': drag !== null || focused ? 'true' : 'false',
        onPointerDown: beginDrag,
        onPointerMove: moveDrag,
        onPointerUp: (event: ReactPointerEvent<HTMLButtonElement>) => {
          finishDrag(event, true)
        },
        onPointerCancel: (event: ReactPointerEvent<HTMLButtonElement>) => {
          finishDrag(event, false)
        },
        onDoubleClick: resetHeight,
        onKeyDown: onGripKeyDown,
        onFocus: () => {
          setFocused(true)
        },
        onBlur: () => {
          setFocused(false)
        },
      },
      h('span', { className: 'fh-cr-bar', 'aria-hidden': true }),
      drag === null && !focused ? null : h('span', { className: 'fh-cr-readout' }, readout),
    ),
  )
}

/** 供 `main.ts` 的 DOCKS 清单登记的输入框上方插槽描述。 */
export const composerResizeFeature = {
  id: 'composer-resize',
  order: 40,
  locale: { ns: COMPOSER_RESIZE_NS, dicts: { zh, en } },
  styles,
  component: ComposerResizeHandle,
}
