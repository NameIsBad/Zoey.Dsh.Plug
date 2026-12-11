/**
 * 「输入框高度」的中英文字典。
 *
 * 键名与组件里的 `t(...)` 一一对应；两份字典必须同时加键，漏键会让界面显示原始 key。
 */

/** 中文文案。 */
export const zh = {
  'settings.title': '输入框高度',
  'settings.description':
    '开启后输入框正上方多出一条把手，上下拖动就能把输入框拉高或压低（只改高度，不改宽度）。高度会记住；双击把手回到「随内容增长」。',
  'settings.enabled': '允许拖动调整输入框高度',
  'settings.enabledHint': '关闭后把手消失，输入框回到宿主默认的「随内容增长，最多 14 行」。',
  'group.height': '高度',
  'settings.current': '当前高度',
  'settings.currentHint': '「自动」是宿主默认行为：内容少时一行高，内容多时向上长到上限。',
  'settings.currentAuto': '自动（随内容增长）',
  'settings.currentFixed': '固定 {px} px',
  'settings.reset': '恢复自动',
  'settings.resetHint': '取消固定高度，输入框重新随内容增长。',
  'settings.fixed': '固定高度',
  'settings.fixedHint': '拖动把手或在上面直接设定；范围 {min}–{max} px，超出部分在框内滚动。',
  'unit.px': 'px',
  'handle.aria': '拖动调整输入框高度',
  'handle.title': '上下拖动调整输入框高度，双击恢复自动高度',
  'handle.readout': '{px} px',
  'handle.readoutAuto': '自动',
}

/** 英文文案；键与 {@link zh} 相同。 */
export const en: Record<keyof typeof zh, string> = {
  'settings.title': 'Composer height',
  'settings.description':
    'With this on, a handle appears right above the composer: drag it up or down to make the input taller or shorter (height only, never width). The height is remembered; double-click the handle to go back to “grows with the content”.',
  'settings.enabled': 'Allow dragging the composer height',
  'settings.enabledHint':
    'When off, the handle disappears and the composer goes back to the stock “grow with content, up to 14 lines”.',
  'group.height': 'Height',
  'settings.current': 'Current height',
  'settings.currentHint':
    '“Automatic” is the stock behaviour: one line for short drafts, growing up to the cap for long ones.',
  'settings.currentAuto': 'Automatic (grows with the content)',
  'settings.currentFixed': 'Fixed at {px} px',
  'settings.reset': 'Back to automatic',
  'settings.resetHint': 'Drop the fixed height so the composer grows with the content again.',
  'settings.fixed': 'Fixed height',
  'settings.fixedHint': 'Drag the handle or set it here. Range {min}–{max} px; longer drafts scroll inside.',
  'unit.px': 'px',
  'handle.aria': 'Drag to resize the composer height',
  'handle.title': 'Drag up or down to resize the composer; double-click to restore the automatic height',
  'handle.readout': '{px} px',
  'handle.readoutAuto': 'Auto',
}
