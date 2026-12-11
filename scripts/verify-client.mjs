/**
 * Self-check for the built client artifact.
 *
 * Runs `client/client.js` in a Node VM with a stub loader, React, and DOM, then
 * asserts what can be checked without the page:
 *
 *   - the artifact parses, registers the expected module id, and imports no
 *     Harness Client package;
 *   - `apply` installs the shell dictionaries and stylesheet, every enabled
 *     section's dictionaries and styles, and exactly one `sidebar.workspaces`
 *     registration that takes the seat with the lowest priority, leaves the
 *     shipped child seats alone, carries the section descriptors, and exposes
 *     the actions the shell calls;
 *   - the two pure projections behave: the digest takes the newest N rows
 *     (`recentAcrossProjects`) and the sidebar grouping follows the shipped
 *     rules (`buildSidebarGroups`: membership, pin first, newest first,
 *     ungrouped bucket, archived/blank/subagent hiding).
 *
 * What the sidebar looks like, and whether rows select and open, still needs
 * the live page: this check covers wiring, data, and load-time crashes.
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const packageRoot = resolvePath(here, '..')
const artifact = readFileSync(join(packageRoot, 'client', 'client.js'), 'utf8')

let captured = null
const styleElements = []
const sandbox = {
  window: {
    localStorage: {
      getItem() {
        return null
      },
      setItem() {},
    },
    __ModuleLoader__: {
      load(definition) {
        captured = definition
      },
    },
  },
  document: {
    head: { appendChild() {} },
    createElement() {
      const element = { textContent: '', setAttribute() {}, remove() {} }
      styleElements.push(element)
      return element
    },
  },
  Date,
  console,
  Intl,
  setTimeout,
  clearTimeout,
  setInterval() {
    return 0
  },
  clearInterval() {},
}
vm.runInNewContext(artifact, sandbox, { filename: 'client.js' })

const failures = []
function check(label, condition, detail) {
  if (condition) {
    console.log(`  ok   ${label}`)
    return
  }
  failures.push(label)
  console.log(`  FAIL ${label}${detail === undefined ? '' : ` — ${detail}`}`)
}

if (captured === null) throw new Error('client.js did not call __ModuleLoader__.load')
check('module id is the package name', captured.id === 'dsh-feature-hub', captured.id)

const ReactStub = {
  createElement(type, props, ...children) {
    return { type, props: props || {}, children }
  },
  Fragment: Symbol('Fragment'),
  Component: class {
    constructor(props) {
      this.props = props
    }
  },
  // 组件自检只需要"能渲染一次"：状态取初值、effect 不执行、ref 给一个可变盒子。
  useState(initial) {
    return [typeof initial === 'function' ? initial() : initial, () => {}]
  },
  useRef(initial) {
    return { current: initial }
  },
  useEffect() {},
}
const plugin = captured.factory((spec) => {
  if (spec === 'react') return ReactStub
  throw new Error(`unexpected external import: ${spec}`)
})

check('exports inject', Array.isArray(plugin.inject))
check(
  'inject names the seat, copy, and action services',
  ['slots', 'locale', 'uiWorkspace', 'workspaces'].every((name) => plugin.inject.includes(name)),
)
check(
  'inject names the task-notify data sources',
  ['sessions', 'remote', 'uiSession'].every((name) => plugin.inject.includes(name)),
)
check('exports apply', typeof plugin.apply === 'function')
check('exports the digest projection', typeof plugin.recentAcrossProjects === 'function')
check('exports the sidebar projection', typeof plugin.buildSidebarGroups === 'function')

const registrations = []
const localeRegistrations = []
const effects = []
const dictionaries = new Map()
const ctx = {
  effect(factory) {
    effects.push(factory)
    return factory()
  },
  locale: {
    register(ns, dicts) {
      localeRegistrations.push({ ns, locales: Object.keys(dicts) })
      dictionaries.set(ns, dicts)
    },
    // Resolve like the real service so a missing key shows up as the raw key.
    bind(ns) {
      return (key) => {
        const dict = dictionaries.get(ns)
        const table = dict === undefined ? undefined : dict.zh
        return table !== undefined && typeof table[key] === 'string' ? table[key] : key
      }
    },
  },
  slots: {
    inject(key, callback) {
      return callback()
    },
    register(options, component) {
      registrations.push({ options, component })
    },
  },
  uiWorkspace: {
    openSession() {},
    startSession() {},
    pickDirectory: async () => null,
  },
  workspaces: { create: async () => ({ workspaceId: 'w-new' }) },
}
plugin.apply(ctx)

check(
  'registers the sidebar occupant, the settings page, its icon, both composer controls, the height dock, and the notice overlay',
  registrations.length === 8,
  String(registrations.length),
)
check(
  'the frame-wide overlay carries the sidebar rename dialog and notices',
  registrations.some(
    (entry) => entry.options.name === 'shell.overlay' && entry.options.id === 'feature-hub.shell-overlays',
  ),
)
const compactEntry = registrations.find((entry) => entry.options.name === 'conversation.input.right')
check(
  'registers the compact-context control on the right of the composer tool row',
  compactEntry !== undefined &&
    compactEntry.options.id === 'compact-context' &&
    typeof compactEntry.component === 'function',
  JSON.stringify(compactEntry === undefined ? null : compactEntry.options),
)

// 渲染自检：低于阈值不渲染；达到阈值必须渲染出按钮（命令通道没挂载时也要渲染成禁用态，
// 而不是消失——"按钮不见了"曾经就是这里最容易被误判的形态）。
const compactDict = dictionaries.get('feature-hub.compact')
const tCompact = (key, params) => {
  const text = compactDict === undefined ? key : (compactDict.zh[key] ?? key)
  return String(text).replace(/\{(\w+)\}/g, (match, name) =>
    params !== undefined && name in params ? String(params[name]) : match,
  )
}
const renderCompact = (usedTokens) =>
  compactEntry.component({
    sessionId: 's-1',
    t: tCompact,
    useSessions: (selector) => selector({ byId: {} }),
    useWorkspaces: () => undefined,
    useInput: (selector) => selector({ draft: '', phase: 'plain' }),
    useProjection: () => ({ projectedTokens: usedTokens, contextWindow: 100_000 }),
    inputActions: { setDraft() {}, submit() {} },
  })
sandbox.window.localStorage.getItem = () => '30'
const aboveThreshold = renderCompact(40_000)
const belowThreshold = renderCompact(20_000)
check(
  'the compact button renders once usage reaches the configured threshold',
  aboveThreshold !== null && aboveThreshold.children[0].props.className.startsWith('fh-cx-button'),
  JSON.stringify(aboveThreshold === null ? null : aboveThreshold.children[0].props),
)
check(
  'the compact button stays out below the configured threshold',
  belowThreshold === null,
  JSON.stringify(belowThreshold === null ? null : belowThreshold.children[0].props),
)

// 输入框高度把手：默认关闭；打开后渲染一条 role="separator" 的把手，并自带键盘调整。
const resizeEntry = registrations.find(
  (entry) => entry.options.name === 'conversation.input.dock' && entry.options.id === 'composer-resize',
)
check(
  'the height handle occupies conversation.input.dock with its own id',
  resizeEntry !== undefined && typeof resizeEntry.component === 'function',
  JSON.stringify(resizeEntry === undefined ? null : resizeEntry.options),
)
check(
  'the height handle is the only entry above the composer card',
  registrations.filter((entry) => entry.options.name === 'conversation.input.dock').length === 1,
  JSON.stringify(registrations.map((entry) => entry.options.name)),
)
const resizeDict = dictionaries.get('feature-hub.composer-resize')
const tResize = (key, params) => {
  const text = resizeDict === undefined ? key : (resizeDict.zh[key] ?? key)
  return String(text).replace(/\{(\w+)\}/g, (match, name) =>
    params !== undefined && name in params ? String(params[name]) : match,
  )
}
const renderResize = () =>
  resizeEntry.component({
    sessionId: 's-1',
    t: tResize,
    useSessions: (selector) => selector({ byId: {} }),
    useWorkspaces: () => undefined,
    useProjection: () => undefined,
    useChat: (selector) => selector({ legacy: { nodes: [], turnTimings: new Map() } }),
  })
check('the height handle is off by default', renderResize() === null, JSON.stringify(renderResize()))
sandbox.window.localStorage.getItem = () => JSON.stringify({ enabled: true, height: 240 })
const handleTree = renderResize()
const grip = handleTree === null ? null : handleTree.children[0]
check(
  'the enabled handle is a keyboard-resizable separator carrying the current height',
  grip !== null &&
    grip !== undefined &&
    grip.props.role === 'separator' &&
    grip.props['aria-orientation'] === 'horizontal' &&
    grip.props['aria-valuenow'] === 240 &&
    typeof grip.props.onPointerDown === 'function' &&
    typeof grip.props.onKeyDown === 'function' &&
    typeof grip.props.onDoubleClick === 'function',
  JSON.stringify(grip === null || grip === undefined ? null : grip.props),
)
check(
  'the handle shows its height only while dragging or focused',
  grip !== null &&
    grip !== undefined &&
    grip.props['data-active'] === 'false' &&
    grip.children.filter(
      (child) =>
        child !== null &&
        child !== undefined &&
        child.props !== undefined &&
        child.props.className === 'fh-cr-readout',
    ).length === 0,
  JSON.stringify(grip === null || grip === undefined ? null : grip.children),
)
sandbox.window.localStorage.getItem = () => null
check(
  'the height rules hook the host seat and draft attributes, not hashed class names',
  styleElements.some(
    (element) =>
      element.textContent.includes('[data-composer-seat][data-fh-composer-height]') &&
      element.textContent.includes('--dsh-composer-text-max-height') &&
      element.textContent.includes('[data-composer-input]'),
  ),
)
// 把手平时必须看不见（用户反馈：静止时那条横线在界面里太抢眼），
// 只在悬停输入框 / 悬停把手 / 键盘聚焦 / 拖动中淡入。
const resizeSheet = styleElements.find((element) => element.textContent.includes('.fh-cr-bar'))
check(
  'the handle takes no layout space: zero height, negative stack gap, absolute grip',
  resizeSheet !== undefined &&
    /\.fh-cr \{[^}]*height: 0;/.test(resizeSheet.textContent) &&
    resizeSheet.textContent.includes('var(--dsh-composer-stack-gap, 6px)') &&
    /\.fh-cr-grip \{[^}]*position: absolute;/.test(resizeSheet.textContent),
  resizeSheet === undefined ? 'no stylesheet' : 'missing zero-space rules',
)
check(
  'the handle bar stays invisible until the composer is hovered, focused, or dragged',
  resizeSheet !== undefined &&
    /\.fh-cr-bar \{[^}]*opacity: 0;/.test(resizeSheet.textContent) &&
    resizeSheet.textContent.includes(':has([data-composer-card]:hover) .fh-cr-bar') &&
    resizeSheet.textContent.includes('.fh-cr-grip:focus-visible .fh-cr-bar') &&
    resizeSheet.textContent.includes(".fh-cr-grip[data-active='true'] .fh-cr-bar"),
  resizeSheet === undefined ? 'no stylesheet' : 'missing reveal/hide rules',
)

// 纯计算：高度区间。下限对齐宿主停靠态的一行，上限跟着视口走。
check(
  'the height never drops below the composer floor',
  plugin.clampComposerHeight(10) === 36,
  String(plugin.clampComposerHeight(10)),
)
check(
  'the height never exceeds 70% of the viewport',
  plugin.clampComposerHeight(9_999, 1_000) === 700,
  String(plugin.clampComposerHeight(9_999, 1_000)),
)
check(
  'a non-numeric height falls back to the floor instead of writing NaN',
  plugin.clampComposerHeight(Number.NaN) === 36 &&
    plugin.clampComposerHeight(Number.POSITIVE_INFINITY) === 36,
  String(plugin.clampComposerHeight(Number.NaN)),
)
check(
  'the cap stays draggable in a very short window',
  plugin.composerHeightMax(120) === 240 && plugin.composerHeightMax() === 560,
  JSON.stringify([plugin.composerHeightMax(120), plugin.composerHeightMax()]),
)

// 压缩按钮的执行通道：必须直接问宿主命令注册表要 /compact，而不经过输入框；
// 因此构件里不应再出现任何替换草稿的调用。
check('exports the compact run channel', typeof plugin.createCompactRunner === 'function')
check('the compact button never replaces the composer draft', !artifact.includes('inputActions.setDraft'))
const compactCalls = []
const compactRunner = plugin.createCompactRunner({
  get: (name) =>
    name === 'remote'
      ? {
          commands: {
            async execute(...args) {
              compactCalls.push(args)
              return { ok: true, value: { commandId: 'cmd-1', result: { kind: 'success', text: 'ok' } } }
            },
          },
        }
      : undefined,
})
const compactRun = await compactRunner.run('s-1')
check(
  'the compact button runs /compact through the remote command channel',
  compactRun.ok === true &&
    compactCalls.length === 1 &&
    compactCalls[0][0] === 's-1' &&
    compactCalls[0][1] === '/compact' &&
    Array.isArray(compactCalls[0][2]) &&
    compactCalls[0][2].length === 0,
  JSON.stringify({ compactRun, compactCalls }),
)
check(
  'the compact runner reports an unavailable channel',
  (await plugin.createCompactRunner({}).run('s-1')).reason === 'unavailable',
)
check(
  'the run channel reports availability from the remote module',
  compactRunner.available() === true && plugin.createCompactRunner({}).available() === false,
)
const refusedRun = await plugin
  .createCompactRunner({
    get: () => ({
      commands: { execute: async () => ({ ok: false, error: { code: 'denied', message: 'refused' } }) },
    }),
  })
  .run('s-1')
check(
  'the compact runner surfaces a refused command with its reason',
  refusedRun.ok === false && refusedRun.reason === 'refused' && refusedRun.detail === 'refused',
  JSON.stringify(refusedRun),
)
const commandError = await plugin
  .createCompactRunner({
    get: () => ({
      commands: {
        execute: async () => ({ ok: true, value: { result: { kind: 'error', text: 'busy' } } }),
      },
    }),
  })
  .run('s-1')
check(
  'a command that settles as an error keeps its text',
  commandError.ok === false && commandError.detail === 'busy',
  JSON.stringify(commandError),
)
const compactDictionary = dictionaries.get('feature-hub.compact')
check(
  'compact copy promises the composer draft is untouched',
  compactDictionary !== undefined &&
    typeof compactDictionary.zh.running === 'string' &&
    typeof compactDictionary.zh.failed === 'string' &&
    compactDictionary.zh.tooltip.includes('不会动输入框'),
  compactDictionary === undefined ? 'no dictionary' : compactDictionary.zh.tooltip,
)
const chipEntry = registrations.find((entry) => entry.options.name === 'conversation.input.left')
check(
  'composer chip targets conversation.input.left with its own id',
  chipEntry !== undefined &&
    chipEntry.options.id === 'git-branch' &&
    typeof chipEntry.component === 'function',
)
check(
  'settings icon is registered for the same id',
  registrations.some(
    (entry) => entry.options.name === 'settings.section.icon' && entry.options.id === 'feature-hub',
  ),
)
const overlayEntry = registrations.find((entry) => entry.options.name === 'shell.overlay')
check(
  'task-notify occupies the frame-wide overlay with its own id',
  overlayEntry !== undefined &&
    overlayEntry.options.id === 'task-notify' &&
    typeof overlayEntry.component === 'function',
  JSON.stringify(overlayEntry === undefined ? null : overlayEntry.options),
)
const notifyFace = overlayEntry === undefined ? {} : overlayEntry.options.inject()
check(
  'overlay inject carries the notice snapshot and its actions',
  typeof notifyFace.toasts === 'function' &&
    Array.isArray(notifyFace.toasts()) &&
    typeof notifyFace.subscribe === 'function' &&
    typeof notifyFace.dismiss === 'function' &&
    typeof notifyFace.open === 'function',
)
const settingsEntry = registrations.find((entry) => entry.options.name === 'settings.section')
check(
  'settings section is a list entry with a label',
  settingsEntry !== undefined &&
    settingsEntry.options.id === 'feature-hub' &&
    typeof settingsEntry.options.label === 'function',
)
const settingsInjected = settingsEntry === undefined ? {} : settingsEntry.options.inject()
const panels = Array.isArray(settingsInjected.panels) ? settingsInjected.panels : []
check(
  'the settings page assembles one panel per feature',
  panels.map((panel) => panel.id).join(',') ===
    'recent-tasks,compact-context,composer-resize,task-notify,retry-guard',
  JSON.stringify(panels.map((panel) => panel.id)),
)
check(
  'each settings panel brings its own translate and component',
  panels.every(
    (panel) =>
      typeof panel.component === 'function' &&
      typeof panel.t === 'function' &&
      typeof panel.t('settings.title') === 'string' &&
      typeof panel.t('settings.description') === 'string',
  ),
)
check(
  'each settings card declares an icon and a palette tone',
  panels.every((panel) => typeof panel.icon === 'function' && typeof panel.tone === 'string'),
  JSON.stringify(panels.map((panel) => [panel.id, panel.tone])),
)
const retryPanel = panels.find((panel) => panel.id === 'retry-guard')
check(
  'retry-guard is a violet card with its own icon',
  retryPanel !== undefined && retryPanel.tone === 'violet' && typeof retryPanel.icon === 'function',
  JSON.stringify(retryPanel === undefined ? null : retryPanel.tone),
)
check(
  'settings panel titles resolve from feature dictionaries',
  panels.length === 5 && panels[0].t('settings.title') === '最近任务',
  panels.length === 0 ? 'no panels' : String(panels[0].t('settings.title')),
)

/**
 * Collect stub elements that carry `className` as one of their class tokens
 * from a rendered element tree. `h` returns `{ type, props, children }` with
 * array children, so walk both, and match whole tokens (`fh-set-panel` must not
 * match the `fh-set-panels` container).
 */
