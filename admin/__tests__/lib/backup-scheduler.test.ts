const mockCreate     = jest.fn()
const mockPrune      = jest.fn()
const mockLastAt     = jest.fn()
const mockNames      = jest.fn()
const mockReadConfig = jest.fn()

jest.mock('../../src/lib/backup', () => {
  const actual = jest.requireActual('../../src/lib/backup')
  return {
    ...actual,
    createBackup: (...a: unknown[]) => mockCreate(...a),
    pruneBackups: (...a: unknown[]) => mockPrune(...a),
    lastBackupAt: (...a: unknown[]) => mockLastAt(...a),
  }
})
jest.mock('../../src/lib/tenant', () => ({
  listTenantNames:       () => mockNames(),
  readTenantConfig:      (n: string) => mockReadConfig(n),
  tenantBackupSettings:  (cfg: { backups?: unknown }) =>
    cfg.backups ?? { enabled: false, everyHours: 24, keep: 7 },
}))

// eslint-disable-next-line @typescript-eslint/no-require-imports
const sched = require('../../src/lib/backup-scheduler') as typeof import('../../src/lib/backup-scheduler')

const HOUR = 60 * 60 * 1000
const NOW  = new Date('2026-12-17T06:00:00Z')
const ago  = (ms: number) => new Date(NOW.getTime() - ms)

const daily = { enabled: true, everyHours: 24, keep: 3 }

function tenant(name: string, backups?: object) {
  return { name, dbName: `tenant_${name}`, ...(backups ? { backups } : {}) }
}

beforeEach(() => {
  jest.clearAllMocks()
  mockCreate.mockImplementation(async (cfg: { name: string }) => ({ id: 'x', tenant: cfg.name }))
  mockLastAt.mockReturnValue(null)
})

describe('isBackupDue', () => {
  it('is never due when scheduling is off', () => {
    expect(sched.isBackupDue({ ...daily, enabled: false }, null, NOW)).toBe(false)
  })

  it('is due when there has never been a backup', () => {
    expect(sched.isBackupDue(daily, null, NOW)).toBe(true)
  })

  it('waits until the interval has passed, less one check of slack', () => {
    expect(sched.isBackupDue(daily, ago(23 * HOUR), NOW)).toBe(false)
    expect(sched.isBackupDue(daily, ago(24 * HOUR - sched.TICK_MS), NOW)).toBe(true)
    expect(sched.isBackupDue(daily, ago(25 * HOUR), NOW)).toBe(true)
  })
})

describe('runTenantBackup', () => {
  it('backs up and then applies retention', async () => {
    await sched.runTenantBackup(tenant('alpha', daily) as never, NOW)
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ name: 'alpha' }), NOW)
    expect(mockPrune).toHaveBeenCalledWith('alpha', 3)
  })

  it('refuses a second backup of the same tenant while one runs', async () => {
    let release!: () => void
    mockCreate.mockImplementationOnce(() => new Promise((r) => { release = () => r({ id: 'x' }) }))

    const first = sched.runTenantBackup(tenant('alpha', daily) as never, NOW)
    expect(sched.backupInProgress('alpha')).toBe(true)
    await expect(sched.runTenantBackup(tenant('alpha', daily) as never, NOW)).rejects.toThrow(/already running/)

    release()
    await first
    expect(sched.backupInProgress('alpha')).toBe(false)
  })

  it('records the error and clears it after the next success', async () => {
    mockCreate.mockRejectedValueOnce(new Error('pg_dump failed: boom'))
    await expect(sched.runTenantBackup(tenant('beta', daily) as never, NOW)).rejects.toThrow(/boom/)
    expect(sched.lastBackupError('beta')).toEqual({ at: NOW.toISOString(), message: 'pg_dump failed: boom' })
    expect(mockPrune).not.toHaveBeenCalled()

    await sched.runTenantBackup(tenant('beta', daily) as never, NOW)
    expect(sched.lastBackupError('beta')).toBeNull()
  })
})

describe('backupTick', () => {
  it('backs up only the tenants that are due', async () => {
    mockNames.mockReturnValue(['off', 'fresh', 'stale', 'never'])
    mockReadConfig.mockImplementation((n: string) =>
      n === 'off' ? tenant(n) : tenant(n, daily))
    mockLastAt.mockImplementation((n: string) =>
      n === 'fresh' ? ago(2 * HOUR) : n === 'stale' ? ago(30 * HOUR) : null)

    expect(await sched.backupTick(NOW)).toEqual(['stale', 'never'])
  })

  it('keeps going when one tenant fails, then waits an hour before retrying it', async () => {
    mockNames.mockReturnValue(['gamma', 'delta'])
    mockReadConfig.mockImplementation((n: string) => tenant(n, daily))
    mockCreate.mockImplementation(async (cfg: { name: string }) => {
      if (cfg.name === 'gamma') throw new Error('disk full')
      return { id: 'x' }
    })
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})

    expect(await sched.backupTick(NOW)).toEqual(['delta'])
    expect(spy).toHaveBeenCalledWith('[backups] gamma: disk full')

    mockCreate.mockClear()
    await sched.backupTick(new Date(NOW.getTime() + 30 * 60 * 1000))
    expect(mockCreate).not.toHaveBeenCalledWith(expect.objectContaining({ name: 'gamma' }), expect.anything())

    await sched.backupTick(new Date(NOW.getTime() + sched.RETRY_AFTER_MS))
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ name: 'gamma' }), expect.anything())
    spy.mockRestore()
  })
})
