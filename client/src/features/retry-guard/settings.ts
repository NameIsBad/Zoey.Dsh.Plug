/**
 * 「失败重试」的设置面板。
 *
 * 一张卡片分四块：总开关 → 规则列表（码 / 文案 / 次数 / 两种等待）→ 试算 →
 * 最近触发。规则改动**即时生效**：本地状态立刻更新，400ms 后把整份配置推给
 * Host（Host 正在监听模型失败，不需要重载插件），连续输入只落一次盘。
 *
 * 边界：卡片框架、`.fh-set-*` 骨架与控件都由设置页壳和 `lib/settings-controls`
 * 提供，这里只组织文案与数据；渲染期不读 Host，所有异步都在 effect 或事件里。
 */

import {
  SettingsButton,
  SettingsGroup,
  SettingsInput,
  SettingsRow,
  SettingsSelect,
  SettingsStepper,
  SettingsSwitch,
} from '../../lib/settings-controls'
import { SettingsLoopIcon } from '../../lib/settings-icons'
import { RETRY_GUARD_ID, RETRY_GUARD_NS } from './index'
import { en, zh } from './locale'
import {
  RETRY_LIMITS,
  clearRetryEvents,
  loadRetryEvents,
  loadRetryPrefs,
  newRetryRule,
  saveRetryPrefs,
  simulateRetry,
} from './prefs'
import { styles } from './styles'
import type { RetryEventRecord, RetryPrefs, RetryRule, RetrySimulation } from '../../../../types/wire'
import type { SettingsItemDescriptor } from '../../types'
import type { ReactElement } from 'react'

const { useEffect, useRef, useState } = React

/** 保存状态：只影响卡片底部那行小字。 */
type SaveState = 'idle' | 'saving' | 'saved' | 'failed'

/** 试算结果：命中（带规则）、未命中、请求失败，或还没试过。 */
type SimulationView =
  | { readonly kind: 'matched'; readonly value: RetrySimulation }
  | { readonly kind: 'none' }
  | { readonly kind: 'failed' }
  | null

/** 本地改动落盘的防抖窗口：连续敲字时只推最后一份。 */
const SAVE_DEBOUNCE_MS = 400

/**
 * 自检用的初始配置。
 *
 * 面板平时靠 effect 从 Host 读取；Node 自检既没有 Host、也不执行真实 effect，
 * 只能先用这个入口塞一份数据进来，好把「已经有规则」的整张卡片（输入框、
 * 步进器、规则框）真的渲染一遍。运行时从不调用它。
 */
let verificationSeed: RetryPrefs | null = null

/**
 * 给 Node 自检塞一份初始配置。
 * @param prefs 要渲染的配置；`null` 表示回到「读取中」。
 */
export function seedRetryGuardPrefs(prefs: RetryPrefs | null): void {
  verificationSeed = prefs
}

/**
 * 失败码下拉里的常用取值。
 *
 * 选的是 DSH 的稳定失败码里**值得重试**的那几个：`PI_AI_ERROR` 是适配器识别
 * 不出语义时的兜底（并发限流就落在这里），中间四个是内置重试策略本来就会重试
 * 的瞬时失败，`EMPTY_RESPONSE` 是空响应。「任意码」不在这里，它作为下拉的第一
 * 项单独渲染（空串）。
 */
const CODE_PRESETS: readonly string[] = [
  'PI_AI_ERROR',
  'RATE_LIMIT',
  'SERVER',
  'TIMEOUT',
  'TRANSPORT',
  'EMPTY_RESPONSE',
]

/**
 * 错误文案下拉里的常用取值。
 *
 * 全是上游真实会出现的英文片段（匹配不区分大小写）：并发槽位满、频率限制、
 * 过载、临时不可用。「任意文案」同理单独作为下拉第一项。
 */
const MATCH_PRESETS: readonly string[] = [
  'concurrency limit',
  'rate limit',
  'overloaded',
  'temporarily unavailable',
]

/**
 * 下拉里「自定义」那一项的哨兵值。
 *
 * 用 NUL 前缀是为了不可能与真实失败码或文案撞上：选中它只切换编辑模式，
 * 不写进规则。
 */
const CUSTOM_CHOICE = '\u0000custom'

