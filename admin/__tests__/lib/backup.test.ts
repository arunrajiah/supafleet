import fs from 'fs'
import os from 'os'
import path from 'path'
import { PassThrough } from 'stream'

// ── docker mock: pg_dump writes a fake dump and exits with mockExitCode ──────

let mockExitCode = 0
const mockExecCreate = jest.fn()

jest.mock('../../src/lib/docker', () => ({
  docker: {
    getContainer: () => ({
      exec: async (opts: unknown) => {
        mockExecCreate(opts)
        return {
          start:   async () => new PassThrough(),
          inspect: async () => ({ ExitCode: mockExitCode }),
        }
      },
    }),
    modem: {
      demuxStream: (stream: PassThrough, out: NodeJS.WritableStream, err: NodeJS.WritableStream) => {
        if (mockExitCode === 0) out.write('PGDMP fake dump')
        else err.write('pg_dump: error: connection failed')
        setImmediate(() => stream.emit('end'))
      },
    },
  },
}))

const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'supafleet-backup-'))
process.env.PROJECT_DIR = projectDir
delete process.env.BACKUP_DIR

// eslint-disable-next-line @typescript-eslint/no-require-imports
const backup = require('../../src/lib/backup') as typeof import('../../src/lib/backup')

const backupsDir = path.join(projectDir, 'backups', 'myapp')
const TENANT     = { name: 'myapp', dbName: 'tenant_myapp' }