function collectByClass(node, className, out = []) {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) {
    for (const child of node) collectByClass(child, className, out)
    return out
  }
  if (typeof node !== 'object') return out
  const tokens = String((node.props || {}).className || '').split(/\s+/)
  if (tokens.includes(className)) out.push(node)
  for (const child of node.children || []) collectByClass(child, className, out)
  return out
}

/**
 * Expand function components until only host elements remain.
 *
 * `h` keeps a custom component as `{ type: fn, props }`; the stubbed hooks make
 * calling it safe outside React, which is what lets this check see the classes
 * inside `lib/settings-controls.tsx` (inputs, steppers) instead of stopping at
 * the wrapper element.
 */
function renderDeep(node, depth = 0) {
  if (depth > 20 || node === null || node === undefined) return node
  // React 会把嵌套的子元素数组摊平；`h` 的替身不摊，自检这里补上，否则拿到的
  // 是整个数组当「一个子元素」。
  if (Array.isArray(node)) return node.flat(Infinity).map((child) => renderDeep(child, depth))
  if (typeof node !== 'object') return node
  if (typeof node.type === 'function') {
    return renderDeep(node.type({ ...node.props, children: node.children }), depth + 1)
  }
  return {
    ...node,
    children: (node.children || []).flat(Infinity).map((child) => renderDeep(child, depth)),
  }
}