/**
 * 把毫秒等待折成整数秒（界面上只用秒）。
 * @param delayMs 等待毫秒数。
 * @returns 至少 1 的整数秒。
 */
function secondsOf(delayMs: number): number {
  return Math.max(1, Math.round(delayMs / 1000))
}

/**
 * 把时间戳折成 `HH:MM:SS`，避免依赖运行环境的本地化格式。
 * @param time 毫秒时间戳。
 * @returns 时分秒字符串。
 */
function clockOf(time: number): string {
  return new Date(time).toTimeString().slice(0, 8)
}

/**
 * 失败重试的设置面板。
 * @param props 本功能命名空间的翻译函数。
 * @returns 总开关 + 规则列表 + 试算 + 最近触发 + 保存状态。
 */
export function RetryGuardSettings(props: FeatureSettingsProps): ReactElement {
  const { t } = props
  const [prefs, setPrefs] = useState<RetryPrefs | null>(verificationSeed)
  const [loadFailed, setLoadFailed] = useState(false)
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [events, setEvents] = useState<readonly RetryEventRecord[]>([])
  const [eventsFailed, setEventsFailed] = useState(false)
  const [tryCode, setTryCode] = useState('PI_AI_ERROR')
  const [tryMessage, setTryMessage] = useState('')
  const [simulation, setSimulation] = useState<SimulationView>(null)
  /** 每个字段显式切换过的编辑模式；没切换过时按值推断（见 `isCustomField`）。 */
  const [customFields, setCustomFields] = useState<Readonly<Record<string, boolean>>>({})

  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 还没落盘的那一份：卸载时补写一次，避免「改完立刻切标签」把改动一起丢掉。 */
  const pendingPrefs = useRef<RetryPrefs | null>(null)
  /** 串行化写请求：先发的先落盘，避免较慢的旧请求盖掉新配置。 */
  const saveChain = useRef<Promise<void>>(Promise.resolve())

  // 进入卡片时读一次 Host 上的规则与最近触发；卸载时收掉待落盘的定时器。
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const loaded = await loadRetryPrefs()
      if (cancelled) return
      if (loaded === null) {
        setLoadFailed(true)
        return
      }
      setPrefs(loaded.prefs)
      const records = await loadRetryEvents()
      if (cancelled) return
      if (records === null) {
        setEventsFailed(true)
        return
      }
      setEvents(records)
    })()
    return () => {
      cancelled = true
      if (saveTimer.current === null) return
      clearTimeout(saveTimer.current)
      saveTimer.current = null
      const pending = pendingPrefs.current
      if (pending !== null) void saveRetryPrefs(pending)
    }
  }, [])

  /**
   * 立即更新本地状态，并把整份配置防抖推给 Host。
   *
   * 不把 Host 的返回值写回状态：它只是同一份数据的收敛结果，回写会在「请求在
   * 路上时又开始编辑」的瞬间把用户刚敲的字盖掉；界面提交的值本来就落在合法
   * 区间内，收敛不会改变它。
   * @param next 新的完整配置。
   */
  const commit = (next: RetryPrefs): void => {
    setPrefs(next)
    pendingPrefs.current = next
    setSaveState('saving')
    if (saveTimer.current !== null) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null
      pendingPrefs.current = null
      saveChain.current = saveChain.current.then(async () => {
        const saved = await saveRetryPrefs(next)
        setSaveState(saved === null ? 'failed' : 'saved')
      })
    }, SAVE_DEBOUNCE_MS)
  }

  /**
   * 改一条规则的若干字段。
   * @param id 规则 id。
   * @param patch 要覆盖的字段。
   */
  const updateRule = (id: string, patch: Partial<RetryRule>): void => {
    if (prefs === null) return
    commit({ ...prefs, rules: prefs.rules.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)) })
  }

  /**
   * 删掉一条规则。
   * @param id 规则 id。
   */
  const removeRule = (id: string): void => {
    if (prefs === null) return
    commit({ ...prefs, rules: prefs.rules.filter((rule) => rule.id !== id) })
  }

  /**
   * 某个字段当前是不是「自定义」模式。
   *
   * 显式切换过就以那次为准；否则按值推断——值不在常用列表里（且非空）说明是
   * 以前手输的，直接进自定义模式，免得下拉里显示成另一个码。
   * @param rule 规则。
   * @param field `code`（失败码）或 `match`（文案）。
   * @returns 需要渲染输入框时返回 true。
   */
  const isCustomField = (rule: RetryRule, field: 'code' | 'match'): boolean => {
    const explicit = customFields[`${rule.id}:${field}`]
    if (explicit !== undefined) return explicit
    const value = field === 'code' ? rule.code : rule.match
    if (value === '') return false
    return !(field === 'code' ? CODE_PRESETS : MATCH_PRESETS).includes(value)
  }

  /**
   * 记住某个字段切换到了哪种编辑模式。
   * @param rule 规则。
   * @param field `code` 或 `match`。
   * @param custom 是否自定义模式。
   */
  const markCustom = (rule: RetryRule, field: 'code' | 'match', custom: boolean): void => {
    setCustomFields((current) => ({ ...current, [`${rule.id}:${field}`]: custom }))
  }

  /**
   * 从自定义模式切回下拉。
   *
   * 手输的值不在下拉里，切回去必须先落成一个合法选项，否则受控 select 没有
   * 匹配项会显示空白。失败码回落到 `PI_AI_ERROR`（最常见的兜底码），文案回落到
   * 「任意」，两者都在界面上可见。
   * @param rule 规则。
   * @param field `code` 或 `match`。
   */
  const backToPresets = (rule: RetryRule, field: 'code' | 'match'): void => {
    markCustom(rule, field, false)
    if (field === 'code') {
      if (rule.code !== '' && !CODE_PRESETS.includes(rule.code)) {
        updateRule(rule.id, { code: CODE_PRESETS[0] ?? '' })
      }
      return
    }
    if (rule.match !== '' && !MATCH_PRESETS.includes(rule.match)) {
      updateRule(rule.id, { match: '' })
    }
  }

  /** 在列表末尾加一条默认规则。 */
  const addRule = (): void => {
    if (prefs === null) return
    commit({ ...prefs, rules: [...prefs.rules, newRetryRule()] })
  }

  /** 重新拉取最近触发（真实失败之后点一下就能看到）。 */
  const refreshEvents = (): void => {
    void (async () => {
      const records = await loadRetryEvents()
      if (records === null) {
        setEventsFailed(true)
        return
      }
      setEventsFailed(false)
      setEvents(records)
    })()
  }

  /** 清空 Host 内存里的重试记录，并把本地列表一起清掉。 */
  const clearEvents = (): void => {
    void (async () => {
      const cleared = await clearRetryEvents()
      if (!cleared) {
        setEventsFailed(true)
        return
      }
      setEventsFailed(false)
      setEvents([])
    })()
  }

  /** 用输入框里的码与文案试算一次，把结论写到按钮旁边。 */
  const runSimulation = (): void => {
    void (async () => {
      const result = await simulateRetry(tryCode, tryMessage)
      if (result === null) {
        setSimulation({ kind: 'failed' })
        return
      }
      setSimulation(result.matched === null ? { kind: 'none' } : { kind: 'matched', value: result.matched })
    })()
  }

  /**
   * 试算结论的展示文案。
   * @returns 一行为空的说明文字。
   */
  const simulationText = (): string => {
    if (simulation === null) return t('try.idle')
    if (simulation.kind === 'failed') return t('try.failed')
    if (simulation.kind === 'none') return t('try.none')
    return t('try.matched', {
      id: simulation.value.ruleId,
      delay: String(secondsOf(simulation.value.delayMs)),
    })
  }

  /**
   * 保存状态那行小字。
   * @returns 文案；`idle` 时不显示内容。
   */
  const saveText = (): string => {
    if (saveState === 'saving') return t('status.saving')
    if (saveState === 'saved') return t('status.saved')
    if (saveState === 'failed') return t('status.saveFailed')
    return ''
  }

  // 还没读到 Host 上的配置：只给一行说明，不渲染半张空卡片。
  if (prefs === null) {
    return h(SettingsRow, {
      label: t('status.loading'),
      hint: loadFailed ? t('status.loadFailed') : t('note.wait'),
    })
  }

  return h(
    React.Fragment,
    null,
    h(
      SettingsRow,
      { hero: true, label: t('guard.enabled'), hint: t('guard.enabledHint') },
      h(SettingsSwitch, {
        label: t('guard.enabled'),
        checked: prefs.enabled,
        onChange: (value: boolean) => {
          commit({ ...prefs, enabled: value })
        },
      }),
    ),
    h('p', { className: 'fh-rg-note' }, t('note.wait')),
    h(
      SettingsGroup,
      { title: t('group.rules') },
      prefs.rules.length === 0 ? h('p', { className: 'fh-rg-empty' }, t('rules.empty')) : null,
      prefs.rules.map((rule, index) =>
        h(
          'div',
          {
            key: rule.id,
            className: 'fh-rg-rule',
            'data-on': rule.enabled ? 'true' : 'false',
          },
          h(
            'div',
            { className: 'fh-rg-rule-head' },
            h('span', { className: 'fh-rg-rule-title' }, t('rule.title', { n: String(index + 1) })),
            h('span', { className: 'fh-rg-rule-code' }, rule.code === '' ? t('rule.anyCode') : rule.code),
            h(SettingsSwitch, {
              label: t('rule.enabled'),
              checked: rule.enabled,
              onChange: (value: boolean) => {
                updateRule(rule.id, { enabled: value })
              },
            }),
            h(
              SettingsButton,
              {
                variant: 'danger',
                title: t('rule.remove'),
                onClick: () => {
                  removeRule(rule.id)
                },
              },
              t('rule.remove'),
            ),
          ),
          h(
            SettingsRow,
            { label: t('rule.code'), hint: t('rule.codeHint') },
            isCustomField(rule, 'code')
              ? h(
                  'div',
                  { className: 'fh-rg-inline' },
                  h(SettingsInput, {
                    label: t('rule.code'),
                    value: rule.code,
                    placeholder: 'PI_AI_ERROR',
                    maxLength: 40,
                    onChange: (value: string) => {
                      updateRule(rule.id, { code: value.toUpperCase() })
                    },
                  }),
                  h(
                    SettingsButton,
                    {
                      title: t('preset.back'),
                      onClick: () => {
                        backToPresets(rule, 'code')
                      },
                    },
                    t('preset.backShort'),
                  ),
                )
              : h(SettingsSelect, {
                  label: t('rule.code'),
                  value: rule.code,
                  options: [
                    { value: '', label: t('preset.any') },
                    ...CODE_PRESETS.map((code) => ({ value: code, label: code })),
                    { value: CUSTOM_CHOICE, label: t('preset.custom') },
                  ],
                  onChange: (value: string) => {
                    if (value === CUSTOM_CHOICE) {
                      markCustom(rule, 'code', true)
                      return
                    }
                    updateRule(rule.id, { code: value })
                  },
                }),
          ),
          h(
            SettingsRow,
            { label: t('rule.match'), hint: t('rule.matchHint') },
            isCustomField(rule, 'match')
              ? h(
                  'div',
                  { className: 'fh-rg-inline' },
                  h(SettingsInput, {
                    label: t('rule.match'),
                    value: rule.match,
                    placeholder: 'concurrency limit',
                    maxLength: 200,
                    onChange: (value: string) => {
                      updateRule(rule.id, { match: value })
                    },
                  }),
                  h(
                    SettingsButton,
                    {
                      title: t('preset.back'),
                      onClick: () => {
                        backToPresets(rule, 'match')
                      },
                    },
                    t('preset.backShort'),
                  ),
                )
              : h(SettingsSelect, {
                  label: t('rule.match'),
                  value: rule.match,
                  options: [
                    { value: '', label: t('preset.any') },
                    ...MATCH_PRESETS.map((match) => ({ value: match, label: match })),
                    { value: CUSTOM_CHOICE, label: t('preset.custom') },
                  ],
                  onChange: (value: string) => {
                    if (value === CUSTOM_CHOICE) {
                      markCustom(rule, 'match', true)
                      return
                    }
                    updateRule(rule.id, { match: value })
                  },
                }),
          ),
          h(
            SettingsRow,
            { label: t('rule.maxRetries'), hint: t('rule.maxRetriesHint') },
            h(SettingsStepper, {
              label: t('rule.maxRetries'),
              value: rule.maxRetries,
              min: 0,
              max: RETRY_LIMITS.maxRetries,
              onChange: (value: number) => {
                updateRule(rule.id, { maxRetries: value })
              },
            }),
          ),
          h(
            SettingsRow,
            { label: t('rule.initialDelay'), hint: t('rule.initialDelayHint') },
            h(SettingsStepper, {
              label: t('rule.initialDelay'),
              value: secondsOf(rule.initialDelayMs),
              min: RETRY_LIMITS.initialDelaySec.min,
              max: RETRY_LIMITS.initialDelaySec.max,
              step: 1,
              unit: t('unit.seconds'),
              onChange: (value: number) => {
                // 首次等待不能长过封顶等待，否则第一次退避就会越界。
                updateRule(rule.id, {
                  initialDelayMs: value * 1000,
                  maxDelayMs: Math.max(rule.maxDelayMs, value * 1000),
                })
              },
            }),
          ),
          h(
            SettingsRow,
            { label: t('rule.maxDelay'), hint: t('rule.maxDelayHint') },
            h(SettingsStepper, {
              label: t('rule.maxDelay'),
              value: secondsOf(rule.maxDelayMs),
              min: RETRY_LIMITS.maxDelaySec.min,
              max: RETRY_LIMITS.maxDelaySec.max,
              step: 10,
              unit: t('unit.seconds'),
              onChange: (value: number) => {
                updateRule(rule.id, { maxDelayMs: Math.max(value * 1000, rule.initialDelayMs) })
              },
            }),
          ),
        ),
      ),
      h(
        'div',
        { className: 'fh-rg-actions' },
        h(SettingsButton, { variant: 'soft', onClick: addRule }, t('rule.add')),
      ),
    ),
    h(
      SettingsGroup,
      { title: t('group.try') },
      h(
        SettingsRow,
        { label: t('try.code'), hint: t('try.codeHint') },
        h(SettingsInput, {
          label: t('try.code'),
          value: tryCode,
          placeholder: 'PI_AI_ERROR',
          maxLength: 40,
          onChange: (value: string) => {
            setTryCode(value.toUpperCase())
            setSimulation(null)
          },
        }),
      ),
      h(
        SettingsRow,
        { label: t('try.message'), hint: t('try.messageHint') },
        h(SettingsInput, {
          label: t('try.message'),
          value: tryMessage,
          placeholder: 'Concurrency limit exceeded for user',
          maxLength: 200,
          onChange: (value: string) => {
            setTryMessage(value)
            setSimulation(null)
          },
        }),
      ),
      h(
        SettingsRow,
        { label: t('try.runAction'), hint: simulationText() },
        h(SettingsButton, { variant: 'soft', onClick: runSimulation }, t('try.runAction')),
      ),
    ),
    h(
      SettingsGroup,
      { title: t('group.recent') },
      h(
        SettingsRow,
        { label: t('recent.title'), hint: t('recent.hint') },
        h(
          'div',
          { className: 'fh-rg-actions' },
          h(SettingsButton, { onClick: refreshEvents }, t('recent.refresh')),
          h(SettingsButton, { onClick: clearEvents }, t('recent.clear')),
        ),
      ),
      eventsFailed
        ? h('p', { className: 'fh-rg-empty' }, t('recent.failed'))
        : events.length === 0
          ? h('p', { className: 'fh-rg-empty' }, t('recent.empty'))
          : h(
              'ul',
              { className: 'fh-rg-events' },
              events.map((event) =>
                h(
                  'li',
                  { key: `${event.time}-${event.ruleId}-${event.attempt}`, className: 'fh-rg-event' },
                  h('span', { className: 'fh-rg-event-time' }, clockOf(event.time)),
                  h('span', { className: 'fh-rg-event-code' }, event.code),
                  h('span', { className: 'fh-rg-event-message' }, event.message),
                  h(
                    'span',
                    { className: 'fh-rg-event-meta' },
                    t('recent.row', {
                      attempt: String(event.attempt),
                      max: String(event.maxRetries),
                      delay: String(secondsOf(event.delayMs)),
                    }),
                  ),
                ),
              ),
            ),
    ),
    h('p', { className: 'fh-rg-status' }, saveText()),
  )
}

/** 供 `main.ts` 的 SETTINGS 清单登记。 */
export const retryGuardSettings: SettingsItemDescriptor = {
  id: RETRY_GUARD_ID,
  order: 40,
  locale: { ns: RETRY_GUARD_NS, dicts: { zh, en } },
  styles,
  component: RetryGuardSettings,
  icon: SettingsLoopIcon,
  tone: 'violet',
}
