import { describe, expect, it } from 'vitest'
import { formatMm, lenToMm, mmToLen } from './units'

describe('units', () => {
  it('converts mm to 0.1 mm integers', () => {
    expect(mmToLen(600)).toBe(6000)
    expect(mmToLen(3)).toBe(30)
    expect(mmToLen(0.15)).toBe(2)
    expect(Number.isInteger(mmToLen(12.34))).toBe(true)
  })

  it('round-trips and formats', () => {
    expect(lenToMm(mmToLen(1220))).toBe(1220)
    expect(formatMm(6000)).toBe('600')
    expect(formatMm(6005)).toBe('600.5')
  })
})