// The settings page groups features into tabs: one tab per feature, one panel
// per feature, and only the remembered (here: the first) tab's panel visible.
const settingsTree =
  settingsEntry === undefined
    ? null
    : settingsEntry.component({ t: ctx.locale.bind('feature-hub.settings'), panels })
const tabNodes = collectByClass(settingsTree, 'fh-set-tab')
const panelNodes = collectByClass(settingsTree, 'fh-set-panel')
check('settings page renders one tab per feature', tabNodes.length === 5, String(tabNodes.length))
check(
  'each tab carries its feature tone and accessible tab state',
  tabNodes.every(
    (node) =>
      typeof node.props['data-tone'] === 'string' &&
      node.props.role === 'tab' &&
      typeof node.props['aria-controls'] === 'string',
  ),
  JSON.stringify(tabNodes.map((node) => [node.props['data-tone'], node.props['aria-selected']])),
)
check(
  'only the first tab is selected and only its panel is shown',
  tabNodes.length === 5 &&
    tabNodes[0].props['aria-selected'] === true &&
    tabNodes.slice(1).every((node) => node.props['aria-selected'] === false) &&
    panelNodes.length === 5 &&
    panelNodes[0].props.hidden === false &&
    panelNodes.slice(1).every((node) => node.props.hidden === true),
  JSON.stringify(panelNodes.map((node) => node.props.hidden)),
)
check(
  'each panel points at the tab that owns it',
  panelNodes.every(
    (node) =>
      node.props.role === 'tabpanel' &&
      node.props['aria-labelledby'] === node.props.id.replace('fh-set-panel-', 'fh-set-tab-'),
  ),
  JSON.stringify(panelNodes.map((node) => [node.props.id, node.props['aria-labelledby']])),
)

