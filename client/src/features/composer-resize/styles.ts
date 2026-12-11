/**
 * 「输入框高度」的样式：把高度交给宿主，再画一条把手。
 *
 * 两段规则，职责不同：
 *   1. **改高度**：座位带 `data-fh-composer-height` 时，把宿主的
 *      `--dsh-composer-text-max-height` 换成 `--fh-composer-height`，并用更高
 *      特异性把草稿本体的 `min-height` 也换成同一个值——上限与下限相等，
 *      卡片高度就等于拖动值。选择器只用宿主的属性钩子（`data-composer-seat`、
 *      `data-composer-input`），不用 CSS module 的哈希类名。
 *   2. **画把手**：一行 14px 的命中区 + 中间一条细线；只在悬停/聚焦/拖动时
 *      变亮并露出读数。
 *
 * 颜色全部走主题 token 或 `lib/palette.ts` 的 `--fh-tone-*`，深浅主题都不翻车；
 * 类名统一 `fh-cr-` 前缀，避免与外壳或其它功能撞名。
 */
export const styles = `
/* 固定高度：上限（宿主变量）+ 下限（草稿本体）同时换成同一个值。
   属性前缀只为压过宿主自己的 .composerSeat（0,1,0）与 .hero .input（0,2,0），
   不写 !important。 */
[data-composer-seat][data-fh-composer-height] {
  --dsh-composer-text-max-height: var(--fh-composer-height, 336px);
}
[data-composer-seat][data-fh-composer-height] [data-composer-input] {
  min-height: var(--fh-composer-height, 0px);
}

/* 拖动期间全局保持上下箭头：指针捕获之后光标仍由指针下的元素决定。 */
html[data-fh-composer-resizing],
html[data-fh-composer-resizing] * {
  cursor: ns-resize !important;
}

/* 把手**不占布局空间**（用户要求：藏起来时也不许顶高）。
   做法：本项自身高度 0，再用一个负的上外边距抵掉它在 .composerStack 里引入的
   那一份 gap——gap 值直接取宿主的 --dsh-composer-stack-gap，所以「启用前后
   输入框卡片的位置、与上方读数的间距完全一致」，一行都不多占。 */
.fh-cr {
  position: relative;
  height: 0;
  margin: calc(-1 * var(--dsh-composer-stack-gap, 6px)) 0 0;
  min-width: 0;
}
/* 命中带是贴在卡片上沿的一条浮层：绝对定位，不挤压任何东西；
   上下各伸几个像素，够好抓，又不至于挡住输入框第一行。 */
.fh-cr-grip {
  position: absolute;
  left: 50%;
  top: -2px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: min(100%, var(--dsh-composer-card-max-width, 712px));
  height: 12px;
  transform: translateX(-50%);
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  line-height: 12px;
  cursor: ns-resize;
  touch-action: none;
  user-select: none;
}
.fh-cr-grip:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--fh-tone-blue) 55%, transparent);
  outline-offset: -2px;
}
/* 中间那条线：**平时完全隐形**（用户反馈「不用时希望看不见」），
   只有「指针进到输入框卡片 / 悬停把手本身 / 键盘聚焦 / 正在拖动」这四种
   情况才淡入——既不在阅读时给界面添一条多余的横线，也不至于让人找不到。 */
.fh-cr-bar {
  width: 44px;
  height: 3px;
  flex: none;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 16%, transparent);
  opacity: 0;
  transition: opacity 120ms ease, width 120ms ease, background-color 120ms ease;
}
/* 悬停整个输入框卡片就露出把手：把鼠标移到输入框上是最自然的一次「我要动它」。
   :has() 在 DSH 的 Chromium 里可用（宿主自己的样式表也在用它）。 */
[data-composer-seat]:has([data-composer-card]:hover) .fh-cr-bar,
.fh-cr:hover .fh-cr-bar,
.fh-cr-grip:focus-visible .fh-cr-bar,
.fh-cr-grip[data-active='true'] .fh-cr-bar {
  opacity: 1;
}
@media (hover: hover) {
  .fh-cr-grip:hover .fh-cr-bar {
    background: color-mix(in srgb, var(--dsw-alias-label-primary) 34%, transparent);
  }
}
.fh-cr-grip[data-active='true'] .fh-cr-bar {
  width: 64px;
  background: var(--fh-tone-blue);
}
/* 读数：只在拖动或键盘聚焦时出现，平时不占视觉重量。 */
.fh-cr-readout {
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* 设置页里的「当前高度」读数：自动时淡、固定时与正文同色。 */
.fh-cr-state {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
}
.fh-cr-state[data-fixed='true'] {
  color: var(--dsw-alias-label-primary);
}
`