function touch(file: string, content = 'x') {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

beforeEach(() => {
  mockExitCode = 0
  mockExecCreate.mockClear()
  fs.rmSync(path.join(projectDir, 'backups'), { recursive: true, force: true })
  fs.rmSync(path.join(projectDir, 'volumes'), { recursive: true, force: true })
})

afterAll(() => fs.rmSync(projectDir, { recursive: true, force: true }))

// ── settings ─────────────────────────────────────────────────────────────────

describe('parseBackupSettings', () => {
  it('accepts valid settings, including numbers sent as strings', () => {
    expect(backup.parseBackupSettings({ enabled: true, everyHours: '12', keep: 5 }))
      .toEqual({ enabled: true, everyHours: 12, keep: 5 })
  })

  it.each([
    [{ enabled: 'yes', everyHours: 24, keep: 7 }, /enabled/],
    [{ enabled: true, everyHours: 0, keep: 7 }, /between 1 and 168/],
    [{ enabled: true, everyHours: 200, keep: 7 }, /between 1 and 168/],
    [{ enabled: true, everyHours: 1.5, keep: 7 }, /whole number/],
    [{ enabled: true, everyHours: 24, keep: 0 }, /between 1 and 90/],
    [{ enabled: true, everyHours: 24, keep: '' }, /must be a number/],
  ])('rejects %p', (input, message) => {
    expect(() => backup.parseBackupSettings(input)).toThrow(message)
  })
})

describe('describeBackupSettings', () => {
  it('says when scheduling is off', () => {
    expect(backup.describeBackupSettings(backup.DEFAULT_BACKUP_SETTINGS)).toBe('Scheduled backups off')
  })

  it('describes the schedule', () => {
    expect(backup.describeBackupSettings({ enabled: true, everyHours: 24, keep: 7 }))
      .toBe('Every 24 hours, keeping the last 7')
    expect(backup.describeBackupSettings({ enabled: true, everyHours: 1, keep: 3 }))
      .toBe('Every hour, keeping the last 3')
  })
})

// ── ids and paths ────────────────────────────────────────────────────────────

describe('backup ids', () => {
  it('formats the UTC time', () => {
    expect(backup.backupId(new Date('2026-12-17T06:30:05.123Z'))).toBe('20261217-063005Z')
  })

  it('validates ids', () => {
    expect(backup.isValidBackupId('20261217-063005Z')).toBe(true)
    expect(backup.isValidBackupId('../../etc/passwd')).toBe(false)
    expect(backup.isValidBackupId('20261217-063005')).toBe(false)
  })

  it('refuses paths for a bad id or tenant name', () => {
    expect(() => backup.backupFilePath('myapp', '../x', 'db')).toThrow(/Invalid backup id/)
    expect(() => backup.backupFilePath('..', '20261217-063005Z', 'db')).toThrow(/Invalid tenant name/)
  })
})

// ── listing, deleting, pruning ───────────────────────────────────────────────

describe('listBackups', () => {
  it('returns nothing when there is no backup folder', () => {
    expect(backup.listBackups('myapp')).toEqual([])
  })

  it('groups files by backup, newest first, and ignores partial or stray files', () => {
    touch(path.join(backupsDir, '20261215-010000Z.dump'), 'aaaa')
    touch(path.join(backupsDir, '20261216-010000Z.dump'), 'bb')
    touch(path.join(backupsDir, '20261216-010000Z-storage.tar.gz'), 'ccc')
    touch(path.join(backupsDir, '20261217-010000Z.dump.partial'))
    touch(path.join(backupsDir, '20261214-010000Z-storage.tar.gz')) // no dump: not a backup
    touch(path.join(backupsDir, 'notes.txt'))

    expect(backup.listBackups('myapp')).toEqual([
      { id: '20261216-010000Z', createdAt: '2026-12-16T01:00:00.000Z', dbBytes: 2, storageBytes: 3 },
      { id: '20261215-010000Z', createdAt: '2026-12-15T01:00:00.000Z', dbBytes: 4, storageBytes: null },
    ])
    expect(backup.lastBackupAt('myapp')).toEqual(new Date('2026-12-16T01:00:00Z'))
  })
})

describe('deleteBackup and pruneBackups', () => {
  beforeEach(() => {
    for (const d of ['13', '14', '15', '16']) {
      touch(path.join(backupsDir, `202612${d}-010000Z.dump`))
      touch(path.join(backupsDir, `202612${d}-010000Z-storage.tar.gz`))
    }
  })

  it('deletes both files of one backup', () => {
    expect(backup.deleteBackup('myapp', '20261214-010000Z')).toBe(true)
    expect(fs.existsSync(path.join(backupsDir, '20261214-010000Z.dump'))).toBe(false)
    expect(fs.existsSync(path.join(backupsDir, '20261214-010000Z-storage.tar.gz'))).toBe(false)
    expect(backup.deleteBackup('myapp', '20261214-010000Z')).toBe(false)
  })

  it('keeps only the newest backups', () => {
    expect(backup.pruneBackups('myapp', 2)).toEqual(['20261214-010000Z', '20261213-010000Z'])
    expect(backup.listBackups('myapp').map((b) => b.id)).toEqual(['20261216-010000Z', '20261215-010000Z'])
  })

  it('always keeps at least one', () => {
    backup.pruneBackups('myapp', 0)
    expect(backup.listBackups('myapp')).toHaveLength(1)
  })
})

// ── creating ─────────────────────────────────────────────────────────────────

describe('createBackup', () => {
  const NOW = new Date('2026-12-17T06:30:00Z')

  it('dumps the database with pg_dump in the db container', async () => {
    const info = await backup.createBackup(TENANT, NOW)

    expect(mockExecCreate).toHaveBeenCalledWith(expect.objectContaining({
      Cmd: ['pg_dump', '-U', 'postgres', '-Fc', '-d', 'tenant_myapp'],
    }))
    expect(info).toEqual({
      id: '20261217-063000Z', createdAt: NOW.toISOString(), dbBytes: 15, storageBytes: null,
    })
    expect(fs.readFileSync(path.join(backupsDir, '20261217-063000Z.dump'), 'utf8')).toBe('PGDMP fake dump')
  })

  it('archives the tenant storage folder when it exists', async () => {
    touch(path.join(projectDir, 'volumes', 'storage', 'myapp', 'stub', 'file.txt'), 'hello')

    const info = await backup.createBackup(TENANT, NOW)

    expect(info.storageBytes).toBeGreaterThan(0)
    const archive = path.join(backupsDir, '20261217-063000Z-storage.tar.gz')
    expect(fs.existsSync(archive)).toBe(true)
  })

  it('leaves no files behind when pg_dump fails', async () => {
    mockExitCode = 1
    await expect(backup.createBackup(TENANT, NOW)).rejects.toThrow(/pg_dump failed: pg_dump: error: connection failed/)
    expect(fs.readdirSync(backupsDir)).toEqual([])
  })

  it('refuses a database name that is not a tenant database', async () => {
    await expect(backup.createBackup({ name: 'myapp', dbName: 'postgres' }, NOW))
      .rejects.toThrow(/Invalid tenant database name/)
    expect(mockExecCreate).not.toHaveBeenCalled()
  })

  it('refuses to overwrite a backup taken in the same second', async () => {
    await backup.createBackup(TENANT, NOW)
    await expect(backup.createBackup(TENANT, NOW)).rejects.toThrow(/already started this second/)
  })
})