// 失败重试卡片：正常路径要等 effect 从 Host 读取，Node 里没有 effect，于是用
// 自检入口塞一份配置，把「已经有规则」的整张卡片真的渲染一遍。
check('exports the retry-card seed', typeof plugin.seedRetryGuardPrefs === 'function')
plugin.seedRetryGuardPrefs({
  enabled: true,
  rules: [
    {
      id: 'concurrency-limit',
      enabled: true,
      code: 'PI_AI_ERROR',
      match: 'concurrency limit',
      maxRetries: 6,
      initialDelayMs: 5000,
      maxDelayMs: 120000,
      jitterRatio: 0.2,
    },
  ],
})
const guardPanel = panels.find((panel) => panel.id === 'retry-guard')
const guardTree =
  guardPanel === undefined
    ? null
    : renderDeep(guardPanel.component({ t: ctx.locale.bind('feature-hub.retry-guard') }))
const guardRules = collectByClass(guardTree, 'fh-rg-rule')
check('retry card renders one bounded block per rule', guardRules.length === 1, String(guardRules.length))
const guardSelects = collectByClass(guardTree, 'fh-set-select')
const codeSelect = guardSelects.find((node) => node.props['aria-label'] === '失败码')
const matchSelect = guardSelects.find((node) => node.props['aria-label'] === '错误文案包含')
check(
  'both rule fields render as dropdowns carrying the configured values',
  guardSelects.length === 2 &&
    codeSelect !== undefined &&
    codeSelect.props.value === 'PI_AI_ERROR' &&
    matchSelect !== undefined &&
    matchSelect.props.value === 'concurrency limit',
  JSON.stringify(guardSelects.map((node) => node.props.value)),
)
check(
  'the code dropdown lists every preset plus any/custom entries',
  codeSelect !== undefined &&
    codeSelect.children.length === 8 &&
    codeSelect.children.some((option) => option.props.value === 'PI_AI_ERROR') &&
    codeSelect.children.some((option) => option.props.value === ''),
  JSON.stringify(codeSelect === undefined ? null : codeSelect.children.map((option) => option.props.value)),
)
check(
  'the rule exposes three steppers for attempts and waits',
  collectByClass(guardTree, 'fh-set-stepper').length === 3,
  String(collectByClass(guardTree, 'fh-set-stepper').length),
)
check(
  'the empty retry log says so instead of rendering a blank list',
  collectByClass(guardTree, 'fh-rg-events').length === 0 &&
    collectByClass(guardTree, 'fh-rg-empty').length >= 1,
)

