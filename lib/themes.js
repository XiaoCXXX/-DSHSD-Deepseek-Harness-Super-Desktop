'use strict'

// 客户端主题数据 —— 主题 id 与 DSH 侧主题包（dsh-theme-pack）**必须一致**，
// 一次切换同时驱动两个平面：客户端界面（renderer/theme-tokens.css，由生成器产出）
// 与 DSH Web 界面（主题包覆盖 --dsw-alias-*）。
//
// 每套主题给出 22 个角色 + panelBg（悬浮条底色，可半透明）。默认主题是
// `dsh-white-blue`：白底 + 蓝强调，即「DSH 原生白蓝」。
//
// 客户端 CSS 令牌由 rolesToTokens() 映射；生成器 tools/gen-theme-css.js 用它产出
// renderer/theme-tokens.css。

const DEFAULT_THEME_ID = 'dsh-white-blue'

/** DSH 侧合法的主题 id（与 dsh-theme-pack/lib/themes.js 对齐）。 */
const THEME_IDS = ['dsh-white-blue', 'dsh-dark', 'ice', 'ocean', 'midnight', 'contrast']

const THEMES = [
  {
    id: 'dsh-white-blue',
    label: 'DSH 原生白蓝',
    colorScheme: 'light',
    panelBg: 'rgba(255, 255, 255, .90)',
    palette: {
      pageBg: '#FFFFFF',
      surface1: '#FFFFFF',
      surface2: '#F5F6F7',
      surface3: '#EBEEF2',
      textPrimary: '#0F1115',
      textSecondary: '#61666B',
      textMuted: '#81858C',
      textAccent: '#2F4C8F',
      borderSubtle: '#EEF0F4',
      border: '#E1E5EE',
      borderStrong: '#CAD2DB',
      hoverBg: '#F1F3F5',
      activeBg: '#E4EDFD',
      brand: '#4176E6',
      brandSoft: '#EDF3FE',
      success: '#16A34A',
      warning: '#DD8629',
      danger: '#DC2626',
      info: '#4176E6',
      sidebarFill: '#F5F6F7',
      scrollThumb: '#DCDCDC',
      scrollThumbHover: '#C2C6CC',
    },
  },
  {
    id: 'dsh-dark',
    label: 'DSH 原生暗色',
    colorScheme: 'dark',
    panelBg: 'rgba(35, 35, 36, .88)',
    palette: {
      pageBg: '#151517',
      surface1: '#232324',
      surface2: '#2C2C2E',
      surface3: '#353638',
      textPrimary: '#F9FAFB',
      textSecondary: '#CFD3D6',
      textMuted: '#979DA6',
      textAccent: '#7AAAFF',
      borderSubtle: '#2B2C2F',
      border: '#35373C',
      borderStrong: '#474A52',
      hoverBg: '#353638',
      activeBg: '#283142',
      brand: '#5686FE',
      brandSoft: '#232C3F',
      success: '#4ED17E',
      warning: '#F7AD31',
      danger: '#F25A5A',
      info: '#7AAAFF',
      sidebarFill: '#1B1B1C',
      scrollThumb: '#3C3C3D',
      scrollThumbHover: '#545557',
    },
  },
  {
    id: 'ice',
    label: '冰蓝',
    colorScheme: 'light',
    panelBg: 'rgba(255, 255, 255, .90)',
    palette: {
      pageBg: '#F7FBFF',
      surface1: '#FFFFFF',
      surface2: '#EDF5FC',
      surface3: '#E2EFFA',
      textPrimary: '#12283A',
      textSecondary: '#4A6B84',
      textMuted: '#86A3B8',
      textAccent: '#0E7FD8',
      borderSubtle: '#E8F1F8',
      border: '#D6E6F2',
      borderStrong: '#B6D2E8',
      hoverBg: '#EAF4FC',
      activeBg: '#DCEDFA',
      brand: '#0E7FD8',
      brandSoft: '#D9EEFB',
      success: '#2E9E6B',
      warning: '#C98A16',
      danger: '#D8544F',
      info: '#2F8FD8',
      sidebarFill: '#F1F8FD',
      scrollThumb: '#C6DCEB',
      scrollThumbHover: '#A9C9DE',
    },
  },
  {
    id: 'ocean',
    label: '深海',
    colorScheme: 'dark',
    panelBg: 'rgba(14, 42, 62, .90)',
    palette: {
      pageBg: '#0B2233',
      surface1: '#0E2A3E',
      surface2: '#123449',
      surface3: '#17405A',
      textPrimary: '#E6F2FA',
      textSecondary: '#9FC0D4',
      textMuted: '#6E93A8',
      textAccent: '#4FD1E0',
      borderSubtle: '#16405A',
      border: '#1D4C69',
      borderStrong: '#2A6488',
      hoverBg: '#16405A',
      activeBg: '#1D4C69',
      brand: '#2FA8C9',
      brandSoft: '#123E52',
      success: '#3FBF8F',
      warning: '#E0B24C',
      danger: '#EC6A66',
      info: '#4FB8E0',
      sidebarFill: '#0C2839',
      scrollThumb: '#275A78',
      scrollThumbHover: '#35708F',
    },
  },
  {
    id: 'midnight',
    label: '午夜',
    colorScheme: 'dark',
    panelBg: 'rgba(11, 18, 32, .90)',
    palette: {
      pageBg: '#070B16',
      surface1: '#0B1220',
      surface2: '#111A2C',
      surface3: '#17233A',
      textPrimary: '#EAF0FF',
      textSecondary: '#A9B6D6',
      textMuted: '#7482A6',
      textAccent: '#8FA8FF',
      borderSubtle: '#17203A',
      border: '#1F2B49',
      borderStrong: '#2C3C63',
      hoverBg: '#16203A',
      activeBg: '#1E2A49',
      brand: '#5B7BFF',
      brandSoft: '#16204A',
      success: '#4ED2A0',
      warning: '#EDC25E',
      danger: '#FF6F7D',
      info: '#62B6FF',
      sidebarFill: '#090F1C',
      scrollThumb: '#26314F',
      scrollThumbHover: '#35456B',
    },
  },
  {
    id: 'contrast',
    label: '高对比',
    colorScheme: 'light',
    panelBg: 'rgba(255, 255, 255, .98)',
    palette: {
      pageBg: '#FFFFFF',
      surface1: '#FFFFFF',
      surface2: '#F2F2F2',
      surface3: '#E6E6E6',
      textPrimary: '#000000',
      textSecondary: '#1F1F1F',
      textMuted: '#4A4A4A',
      textAccent: '#0033CC',
      borderSubtle: '#BFBFBF',
      border: '#8A8A8A',
      borderStrong: '#000000',
      hoverBg: '#E6E6E6',
      activeBg: '#CCCCCC',
      brand: '#0033CC',
      brandSoft: '#D6E0FF',
      success: '#006B2D',
      warning: '#8A5A00',
      danger: '#B3001B',
      info: '#004C99',
      sidebarFill: '#F7F7F7',
      scrollThumb: '#767676',
      scrollThumbHover: '#4A4A4A',
    },
  },
]

