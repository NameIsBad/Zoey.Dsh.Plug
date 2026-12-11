/**
 * 功能：失败重试（`retry-guard`）。
 *
 * 模型请求失败时，按「失败码 + 错误文案」匹配用户配置的规则，先等待再让循环
 * 在同一轮里重跑这一步——用来吃掉网关并发限流这类**等一会儿就必然恢复**的
 * 失败，而不是让整轮回答直接失败。
 *
 * 边界：真正的行为在 Host 半边（根目录 `index.ts` 的 `agent/request-error`
 * 监听与 `/feature-hub/retry/*` 路由）；本功能只有「设置 → 功能集」里的一张
 * 配置卡片，没有插槽 UI。因此这里不导出组件，只导出命名空间常量与说明，
 * 配置面板在 `settings.ts`，读写逻辑在 `prefs.ts`。
 */

/** 本功能在设置页与样式里的 id（与 Host 侧的偏好文件无强绑定）。 */
export const RETRY_GUARD_ID = 'retry-guard'

/** 本功能的字典命名空间。 */
export const RETRY_GUARD_NS = 'feature-hub.retry-guard'
