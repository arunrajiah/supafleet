/**
 * Tests for setTenantLimits / upgradeTenant passing limits to Docker.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'

const mockStop  = jest.fn()
const mockStart = jest.fn()
const mockPull  = jest.fn()

jest.mock('../../src/lib/docker', () => ({
  stopTenantContainers:  (...a: unknown[]) => mockStop(...a),
  startTenantContainers: (...a: unknown[]) => mockStart(...a),
  pullLatestImages:      (...a: unknown[]) => mockPull(...a),
  resolveHostPath:       async (p: string) => `/host${p}`,
}))
jest.mock('../../src/lib/db',      () => ({}))
jest.mock('../../src/lib/nginx',   () => ({}))
jest.mock('../../src/lib/jwt-gen', () => ({}))

const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'supafleet-test-'))
process.env.PROJECT_DIR = projectDir

// eslint-disable-next-line @typescript-eslint/no-require-imports
const tenant = require('../../src/lib/tenant') as typeof import('../../src/lib/tenant')

const BASE_CONFIG = {
  name: 'myapp', dbName: 'tenant_myapp', siteUrl: 'http://myapp.example.com',
  jwtSecret: 'secret', anonKey: 'anon', serviceRoleKey: 'service',
  s3Key: 'k', s3Secret: 's', createdAt: '2026-01-01T00:00:00.000Z',
}

function writeConfig(cfg: object) {
  const dir = path.join(projectDir, 'tenants', 'myapp')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg))
}

beforeEach(() => {
  jest.clearAllMocks()
  mockStop.mockResolvedValue(undefined)
  mockStart.mockResolvedValue(undefined)
  mockPull.mockResolvedValue({})
})

afterAll(() => fs.rmSync(projectDir, { recursive: true, force: true }))

describe('setTenantLimits', () => {
  it('saves the limits and recreates the containers with them', async () => {
    writeConfig(BASE_CONFIG)
    const limits = { memoryMb: 512, cpus: 0.5 }

    await tenant.setTenantLimits('myapp', limits)

    expect(tenant.readTenantConfig('myapp')?.limits).toEqual(limits)
    expect(mockStop).toHaveBeenCalledWith('myapp')
    expect(mockStart).toHaveBeenCalledWith(expect.objectContaining({
      tenantName: 'myapp',
      limits,
      hostStoragePath: '/host/project/volumes/storage/myapp',
    }))
    // Changing limits must not force-pull new images
    expect(mockPull).not.toHaveBeenCalled()
  })

  it('throws for an unknown tenant', async () => {
    await expect(tenant.setTenantLimits('nope', { memoryMb: null, cpus: null }))
      .rejects.toThrow(/not found/)
    expect(mockStart).not.toHaveBeenCalled()
  })
})

describe('upgradeTenant', () => {
  it('keeps saved limits when recreating containers', async () => {
    writeConfig({ ...BASE_CONFIG, limits: { memoryMb: 384, cpus: null } })
    await tenant.upgradeTenant('myapp')
    expect(mockPull).toHaveBeenCalled()
    expect(mockStart).toHaveBeenCalledWith(expect.objectContaining({ limits: { memoryMb: 384, cpus: null } }))
  })

  it('applies no limits to tenants created before limits existed', async () => {
    writeConfig(BASE_CONFIG)
    await tenant.upgradeTenant('myapp')
    expect(mockStart).toHaveBeenCalledWith(expect.objectContaining({ limits: { memoryMb: null, cpus: null } }))
  })
})

describe('tenant names from URLs', () => {
  it('readTenantConfig returns null for a name that would leave the tenants directory', () => {
    fs.writeFileSync(path.join(projectDir, 'config.json'), JSON.stringify(BASE_CONFIG))
    expect(tenant.readTenantConfig('..')).toBeNull()
  })

  it('deleteTenant refuses such a name before touching anything', async () => {
    await expect(tenant.deleteTenant('..', true)).rejects.toThrow(/Invalid tenant name/)
    expect(mockStop).not.toHaveBeenCalled()
    expect(fs.existsSync(path.join(projectDir, 'tenants'))).toBe(true)
  })

  it('setTenantLimits treats such a name as unknown', async () => {
    await expect(tenant.setTenantLimits('..', { memoryMb: 512, cpus: null })).rejects.toThrow(/not found/)
    expect(mockStart).not.toHaveBeenCalled()
  })
})
