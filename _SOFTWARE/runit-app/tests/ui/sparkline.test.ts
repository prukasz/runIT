import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Sparkline } from '../../src/ui/components/Sparkline/Sparkline'

const draw = (marks?: Parameters<typeof Sparkline>[0]['marks']) =>
  renderToStaticMarkup(createElement(Sparkline, { points: [{ x: 0, y: 1 }], min: 0, max: 1, label: 'pin', size: 'panel', axis: { start: '−30 s', end: 'now' }, ...(marks ? { marks } : {}) }))

describe('a drawing with marks', () => {
  it('draws a line per mark in its kind\'s colour and a legend of the kinds with their counts, no text on the drawing', () => {
    const html = draw([{ x: 0.2, label: 'Rising edge' }, { x: 0.5, label: 'Falling edge' }, { x: 0.7, label: 'Rising edge' }, { x: 1.5, label: 'Rising edge' }])
    expect(html.match(/class="sparkline-mark /g)).toHaveLength(3)  // the one past now is not drawn
    expect(html).toContain('Falling edge × 1')
    expect(html).toContain('Rising edge × 2')
    expect(html).toMatch(/sparkline-legend-item is-tone-0">Falling edge/)
  })

  it('has the time axis under the drawing, with or without marks, and no legend item with no mark', () => {
    for (const html of [draw([]), draw()]) {
      expect(html).toMatch(/sparkline-axis"><span>−30 s<\/span>.*<span>now<\/span>/)
      expect(html).not.toContain('sparkline-legend-item')
    }
  })
})
