/**
 * 「输入框高度」的设置面板：总开关、当前高度、固定高度与恢复自动。
 *
 * 四行分别回答一个问题：开不开、现在多高、固定成多高、怎么回到自动。
 * 拖动把手是最快的操作方式，但设置页必须能给出一个**不用指针也能改**的入口
 * （步进器），以及一个不会被误触的「恢复自动」。卡片框架与 `.fh-set-*` 样式由
 * 「功能集」页壳提供。
 */

import { COMPOSER_HEIGHT_AUTO_BASE, COMPOSER_HEIGHT_MIN, composerHeightMax } from './height'
import {
  readComposerResizePreferences,
  resetComposerResizePreferences,
  writeComposerResizePreferences,
  type ComposerResizePreferences,
} from './preferences'
import {
  SettingsButton,
  SettingsGroup,
  SettingsRow,
  SettingsStepper,
  SettingsSwitch,
} from '../../lib/settings-controls'
import { SettingsResizeIcon } from '../../lib/settings-icons'
import { COMPOSER_RESIZE_NS } from './index'
import { en, zh } from './locale'
import type { SettingsItemDescriptor } from '../../types'
import type { ReactElement } from 'react'

const { useState } = React

/**
 * 取当前视口允许的最大高度（与拖动时同一个口径）。
 * @returns 上限（px）。
 */
function maxHeight(): number {
  return composerHeightMax(typeof window === 'undefined' ? undefined : window.innerHeight)
}

/**
 * 输入框高度的设置面板。
 * @param props 本功能的翻译函数。
 * @returns 总开关 + 高度分组 + 恢复自动。
 */
export function ComposerResizeSettings(props: FeatureSettingsProps): ReactElement {
  const { t } = props
  const [prefs, setPrefs] = useState<ComposerResizePreferences>(readComposerResizePreferences)
  const max = maxHeight()

  /** 改写一个偏好并整体写回，保证存储里是一份完整偏好。 */
  const update = (patch: Partial<ComposerResizePreferences>): void => {
    setPrefs(writeComposerResizePreferences({ ...prefs, ...patch }))
  }

  /** 清除固定高度：输入框回到宿主默认的随内容增长。 */
  const reset = (): void => {
    setPrefs(resetComposerResizePreferences())
  }

  const current =
    prefs.height === null
      ? t('settings.currentAuto')
      : t('settings.currentFixed', { px: String(prefs.height) })

  return h(
    React.Fragment,
    null,
    h(
      SettingsRow,
      { hero: true, label: t('settings.enabled'), hint: t('settings.enabledHint') },
      h(SettingsSwitch, {
        label: t('settings.enabled'),
        checked: prefs.enabled,
        onChange: (value: boolean) => {
          update({ enabled: value })
        },
      }),
    ),
    h(
      SettingsGroup,
      { title: t('group.height') },
      h(
        SettingsRow,
        { label: t('settings.current'), hint: t('settings.currentHint') },
        h('span', { className: 'fh-cr-state', 'data-fixed': prefs.height !== null }, current),
      ),
      h(
        SettingsRow,
        {
          label: t('settings.fixed'),
          hint: t('settings.fixedHint', { min: String(COMPOSER_HEIGHT_MIN), max: String(max) }),
        },
        h(SettingsStepper, {
          label: t('settings.fixed'),
          // 「自动」时步进器从宿主的 14 行默认值起步：按一下就从这个高度开始固定，
          // 不会突然跳到一个与当前观感无关的数字。
          value: prefs.height ?? COMPOSER_HEIGHT_AUTO_BASE,
          min: COMPOSER_HEIGHT_MIN,
          max,
          step: 8,
          unit: t('unit.px'),
          onChange: (value: number) => {
            update({ height: value })
          },
        }),
      ),
      h(
        SettingsRow,
        { label: t('settings.reset'), hint: t('settings.resetHint') },
        h(
          SettingsButton,
          {
            onClick: reset,
            disabled: prefs.height === null,
          },
          t('settings.reset'),
        ),
      ),
    ),
  )
}

/** 供 `main.ts` 的 SETTINGS 清单登记。 */
export const composerResizeSettings: SettingsItemDescriptor = {
  id: 'composer-resize',
  order: 27,
  locale: { ns: COMPOSER_RESIZE_NS, dicts: { zh, en } },
  component: ComposerResizeSettings,
  icon: SettingsResizeIcon,
  tone: 'blue',
}