// 手输过的码不在下拉里：卡片应该退回输入框，而不是让下拉显示成别的选项。
plugin.seedRetryGuardPrefs({
  enabled: true,
  rules: [
    {
      id: 'custom',
      enabled: true,
      code: 'HTTP_503',
      match: 'upstream connect error',
      maxRetries: 2,
      initialDelayMs: 1000,
      maxDelayMs: 4000,
      jitterRatio: 0,
    },
  ],
})
const customTree = renderDeep(guardPanel.component({ t: ctx.locale.bind('feature-hub.retry-guard') }))
const customInputs = collectByClass(customTree, 'fh-set-input')
check(
  'an unknown code falls back to the custom input',
  collectByClass(customTree, 'fh-set-select').length === 0 &&
    customInputs.some((node) => node.props['aria-label'] === '失败码' && node.props.value === 'HTTP_503') &&
    customInputs.some(
      (node) => node.props['aria-label'] === '错误文案包含' && node.props.value === 'upstream connect error',
    ),
  JSON.stringify(customInputs.map((node) => [node.props['aria-label'], node.props.value])),
)
// 输入框高度卡片：一行读数（自动 / 固定）、一个步进器、一个「恢复自动」按钮。
const resizePanel = panels.find((panel) => panel.id === 'composer-resize')
const resizeTree =
  resizePanel === undefined
    ? null
    : renderDeep(resizePanel.component({ t: ctx.locale.bind('feature-hub.composer-resize') }))
