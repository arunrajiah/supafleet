/**
 * Tests for /api/tenants/[name]/backups and /api/tenants/[name]/backups/[id]
 */

import { NextRequest } from 'next/server'

const mockIsAuthenticated = jest.fn()
const mockReadTenantConfig = jest.fn()
const mockSetSettings = jest.fn()
const mockRun = jest.fn()
const mockInProgress = jest.fn()
const mockList = jest.fn()
const mockDelete = jest.fn()
const mockFilePath = jest.fn()

jest.mock('@/lib/auth', () => ({ isAuthenticated: () => mockIsAuthenticated() }))
jest.mock('@/lib/tenant', () => ({
  readTenantConfig:        (...a: unknown[]) => mockReadTenantConfig(...a),
  setTenantBackupSettings: (...a: unknown[]) => mockSetSettings(...a),
  tenantBackupSettings:    () => ({ enabled: false, everyHours: 24, keep: 7 }),
}))
jest.mock('@/lib/backup', () => {
  const actual = jest.requireActual('@/lib/backup')
  return {
    ...actual,
    listBackups:    (...a: unknown[]) => mockList(...a),
    deleteBackup:   (...a: unknown[]) => mockDelete(...a),
    backupFilePath: (...a: unknown[]) => mockFilePath(...a),
  }
})
jest.mock('@/lib/backup-scheduler', () => ({
  runTenantBackup:  (...a: unknown[]) => mockRun(...a),
  backupInProgress: (...a: unknown[]) => mockInProgress(...a),
  lastBackupError:  () => null,
}))

// eslint-disable-next-line @typescript-eslint/no-require-imports
const list = require('@/app/api/tenants/[name]/backups/route') as
  typeof import('@/app/api/tenants/[name]/backups/route')
// eslint-disable-next-line @typescript-eslint/no-require-imports
const one = require('@/app/api/tenants/[name]/backups/[id]/route') as
  typeof import('@/app/api/tenants/[name]/backups/[id]/route')

const { BackupError } = jest.requireActual('@/lib/backup')

function post(body: Record<string, unknown>): NextRequest {
  return new NextRequest('http://localhost/api/tenants/myapp/backups', {
    method:  'POST',
    headers: { 'content-type': 'application/json' },
    body:    JSON.stringify(body),
  })
}

const PARAMS = { params: Promise.resolve({ name: 'myapp' }) }
const ID     = '20261217-063000Z'
const idParams = (id = ID) => ({ params: Promise.resolve({ name: 'myapp', id }) })

beforeEach(() => {
  jest.clearAllMocks()
  mockIsAuthenticated.mockResolvedValue(true)
  mockReadTenantConfig.mockReturnValue({ name: 'myapp', dbName: 'tenant_myapp' })
  mockList.mockReturnValue([])
  mockInProgress.mockReturnValue(false)
})

describe('GET /backups', () => {
  it('returns settings and the backup list', async () => {
    mockList.mockReturnValue([{ id: ID }])
    const res = await list.GET(new NextRequest('http://localhost/x'), PARAMS)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      settings: { enabled: false, everyHours: 24, keep: 7 },
      running: false,
      lastError: null,
      backups: [{ id: ID }],
    })
  })

  it('returns 401 when not signed in', async () => {
    mockIsAuthenticated.mockResolvedValue(false)
    expect((await list.GET(new NextRequest('http://localhost/x'), PARAMS)).status).toBe(401)
  })

  it('returns 404 for an unknown tenant', async () => {
    mockReadTenantConfig.mockReturnValue(null)
    expect((await list.GET(new NextRequest('http://localhost/x'), PARAMS)).status).toBe(404)
  })
})

describe('POST /backups', () => {
  it('saves a valid schedule', async () => {
    const res = await list.POST(post({ action: 'settings', enabled: true, everyHours: 12, keep: 5 }), PARAMS)
    expect(res.status).toBe(200)
    expect(mockSetSettings).toHaveBeenCalledWith('myapp', { enabled: true, everyHours: 12, keep: 5 })
  })

  it('rejects an invalid schedule without saving', async () => {
    const res = await list.POST(post({ action: 'settings', enabled: true, everyHours: 0, keep: 5 }), PARAMS)
    expect(res.status).toBe(400)
    expect(mockSetSettings).not.toHaveBeenCalled()
  })

  it('runs a backup now', async () => {
    mockRun.mockResolvedValue({ id: ID })
    const res = await list.POST(post({ action: 'run' }), PARAMS)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, action: 'run', backup: { id: ID } })
  })

  it('returns 409 when a backup is already running', async () => {
    mockRun.mockRejectedValue(new BackupError('A backup of myapp is already running.'))
    mockInProgress.mockReturnValue(true)
    expect((await list.POST(post({ action: 'run' }), PARAMS)).status).toBe(409)
  })

  it('returns 500 with the reason when the backup fails', async () => {
    mockRun.mockRejectedValue(new BackupError('pg_dump failed: boom'))
    const res = await list.POST(post({ action: 'run' }), PARAMS)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'pg_dump failed: boom' })
  })

  it('rejects an unknown action', async () => {
    expect((await list.POST(post({ action: 'restore' }), PARAMS)).status).toBe(400)
  })
})

describe('GET /backups/:id', () => {
  it('returns 404 for an id that is not a backup id', async () => {
    const res = await one.GET(new NextRequest('http://localhost/x'), idParams('..%2F..%2Fetc'))
    expect(res.status).toBe(404)
    expect(mockFilePath).not.toHaveBeenCalled()
  })

  it('rejects an unknown part', async () => {
    const res = await one.GET(new NextRequest('http://localhost/x?part=secrets'), idParams())
    expect(res.status).toBe(400)
  })

  it('streams the database dump with a download name', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs'), os = require('os'), path = require('path')
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dl-')), 'x.dump')
    fs.writeFileSync(file, 'PGDMP')
    mockFilePath.mockReturnValue(file)

    const res = await one.GET(new NextRequest('http://localhost/x'), idParams()) as Response
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="myapp-${ID}.dump"`)
    expect(res.headers.get('content-length')).toBe('5')
    expect(await res.text()).toBe('PGDMP')
    expect(mockFilePath).toHaveBeenCalledWith('myapp', ID, 'db')
  })

  it('returns 404 when the file is not there', async () => {
    mockFilePath.mockReturnValue('/nonexistent/file.dump')
    const res = await one.GET(new NextRequest('http://localhost/x?part=db'), idParams())
    expect(res.status).toBe(404)
  })
})

describe('DELETE /backups/:id', () => {
  it('deletes a backup', async () => {
    mockDelete.mockReturnValue(true)
    const res = await one.DELETE(new NextRequest('http://localhost/x'), idParams())
    expect(res.status).toBe(200)
    expect(mockDelete).toHaveBeenCalledWith('myapp', ID)
  })

  it('returns 404 when there is no such backup', async () => {
    mockDelete.mockReturnValue(false)
    expect((await one.DELETE(new NextRequest('http://localhost/x'), idParams())).status).toBe(404)
  })

  it('returns 401 when not signed in', async () => {
    mockIsAuthenticated.mockResolvedValue(false)
    expect((await one.DELETE(new NextRequest('http://localhost/x'), idParams())).status).toBe(401)
    expect(mockDelete).not.toHaveBeenCalled()
  })
})
