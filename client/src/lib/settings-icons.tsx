/**
 * 「功能集」设置页各卡片用的小图标。
 *
 * 统一 24 网格、1.8 描边、圆头圆角（与侧边栏的 Lucide 形制一致），颜色走
 * `currentColor`——卡片上的 `data-tone` 会把 `--fh-set-accent` 设成对应国风色，
 * 图标因此自动带上颜色，不需要每个图标单独传色值。
 *
 * 边界：纯展示 SVG，不读数据、不带状态；只有设置页壳与各功能的设置面板引用。
 */

import type { ReactElement, ReactNode } from 'react'

/** 图标公共入参。 */
export interface SettingsIconProps {
  /** 边长（像素）；缺省 16。 */
  readonly size?: number
}

/** 描边图标的公共外壳。 */
function Glyph(props: SettingsIconProps & { readonly children: ReactNode }): ReactElement {
  const size = props.size ?? 16
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden
      focusable={false}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {props.children}
    </svg>
  )
}

/** 时钟：最近任务。 */
export function SettingsClockIcon(props: SettingsIconProps): ReactElement {
  return (
    <Glyph {...props}>
      <circle cx={12} cy={12} r={8.4} />
      <path d="M12 7.4v5l3.2 1.9" />
      <path d="M12 3.6v1.2M20.4 12h-1.2M12 20.4v-1.2M3.6 12h1.2" opacity={0.55} />
    </Glyph>
  )
}

/** 相向箭头夹住中线：压缩上下文。 */
export function SettingsCompressIcon(props: SettingsIconProps): ReactElement {
  return (
    <Glyph {...props}>
      <path d="M10.4 12H3.6" />
      <path d="m6.4 8.8-3.2 3.2 3.2 3.2" />
      <path d="M13.6 12h6.8" />
      <path d="m17.6 8.8 3.2 3.2-3.2 3.2" />
      <path d="M12 4.6v3.2M12 16.2v3.2" opacity={0.55} />
    </Glyph>
  )
}

/** 铃铛：任务提醒。 */
export function SettingsBellIcon(props: SettingsIconProps): ReactElement {
  return (
    <Glyph {...props}>
      <path d="M6.4 10.2a5.6 5.6 0 0 1 11.2 0c0 3.4 1.2 4.8 1.8 5.5.4.4.1 1.1-.4 1.1H5c-.5 0-.8-.7-.4-1.1.6-.7 1.8-2.1 1.8-5.5Z" />
      <path d="M10.2 20.1a2 2 0 0 0 3.6 0" />
      <path d="M12 3.2v1" opacity={0.55} />
    </Glyph>
  )
}

/** 首尾相接的双箭头：失败重试。 */
export function SettingsLoopIcon(props: SettingsIconProps): ReactElement {
  return (
    <Glyph {...props}>
      <path d="M19.6 9.4A7.8 7.8 0 0 0 5.4 8" />
      <path d="M19.6 4.4v5h-5" />
      <path d="M4.4 14.6A7.8 7.8 0 0 0 18.6 16" />
      <path d="M4.4 19.6v-5h5" />
    </Glyph>
  )
}

/** 上下双向箭头夹住一条横线：拖动调整输入框高度。 */
export function SettingsResizeIcon(props: SettingsIconProps): ReactElement {
  return (
    <Glyph {...props}>
      <path d="M12 3.2v5.2M9.4 5.8 12 3.2l2.6 2.6" />
      <path d="M4.6 12h14.8" />
      <path d="M12 20.8v-5.2M9.4 18.2 12 20.8l2.6-2.6" />
    </Glyph>
  )
}
