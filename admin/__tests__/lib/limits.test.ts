import {
  parseLimits,
  defaultLimits,
  serviceHostConfig,
  serviceMemoryMb,
  describeLimits,
  LimitsError,
  SERVICE_MEMORY_SHARE,
  NO_LIMITS,
} from '../../src/lib/limits'

// ── parseLimits ───────────────────────────────────────────────────────────────

describe('parseLimits', () => {
  it('accepts numbers and numeric strings', () => {
    expect(parseLimits({ memoryMb: 512, cpus: 0.5 })).toEqual({ memoryMb: 512, cpus: 0.5 })
    expect(parseLimits({ memoryMb: '1024', cpus: ' 2 ' })).toEqual({ memoryMb: 1024, cpus: 2 })
  })

  it.each([undefined, null, '', 0, '0'])('treats %p as no limit', (v) => {
    expect(parseLimits({ memoryMb: v, cpus: v })).toEqual(NO_LIMITS)
  })

  it('rejects memory below the minimum', () => {
    expect(() => parseLimits({ memoryMb: 128 })).toThrow(LimitsError)
  })

  it('rejects memory above the maximum', () => {
    expect(() => parseLimits({ memoryMb: 70000 })).toThrow(LimitsError)
  })

  it('rejects fractional memory', () => {
    expect(() => parseLimits({ memoryMb: 512.5 })).toThrow(/whole number/)
  })

  it('rejects non-numeric values', () => {
    expect(() => parseLimits({ memoryMb: 'lots' })).toThrow(/must be a number/)
    expect(() => parseLimits({ cpus: 'fast' })).toThrow(/must be a number/)
  })

  it('rejects CPU values out of range', () => {
    expect(() => parseLimits({ cpus: 0.05 })).toThrow(LimitsError)
    expect(() => parseLimits({ cpus: 65 })).toThrow(LimitsError)
    expect(() => parseLimits({ cpus: -1 })).toThrow(LimitsError)
  })
})

// ── defaultLimits ─────────────────────────────────────────────────────────────

describe('defaultLimits', () => {
  it('returns no limits when nothing is configured', () => {
    expect(defaultLimits({})).toEqual(NO_LIMITS)
  })

  it('reads TENANT_MEMORY_LIMIT_MB and TENANT_CPU_LIMIT', () => {
    expect(defaultLimits({ TENANT_MEMORY_LIMIT_MB: '384', TENANT_CPU_LIMIT: '0.5' }))
      .toEqual({ memoryMb: 384, cpus: 0.5 })
  })

  it('ignores an invalid value instead of failing', () => {
    expect(defaultLimits({ TENANT_MEMORY_LIMIT_MB: '12', TENANT_CPU_LIMIT: 'abc' }))
      .toEqual(NO_LIMITS)
  })

  it('keeps a valid value when the other one is invalid', () => {
    expect(defaultLimits({ TENANT_MEMORY_LIMIT_MB: '512', TENANT_CPU_LIMIT: 'abc' }))
      .toEqual({ memoryMb: 512, cpus: null })
  })
})

// ── serviceMemoryMb / serviceHostConfig ───────────────────────────────────────

describe('serviceHostConfig', () => {
  it('returns nothing when there are no limits', () => {
    expect(serviceHostConfig(undefined, 'auth')).toEqual({})
    expect(serviceHostConfig(NO_LIMITS, 'storage')).toEqual({})
  })

  it('splits the memory budget across services', () => {
    const limits = { memoryMb: 1000, cpus: null }
    expect(serviceMemoryMb(limits, 'auth')).toBe(200)
    expect(serviceMemoryMb(limits, 'rest')).toBe(300)
    expect(serviceMemoryMb(limits, 'storage')).toBe(500)
    expect(serviceHostConfig(limits, 'storage')).toEqual({ Memory: 500 * 1024 * 1024 })
  })

  it('never hands out more than the budget', () => {
    const limits = { memoryMb: 333, cpus: null }
    const total = (['auth', 'rest', 'storage'] as const)
      .reduce((sum, s) => sum + (serviceMemoryMb(limits, s) ?? 0), 0)
    expect(total).toBeLessThanOrEqual(333)
  })

  it('shares add up to the whole budget', () => {
    const sum = Object.values(SERVICE_MEMORY_SHARE).reduce((a, b) => a + b, 0)
    expect(sum).toBeCloseTo(1)
  })

  it('caps each service at the CPU limit', () => {
    expect(serviceHostConfig({ memoryMb: null, cpus: 0.5 }, 'rest')).toEqual({ NanoCpus: 500_000_000 })
    expect(serviceHostConfig({ memoryMb: null, cpus: 1.25 }, 'auth')).toEqual({ NanoCpus: 1_250_000_000 })
  })
})

// ── describeLimits ────────────────────────────────────────────────────────────

describe('describeLimits', () => {
  it('describes missing limits', () => {
    expect(describeLimits(undefined)).toBe('No limits')
    expect(describeLimits(NO_LIMITS)).toBe('No limits')
  })

  it('describes memory and CPU', () => {
    expect(describeLimits({ memoryMb: 512, cpus: 0.5 })).toBe('512 MB memory, 0.5 CPU per service')
    expect(describeLimits({ memoryMb: 512, cpus: null })).toBe('512 MB memory')
  })
})
