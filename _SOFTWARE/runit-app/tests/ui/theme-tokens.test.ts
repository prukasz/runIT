import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

/*
 * Single source of truth guard for theme.css:
 * - No hardcoded colors (#hex, rgb/rgba/hsl/hsla, literal white/black) outside src/ui/styles/theme.css.
 * - No hardcoded font families outside src/ui/styles/theme.css (always use var(--font-sans), var(--font-mono), or inherit).
 * - No theme-light / theme-dark / color-scheme declarations outside src/ui/styles/theme.css.
 * - No hardcoded hex/rgb colors in .tsx UI files.
 */

const SRC = resolve(__dirname, '..', '..', 'src')
const THEME_CSS = resolve(SRC, 'ui', 'styles', 'theme.css')

const walk = (dir: string, ext: string): string[] => readdirSync(dir).flatMap((name) => {
  const full = join(dir, name)
  return statSync(full).isDirectory() ? walk(full, ext) : full.endsWith(ext) ? [full] : []
})

/** Strips /* ... *\/ comments so comments never trigger false positives. */
const stripCssComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))

const rel = (file: string) => relative(SRC, file).split(sep).join('/')

describe('single source of truth for colors, fonts and themes (theme.css)', () => {
  const otherCss = walk(SRC, '.css').filter((f) => resolve(f) !== THEME_CSS)

  it('no CSS file outside theme.css hardcodes colors', () => {
    const colorPattern = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|(?<![-\w])(?:white|black|red|blue|green|orange|yellow|purple|gray|grey|cyan|magenta)(?![-\w])/i
    const findings = otherCss.flatMap((file) =>
      stripCssComments(readFileSync(file, 'utf8'))
        .split(/\r?\n/)
        .flatMap((line, i) => (colorPattern.test(line) ? [`${rel(file)}:${i + 1}: ${line.trim()}`] : [])),
    )
    expect(findings).toEqual([])
  })

  it('no CSS file outside theme.css hardcodes font families', () => {
    const fontPattern = /\b(?:ui-monospace|monospace|system-ui|sans-serif|serif|Consolas|Segoe UI|Roboto)\b/i
    const findings = otherCss.flatMap((file) =>
      stripCssComments(readFileSync(file, 'utf8'))
        .split(/\r?\n/)
        .flatMap((line, i) => (fontPattern.test(line) ? [`${rel(file)}:${i + 1}: ${line.trim()}`] : [])),
    )
    expect(findings).toEqual([])
  })

  it('only theme.css declares color-scheme or .theme-light / .theme-dark rules', () => {
    const themePattern = /\bcolor-scheme\s*:|\.theme-(?:light|dark)\b/
    const findings = otherCss.flatMap((file) =>
      stripCssComments(readFileSync(file, 'utf8'))
        .split(/\r?\n/)
        .flatMap((line, i) => (themePattern.test(line) ? [`${rel(file)}:${i + 1}: ${line.trim()}`] : [])),
    )
    expect(findings).toEqual([])
  })

  it('no TSX UI file hardcodes hex or rgb/hsl colors', () => {
    const tsxColorPattern = /['"`]\s*(?:#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\()/
    const findings = walk(SRC, '.tsx').flatMap((file) =>
      readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .flatMap((line, i) => (tsxColorPattern.test(line) ? [`${rel(file)}:${i + 1}: ${line.trim()}`] : [])),
    )
    expect(findings).toEqual([])
  })
})