/** 按 id 取主题；未知 id 回落默认（与 main.js 的校验保持一致）。 */
function getTheme(id) {
  return THEMES.find((t) => t.id === id) || THEMES.find((t) => t.id === DEFAULT_THEME_ID)
}

/** 归一化任意输入为主题 id（非法值一律回落到默认主题）。 */
function normalizeThemeId(id) {
  return THEMES.some((t) => t.id === id) ? id : DEFAULT_THEME_ID
}

/**
 * 角色 → 客户端 CSS 令牌。客户端界面的令牌名与 DSH 侧不同，但都由同一份角色色板驱动，
 * 因此两个平面不会跑偏。
 * @param {Record<string,string>} p 角色色板
 * @param {string} panelBg 悬浮条底色（可半透明）
 * @param {'light'|'dark'} [colorScheme] 主题明暗基底
 * @returns {Record<string,string>}
 */
function rolesToTokens(p, panelBg, colorScheme = 'light') {
  const dark = colorScheme === 'dark'
  return {
    '--c-page': p.pageBg,
    '--c-panel': panelBg,
    '--c-panel-glass': panelBg,
    '--c-surface': p.surface2,
    '--c-surface-2': p.surface2,
    '--c-surface-3': p.surface3,
    '--c-item-bg': p.surface1,
    '--c-border': p.border,
    '--c-border-soft': p.borderSubtle,
    '--c-border-strong': p.borderStrong,
    '--c-hairline': dark ? 'rgba(255, 255, 255, .10)' : 'rgba(15, 17, 21, .08)',
    '--c-hairline-strong': dark ? 'rgba(255, 255, 255, .18)' : 'rgba(15, 17, 21, .16)',
    '--c-text': p.textPrimary,
    '--c-text-dim': p.textSecondary,
    '--c-text-mute': p.textMuted,
    '--c-accent': p.brand,
    '--c-accent-strong': p.textAccent,
    '--c-accent-soft': p.brandSoft,
    '--c-success': p.success,
    '--c-warning': p.warning,
    '--c-danger': p.danger,
    '--c-success-soft': `color-mix(in srgb, ${p.success} ${dark ? '16%' : '11%'}, transparent)`,
    '--c-warning-soft': `color-mix(in srgb, ${p.warning} ${dark ? '16%' : '12%'}, transparent)`,
    '--c-danger-soft': `color-mix(in srgb, ${p.danger} ${dark ? '16%' : '10%'}, transparent)`,
    '--c-btn': p.surface2,
    '--c-btn-border': p.border,
    '--c-btn-hover': p.hoverBg,
    '--c-hover-soft': dark ? 'rgba(255, 255, 255, .07)' : 'rgba(38, 49, 72, .055)',
    '--c-cta-bg': dark ? `color-mix(in srgb, ${p.brand} 72%, ${p.surface1})` : p.textPrimary,
    '--c-cta-hover': dark ? `color-mix(in srgb, ${p.brand} 88%, ${p.surface1})` : `color-mix(in srgb, ${p.textPrimary} 84%, ${p.brand})`,
    '--c-cta-text': dark ? '#F3F6FC' : p.pageBg,
    '--c-btn-primary-bg': dark ? `color-mix(in srgb, ${p.brand} 64%, ${p.surface1})` : p.brand,
    '--c-btn-primary-hover': dark ? `color-mix(in srgb, ${p.brand} 78%, ${p.surface1})` : `color-mix(in srgb, ${p.brand} 88%, #000)`,
    '--c-btn-primary-border': dark ? `color-mix(in srgb, ${p.brand} 58%, rgba(255, 255, 255, .14))` : p.brand,
    '--c-btn-primary-text': dark ? '#F3F6FC' : '#FFFFFF',
    '--c-switch-on': dark ? `color-mix(in srgb, ${p.brand} 62%, ${p.surface1})` : p.brand,
    '--c-switch-off': dark ? `color-mix(in srgb, ${p.borderStrong} 76%, ${p.surface1})` : p.borderStrong,
    '--c-badge-grad-end': dark ? `color-mix(in srgb, ${p.brand} 52%, ${p.surface2})` : `color-mix(in srgb, ${p.brand} 70%, #8FB4FF)`,
    '--c-input-bg': p.surface1,
    '--c-logs-bg': dark ? p.sidebarFill : '#F9FAFB',
    '--c-code-bg': dark ? p.sidebarFill : '#F9FAFB',
    '--c-scroll': p.scrollThumb,
    '--c-scroll-hover': p.scrollThumbHover,
    '--c-thumb-bg': dark ? '#DCE2EE' : '#FFFFFF',
    '--c-active-item-bg': p.activeBg,
    '--c-active-item-border': p.brand,
    '--c-tag-border': p.brand,
    '--c-tag-text': p.textAccent,
    '--c-primary-bg': p.brandSoft,
    '--c-primary-border': p.brand,
    '--c-primary-text': p.textAccent,
    '--c-danger-btn-bg': `color-mix(in srgb, ${p.danger} ${dark ? '15%' : '8%'}, ${p.surface1})`,
    '--c-danger-btn-border': `color-mix(in srgb, ${p.danger} 45%, ${p.border})`,
    '--c-danger-btn-text': p.danger,
    '--c-focus-ring': `color-mix(in srgb, ${p.brand} 32%, transparent)`,
    '--c-hero-glow': `color-mix(in srgb, ${p.brand} ${dark ? '14%' : '8%'}, transparent)`,
    '--c-bar-shadow': dark
      ? '0 0 0 0.5px rgba(255, 255, 255, .14), 0 12px 34px rgba(0, 0, 0, .52), 0 3px 10px rgba(0, 0, 0, .34)'
      : '0 0 0 0.5px rgba(15, 17, 21, .10), 0 12px 34px rgba(15, 23, 42, .12), 0 3px 10px rgba(15, 23, 42, .05)',
    '--c-shadow': dark
      ? '0 0 0 0.5px rgba(255, 255, 255, .10), 0 6px 20px rgba(0, 0, 0, .38)'
      : '0 0 0 0.5px rgba(15, 17, 21, .08), 0 6px 20px rgba(15, 23, 42, .07)',
    '--c-elevation-bar': dark
      ? '0 0 0 0.5px rgba(255, 255, 255, .14), 0 10px 32px rgba(0, 0, 0, .48), 0 2px 8px rgba(0, 0, 0, .28)'
      : '0 0 0 0.5px rgba(15, 17, 21, .10), 0 10px 32px rgba(15, 23, 42, .10), 0 2px 8px rgba(15, 23, 42, .04)',
    '--c-elevation-card': dark
      ? '0 0 0 0.5px rgba(255, 255, 255, .09), 0 3px 12px rgba(0, 0, 0, .26)'
      : '0 0 0 0.5px rgba(15, 17, 21, .07), 0 3px 12px rgba(15, 23, 42, .04), 0 1px 3px rgba(15, 23, 42, .03)',
  }
}

