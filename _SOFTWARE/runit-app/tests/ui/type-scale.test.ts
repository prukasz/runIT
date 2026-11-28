import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/* The app's text sizes are the five of the type scale (src/ui/styles/theme.css): a font size in the CSS names one of them. */

const SRC = join(__dirname, '..', '..', 'src')
const cssFiles = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name)
  return statSync(path).isDirectory() ? cssFiles(path) : name.endsWith('.css') ? [path] : []
})

describe('the type scale', () => {
  it('every font size in the CSS is one of the scale', () => {
    const found = cssFiles(SRC).flatMap((file) => readFileSync(file, 'utf8').split(/\r?\n/).flatMap((line, i) =>
      /font-size:\s*[0-9.]+(px|rem|em|pt)|font:\s*(?:[0-9]{3}\s+)?[0-9.]+(px|rem|em|pt)/.test(line) ? [`${file}:${i + 1}`] : []))
    expect(found).toEqual([])
  })
})