const resizeState = collectByClass(resizeTree, 'fh-cr-state')
check(
  'the height card starts on automatic and still offers a stepper plus a reset',
  resizePanel !== undefined &&
    resizePanel.tone === 'blue' &&
    collectByClass(resizeTree, 'fh-set-stepper').length === 1 &&
    collectByClass(resizeTree, 'fh-set-button').length === 1 &&
    resizeState.length === 1 &&
    resizeState[0].children.join('') === '自动（随内容增长）',
  JSON.stringify(resizeState.map((node) => node.children)),
)

const occupant = registrations.find((entry) => entry.options.name === 'sidebar.workspaces')
check('occupant targets sidebar.workspaces', occupant !== undefined)
check(
  'occupant takes the seat with the lowest priority',
  occupant.options.priority === -1,
  String(occupant.options.priority),
)
check(
  'occupant leaves the shipped child seats to their declarer',
  occupant.options.children === undefined,
  JSON.stringify(occupant.options.children),
)
check('occupant uses the hub sidebar namespace', occupant.options.locale === 'feature-hub.sidebar')
check(
  'every feature registers its dictionaries',
  localeRegistrations.length === 8 &&
    localeRegistrations.some((entry) => entry.ns === 'feature-hub.sidebar') &&
    localeRegistrations.some((entry) => entry.ns === 'feature-hub.recent-tasks') &&
    localeRegistrations.some((entry) => entry.ns === 'feature-hub.settings') &&
    localeRegistrations.some((entry) => entry.ns === 'feature-hub.branch') &&
    localeRegistrations.some((entry) => entry.ns === 'feature-hub.composer-resize') &&
    localeRegistrations.some((entry) => entry.ns === 'feature-hub.task-notify') &&
    localeRegistrations.some((entry) => entry.ns === 'feature-hub.retry-guard'),
  JSON.stringify(localeRegistrations.map((entry) => entry.ns)),
)
check('every feature installs its stylesheet', styleElements.length === 9, String(styleElements.length))
check('one effect per resource plus the registrations', effects.length === 26, String(effects.length))
check('shell component is a function', typeof occupant.component === 'function')

const injected = occupant.options.inject()
check('inject carries one section', Array.isArray(injected.sections) && injected.sections.length === 1)
check(
  'section is recent-tasks',
  injected.sections[0].id === 'recent-tasks',
  JSON.stringify(injected.sections[0]),
)
check('section renders through a component', typeof injected.sections[0].component === 'function')
check('section binds its own translate', typeof injected.sections[0].t === 'function')
check(
  'settings nav label resolves to localized text',
  settingsEntry.options.label() === '功能集',
  settingsEntry.options.label(),
)
check(
  'section title resolves to localized text',
  injected.sections[0].t('title') === '最近任务',
  injected.sections[0].t('title'),
)
check(
  'section time and status copy resolve',
  injected.sections[0].t('time.minutes', { count: 3 }) === '{count} 分钟前' &&
    injected.sections[0].t('status.running') === '运行中',
  injected.sections[0].t('status.running'),
)
check(
  'inject exposes the shell actions',
  typeof injected.openSession === 'function' &&
    typeof injected.startSession === 'function' &&
    typeof injected.searchSessions === 'function' &&
    typeof injected.archiveSession === 'function' &&
    typeof injected.pinSession === 'function' &&
    typeof injected.createWorkspace === 'function' &&
    typeof injected.openContextMenu === 'function' &&
    typeof injected.listDirectory === 'function',
)
check(
  'inject carries the view store the browser persists through',
  injected.viewStore !== undefined &&
    typeof injected.viewStore.get === 'function' &&
    typeof injected.viewStore.subscribe === 'function' &&
    typeof injected.viewStore.actions.setGroupBy === 'function',
)

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const now = Date.now()
const rows = Array.from({ length: 25 }, (_unused, index) => ({
  id: `s-${String(index).padStart(2, '0')}`,
  displayTitle: `任务 ${index}`,
  updatedAt: now - index * HOUR,
}))
const digest = plugin.recentAcrossProjects(rows, 20)
check('digest keeps the newest 20 rows', digest.length === 20, String(digest.length))
check('digest is newest-first', digest[0].id === 's-00' && digest[1].id === 's-01')
check('digest drops the oldest rows', !digest.some((row) => row.id === 's-24'))
check(
  'no limit keeps every row',
  plugin.recentAcrossProjects(rows).length === 25,
  String(plugin.recentAcrossProjects(rows).length),
)
const inFlight = new Set(['s-23', 's-24'])
const withActive = plugin.recentAcrossProjects(rows, 3, inFlight)
check('in-flight sessions survive the size limit', withActive.length === 5, String(withActive.length))
check(
  'in-flight sessions are appended newest-first',
  withActive[3].id === 's-23' && withActive[4].id === 's-24',
)