/** 生成 renderer/theme-tokens.css 的内容（默认块 + 每主题覆盖块）。 */
function themeTokensCss() {
  const lines = [
    '/* 由 tools/gen-theme-css.js 生成，请勿手改。',
    ' * 数据源：lib/themes.js（与 DSH 侧 dsh-theme-pack 的角色色板一致）。',
    ' * 默认块 = DSH 原生白蓝；:root[data-theme] 与 body[data-theme] 共同覆盖其余主题，',
    ' * 让 <head> 阶段同步脚本在首帧绘制前即可命中暗色令牌，杜绝深色主题闪白。 */',
    '',
  ]
  const fallback = getTheme(DEFAULT_THEME_ID)
  lines.push(':root,')
  lines.push('body {')
  for (const [token, value] of Object.entries(rolesToTokens(fallback.palette, fallback.panelBg, fallback.colorScheme))) {
    lines.push(`  ${token}: ${value};`)
  }
  lines.push('  color-scheme: light;')
  lines.push('}')
  for (const theme of THEMES) {
    lines.push('')
    lines.push(`:root[data-theme="${theme.id}"],`)
    lines.push(`body[data-theme="${theme.id}"] {`)
    for (const [token, value] of Object.entries(rolesToTokens(theme.palette, theme.panelBg, theme.colorScheme))) {
      lines.push(`  ${token}: ${value};`)
    }
    lines.push(`  color-scheme: ${theme.colorScheme};`)
    lines.push('}')
  }
  lines.push('')
  return lines.join('\n')
}

/** 给渲染进程用的精简主题清单（id/label/colorScheme）。 */
function themeList() {
  return THEMES.map((t) => ({ id: t.id, label: t.label, colorScheme: t.colorScheme }))
}

module.exports = { THEMES, THEME_IDS, DEFAULT_THEME_ID, getTheme, normalizeThemeId, rolesToTokens, themeTokensCss, themeList }
