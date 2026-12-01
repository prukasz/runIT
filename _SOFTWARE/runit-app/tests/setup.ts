import { afterEach, beforeEach, vi } from 'vitest'

/* Every unit test runs on fake timers (CLAUDE.md "Unit tests are FIRST"): no time passes by itself; a test lets it
 * pass with `elapse` or waits for a state with `until` (tests/backend/fakes.ts), both on the fake clock. */
beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})