const fixture = {
  items: [
    { workspaceId: 'w-a', title: '项目 A', path: 'E:\\work\\a', sessionIds: ['a-old', 'a-new', 'a-pin'] },
    { workspaceId: 'w-b', title: '项目 B', path: 'E:\\work\\b', sessionIds: ['b-only', 'b-archived'] },
    { workspaceId: 'w-c', title: '项目 C', path: 'E:\\work\\c', sessionIds: ['c-blank', 'c-draft'] },
    { workspaceId: 'w-d', title: '', path: 'E:\\work\\d', sessionIds: ['d-subagent'] },
  ],
  byId: {
    'a-old': { id: 'a-old', displayTitle: '旧任务', updatedAt: now - 9 * HOUR },
    'a-new': { id: 'a-new', displayTitle: '最新任务', updatedAt: now - 1 * HOUR },
    'a-pin': { id: 'a-pin', displayTitle: '置顶任务', updatedAt: now - 5 * HOUR },
    'b-only': { id: 'b-only', displayTitle: 'B 任务', updatedAt: now - 3 * HOUR },
    'b-archived': { id: 'b-archived', displayTitle: '已归档', updatedAt: now - 2 * HOUR },
    'c-blank': { id: 'c-blank', displayTitle: '草稿', updatedAt: now, blank: true },
    'c-draft': { id: 'c-draft', displayTitle: '另一草稿', updatedAt: now, blank: true },
    'd-subagent': { id: 'd-subagent', displayTitle: '子代理', updatedAt: now, origin: 'subagent' },
    loose: { id: 'loose', displayTitle: '未归属', updatedAt: now - 30 * MINUTE },
  },
  archivedSessionIds: ['b-archived'],
}

const model = plugin.buildSidebarGroups({
  items: fixture.items,
  byId: fixture.byId,
  ids: ['a-new', 'b-only', 'loose', 'a-pin', 'a-old', 'b-archived', 'c-blank', 'd-subagent'],
  archivedSessionIds: fixture.archivedSessionIds,
  pinnedSessionIds: ['a-pin'],
  currentSessionId: 'c-blank',
})
const keys = model.groups.map((group) => group.key)
check(
  'sidebar groups follow host order then the ungrouped bucket',
  keys.join(',') === 'w-a,w-b,w-c,',
  keys.join(','),
)
check('an empty-of-visible-sessions workspace drops out', !keys.includes('w-d'))
check('pinned session leads its group', model.groups[0].sessions[0].id === 'a-pin')
check(
  'group rows are newest-first after the pin',
  model.groups[0].sessions.map((session) => session.id).join(',') === 'a-pin,a-new,a-old',
)
check(
  'archived and subagent sessions stay hidden',
  !model.rows.some((session) => ['b-archived', 'd-subagent'].includes(session.id)),
)
check(
  'the current blank session stays visible',
  model.groups[2].sessions.length === 1 && model.groups[2].sessions[0].id === 'c-blank',
)
check(
  'sessions no workspace accounts land in the ungrouped bucket',
  model.groups[3].workspaceId === undefined && model.groups[3].sessions[0].id === 'loose',
)
check('flat rows list every visible session', model.rows.length === 6, String(model.rows.length))

