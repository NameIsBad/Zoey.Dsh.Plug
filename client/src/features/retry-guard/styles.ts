/**
 * 「失败重试」设置卡片的样式。
 *
 * 骨架（行、分组、开关、按钮）全部来自设置页壳的 `.fh-set-*` 契约，这里只补
 * 卡片私有的几块结构：规则框、触发记录列表与保存状态行。颜色只用主题 token
 * 与调色板变量（规则标题前那个圆点用紫棠），深浅主题都成立。
 */

export const styles = `
/* ---- 顶部说明与空态 ---- */
.fh-rg-note {
  margin: 2px 2px 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.fh-rg-empty {
  margin: 4px 2px 6px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}

/* ---- 操作按钮组（添加规则 / 刷新 / 清空） ---- */
.fh-rg-actions { display: inline-flex; align-items: center; gap: 8px; }

/* ---- 输入框 + 旁边的小按钮（「自定义」时切回下拉） ---- */
.fh-rg-inline {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: 100%;
}

/* ---- 一条规则：自带描边的小框，停用时圆点变灰 ---- */
.fh-rg-rule {
  margin: 8px 0 2px;
  padding: 4px 10px 2px;
  border-radius: 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 3%, transparent);
}
.fh-rg-rule-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 0 4px;
}
.fh-rg-rule-title {
  flex: none;
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
}
.fh-rg-rule-title::before {
  content: '';
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-right: 6px;
  border-radius: 50%;
  background: var(--fh-tone-violet);
  vertical-align: middle;
}
.fh-rg-rule[data-on='false'] .fh-rg-rule-title::before {
  background: var(--dsw-alias-label-secondary);
  opacity: 0.55;
}
.fh-rg-rule-code {
  flex: 1 1 auto;
  min-width: 0;
  margin-right: auto;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 18px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ---- 最近触发列表 ---- */
.fh-rg-events {
  list-style: none;
  margin: 4px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.fh-rg-event {
  display: grid;
  grid-template-columns: 62px 132px minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 4%, transparent);
  font-size: 12px;
  line-height: 18px;
}
.fh-rg-event-time {
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.fh-rg-event-code {
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fh-rg-event-message {
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fh-rg-event-meta {
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}

/* ---- 保存状态行 ---- */
.fh-rg-status {
  margin: 8px 2px 0;
  min-height: 18px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 18px;
}

/* ---- 窄屏：记录换成单列，避免四列挤成一条缝 ---- */
@media (max-width: 560px) {
  .fh-rg-event { grid-template-columns: minmax(0, 1fr); }
}
`