// 任务提醒引擎：用假的会话列表、状态源与远程事件驱动一遍三种提醒。
check('exports the notice engine', typeof plugin.createTaskNotifyEngine === 'function')
const notifyDict = dictionaries.get('feature-hub.task-notify')
check(
  'task-notify dictionaries cover both locales',
  notifyDict !== undefined &&
    typeof notifyDict.zh['toast.completed'] === 'string' &&
    typeof notifyDict.en['toast.completed'] === 'string',
)
const retryDict = dictionaries.get('feature-hub.retry-guard')
check(
  'retry-guard dictionaries cover both locales and the rule copy',
  retryDict !== undefined &&
    typeof retryDict.zh['settings.title'] === 'string' &&
    typeof retryDict.en['settings.title'] === 'string' &&
    typeof retryDict.zh['rule.match'] === 'string' &&
    typeof retryDict.en['try.matched'] === 'string',
  retryDict === undefined ? 'no dictionary' : String(Object.keys(retryDict.zh).length),
)
const statusListeners = new Set()
let statusSnapshot = new Map()
let errorListener = null
const fakeSessions = {
  list: {
    getSnapshot: () => ({
      ids: ['n-1', 'n-2', 'n-3'],
      byId: {
        'n-1': { id: 'n-1', displayTitle: '修复登录', running: true },
        'n-2': { id: 'n-2', displayTitle: '子代理', running: true, origin: 'subagent' },
        'n-3': { id: 'n-3', displayTitle: '草稿', running: true, blank: true },
      },
      phase: 'ready',
    }),
  },
}
const notifyCtx = {
  ...ctx,
  get(name) {
    if (name === 'sessions') return fakeSessions
    if (name === 'uiSession') {
      return {
        sessionStatus: {
          getSnapshot: () => statusSnapshot,
          subscribe(listener) {
            statusListeners.add(listener)
            return () => {
              statusListeners.delete(listener)
            }
          },
        },
      }
    }
    if (name === 'remote') {
      return {
        $on(event, listener) {
          if (event === 'api-session/error') errorListener = listener
          return () => {}
        },
      }
    }
    return undefined
  },
  on() {
    return () => {}
  },
}
const notifyEngine = plugin.createTaskNotifyEngine(notifyCtx, (key) => key)
// 提醒先走 Host 路由（Promise），VM 里 fetch 不可用会退回窗口内提醒；
// 这两种路径都在微任务里结算，所以每次派发后要让出一个宏任务。
const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
statusSnapshot = new Map([
  ['n-1', { running: true }],
  ['n-2', { running: true }],
  ['n-3', { running: true }],
])
for (const listener of statusListeners) listener()
check('a running snapshot produces no notice', notifyEngine.face.toasts().length === 0)
statusSnapshot = new Map([
  ['n-1', { running: false }],
  ['n-2', { running: false }],
  ['n-3', { running: false }],
])
for (const listener of statusListeners) listener()
await settle()
const completedNotices = notifyEngine.face.toasts().filter((notice) => notice.kind === 'completed')
check(
  'a finished main session produces one completed notice',
  completedNotices.length === 1 && completedNotices[0].sessionId === 'n-1',
  JSON.stringify(completedNotices),
)
statusSnapshot = new Map([
  ['n-1', { running: false, pendingInteraction: { key: 'ask-1', kind: 'approval', sessionId: 'n-1' } }],
])
for (const listener of statusListeners) listener()
await settle()
const askedNotice = notifyEngine.face.toasts().find((notice) => notice.kind === 'asked')
check(
  'a pending approval produces an asked notice with its reason',
  askedNotice !== undefined && askedNotice.ask === 'approval',
  JSON.stringify(askedNotice),
)
if (typeof errorListener === 'function') errorListener('n-1', 'Model  request failed:\nrate limit')
await settle()
const failedNotice = notifyEngine.face.toasts().find((notice) => notice.kind === 'failed')
check(
  'an agent error produces a failed notice with a one-line summary',
  failedNotice !== undefined && failedNotice.detail === 'Model request failed: rate limit',
  JSON.stringify(failedNotice),
)
statusSnapshot = new Map([['n-1', { running: true }]])
for (const listener of statusListeners) listener()
statusSnapshot = new Map([['n-1', { running: false }]])
for (const listener of statusListeners) listener()
await settle()
check(
  'a completion right after a failure is suppressed',
  notifyEngine.face.toasts().filter((notice) => notice.kind === 'completed').length === 1,
)
if (failedNotice !== undefined) {
  notifyEngine.face.dismiss(failedNotice.id)
  check(
    'dismiss removes one notice only',
    !notifyEngine.face.toasts().some((notice) => notice.kind === 'failed'),
  )
}
notifyEngine.dispose()
check('dispose clears the notice snapshot', notifyEngine.face.toasts().length === 0)

// 提醒里显示的会话名：标题优先，取不到标题就退到项目名，绝不把会话 id 摆出来。
let titleSnapshot = new Map([
  ['id-1', { running: true }],
  ['id-2', { running: true }],
  ['id-3', { running: true }],
])
const titleListeners = new Set()
const titleCtx = {
  ...ctx,
  get(name) {
    if (name === 'sessions') {
      return {
        list: {
          getSnapshot: () => ({
            ids: ['id-1', 'id-2', 'id-3'],
            byId: {
              // 没有标题、展示名退化成 id，但目录还在。
              'id-1': {
                id: 'id-1',
                displayTitle: 'id-1',
                cwd: 'E:\\yx\\Lark\\EsonTech.TranslatorStudio',
                running: true,
              },
              // 正常有标题的会话。
              'id-2': { id: 'id-2', title: '重构前端', displayTitle: '重构前端', running: true },
              // 连目录都没有：展示名里带 id，也不能拿去当通知标题。
              'id-3': { id: 'id-3', displayTitle: '会话 id-3', running: true },
            },
            phase: 'ready',
          }),
        },
      }
    }
    if (name === 'uiSession') {
      return {
        sessionStatus: {
          getSnapshot: () => titleSnapshot,
          subscribe(listener) {
            titleListeners.add(listener)
            return () => {
              titleListeners.delete(listener)
            }
          },
        },
      }
    }
    if (name === 'remote')
      return {
        $on() {
          return () => {}
        },
      }
    return undefined
  },
  on() {
    return () => {}
  },
}
const titleEngine = plugin.createTaskNotifyEngine(titleCtx, (key) => key)
titleSnapshot = new Map([
  ['id-1', { running: false }],
  ['id-2', { running: false }],
  ['id-3', { running: false }],
])
for (const listener of titleListeners) listener()
await settle()
const noticeTitles = new Map(titleEngine.face.toasts().map((notice) => [notice.sessionId, notice.title]))
check(
  'a session without a title is named after its project',
  noticeTitles.get('id-1') === 'EsonTech.TranslatorStudio',
  JSON.stringify([...noticeTitles]),
)
check(
  'a titled session keeps its title',
  noticeTitles.get('id-2') === '重构前端',
  JSON.stringify([...noticeTitles]),
)
check(
  'an id-shaped display name never reaches the notice',
  noticeTitles.get('id-3') === 'session.fallback',
  JSON.stringify([...noticeTitles]),
)
titleEngine.dispose()

check('artifact imports no Harness Client package', !/'@deepseek-ai\//.test(artifact))

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed`)
  process.exitCode = 1
} else {
  console.log('\nall checks passed')
}
