/**
 * Per-tenant backups.
 *
 * A backup is two files in BACKUP_DIR/<tenant>/:
 *
 *   <id>.dump                pg_dump of the tenant database (custom format,
 *                            restore with pg_restore)
 *   <id>-storage.tar.gz      the tenant's Storage files, when it has any
 *
 * <id> is the UTC time the backup started, e.g. 20261217-063000Z, so file
 * names sort by age and survive restarts without a separate index.
 */

import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import { PassThrough } from 'stream'
import { finished } from 'stream/promises'
import { docker } from './docker'
import { isTenantDbName } from './db'
import { tenantPath } from './tenant-name'

export interface BackupSettings {
  /** Run backups on a schedule. Manual backups work either way. */
  enabled:    boolean
  /** Hours between scheduled backups. */
  everyHours: number
  /** How many backups to keep. Older ones are deleted after each new backup. */
  keep:       number
}

export const DEFAULT_BACKUP_SETTINGS: BackupSettings = { enabled: false, everyHours: 24, keep: 7 }

export const EVERY_HOURS_MIN = 1
export const EVERY_HOURS_MAX = 168
export const KEEP_MIN = 1
export const KEEP_MAX = 90

export type BackupPart = 'db' | 'storage'

export interface BackupInfo {
  id:           string
  createdAt:    string
  dbBytes:      number | null
  storageBytes: number | null
}

export class BackupError extends Error {}

const projectDir = () => process.env.PROJECT_DIR ?? '/project'
const backupRoot = () => process.env.BACKUP_DIR ?? path.join(projectDir(), 'backups')
const storageRoot = () => path.join(projectDir(), 'volumes', 'storage')
const dbContainer = () => process.env.DB_CONTAINER ?? 'supabase-db'

// ── Settings ─────────────────────────────────────────────────────────────────

function parseWhole(value: unknown, label: string, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim())
  if (value === '' || value === null || value === undefined || !Number.isFinite(n)) {
    throw new BackupError(`${label} must be a number.`)
  }
  if (!Number.isInteger(n)) throw new BackupError(`${label} must be a whole number.`)
  if (n < min || n > max) throw new BackupError(`${label} must be between ${min} and ${max}.`)
  return n
}

/** Validate backup settings from user input (API body or form). */
export function parseBackupSettings(input: {
  enabled?: unknown
  everyHours?: unknown
  keep?: unknown
}): BackupSettings {
  if (typeof input.enabled !== 'boolean') throw new BackupError('enabled must be true or false.')
  return {
    enabled:    input.enabled,
    everyHours: parseWhole(input.everyHours, 'Hours between backups', EVERY_HOURS_MIN, EVERY_HOURS_MAX),
    keep:       parseWhole(input.keep, 'Backups to keep', KEEP_MIN, KEEP_MAX),
  }
}

export function describeBackupSettings(s: BackupSettings): string {
  if (!s.enabled) return 'Scheduled backups off'
  const every = s.everyHours === 1 ? 'Every hour' : `Every ${s.everyHours} hours`
  return `${every}, keeping the last ${s.keep}`
}

// ── Ids and paths ────────────────────────────────────────────────────────────

const BACKUP_ID_RE = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})Z$/

export function backupId(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace('T', '-').replace(/\.\d{3}Z$/, 'Z')
}

export function isValidBackupId(id: unknown): id is string {
  return typeof id === 'string' && BACKUP_ID_RE.test(id)
}

function idToDate(id: string): Date {
  const m = BACKUP_ID_RE.exec(id)!
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]))
}

function fileName(id: string, part: BackupPart): string {
  return part === 'db' ? `${id}.dump` : `${id}-storage.tar.gz`
}

function tenantBackupDir(tenant: string): string {
  return tenantPath(backupRoot(), tenant)
}

/** Path of one part of a backup. Throws on a bad tenant name or backup id. */
export function backupFilePath(tenant: string, id: string, part: BackupPart): string {
  if (!isValidBackupId(id)) throw new BackupError('Invalid backup id.')
  return tenantPath(backupRoot(), tenant, fileName(id, part))
}

/** Suggested download name, e.g. myapp-20261217-063000Z.dump */
export function downloadName(tenant: string, id: string, part: BackupPart): string {
  return `${tenant}-${fileName(id, part)}`
}

// ── Listing ──────────────────────────────────────────────────────────────────

const FILE_RE = /^(\d{8}-\d{6}Z)(\.dump|-storage\.tar\.gz)$/

/** Backups of a tenant, newest first. Unfinished (.partial) files are ignored. */
export function listBackups(tenant: string): BackupInfo[] {
  const dir = tenantBackupDir(tenant)
  if (!fs.existsSync(dir)) return []

  const byId = new Map<string, BackupInfo>()
  for (const f of fs.readdirSync(dir)) {
    const m = FILE_RE.exec(f)
    if (!m) continue
    const [, id, suffix] = m
    const info = byId.get(id) ?? { id, createdAt: idToDate(id).toISOString(), dbBytes: null, storageBytes: null }
    const size = fs.statSync(path.join(dir, f)).size
    if (suffix === '.dump') info.dbBytes = size
    else info.storageBytes = size
    byId.set(id, info)
  }

  // A backup without its database dump is not a usable backup.
  return Array.from(byId.values())
    .filter((b) => b.dbBytes !== null)
    .sort((a, b) => (a.id < b.id ? 1 : -1))
}

export function lastBackupAt(tenant: string): Date | null {
  const [latest] = listBackups(tenant)
  return latest ? new Date(latest.createdAt) : null
}

// ── Creating ─────────────────────────────────────────────────────────────────

/** Stream `pg_dump -Fc` of one database, run inside the db container, to a file. */
async function dumpDatabase(dbName: string, outFile: string): Promise<void> {
  if (!isTenantDbName(dbName)) throw new BackupError(`Invalid tenant database name: ${dbName}`)

  const exec = await docker.getContainer(dbContainer()).exec({
    Cmd:          ['pg_dump', '-U', 'postgres', '-Fc', '-d', dbName],
    AttachStdout: true,
    AttachStderr: true,
  })
  const stream = await exec.start({ hijack: true, stdin: false })

  const out = fs.createWriteStream(outFile)
  const err = new PassThrough()
  const errChunks: Buffer[] = []
  err.on('data', (c: Buffer) => errChunks.push(c))

  docker.modem.demuxStream(stream, out, err)
  await new Promise<void>((resolve, reject) => {
    stream.on('end', resolve)
    stream.on('close', resolve)
    stream.on('error', reject)
  })
  out.end()
  await finished(out)

  const { ExitCode } = await exec.inspect()
  if (ExitCode !== 0) {
    const detail = Buffer.concat(errChunks).toString('utf8').trim().slice(0, 500)
    throw new BackupError(`pg_dump failed${detail ? `: ${detail}` : ` (exit code ${ExitCode})`}`)
  }
}

/** Write a gzipped tar of the tenant's storage folder. Returns false when there is none. */
async function archiveStorage(tenant: string, outFile: string): Promise<boolean> {
  const src = tenantPath(storageRoot(), tenant)
  if (!fs.existsSync(src)) return false

  await new Promise<void>((resolve, reject) => {
    const tar = spawn('tar', ['-czf', outFile, '-C', storageRoot(), tenant], { stdio: ['ignore', 'ignore', 'pipe'] })
    const errChunks: Buffer[] = []
    tar.stderr.on('data', (c: Buffer) => errChunks.push(c))
    tar.on('error', reject)
    tar.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new BackupError(`tar failed: ${Buffer.concat(errChunks).toString('utf8').trim().slice(0, 500)}`))
    })
  })
  return true
}

function removeQuietly(file: string) {
  try { fs.rmSync(file, { force: true }) } catch { /* ignore */ }
}

/**
 * Back up one tenant: dump its database and archive its storage files.
 * Files are written as .partial and renamed once complete, so a crash never
 * leaves something that looks like a finished backup.
 */
export async function createBackup(
  tenant: { name: string; dbName: string },
  now: Date = new Date(),
): Promise<BackupInfo> {
  const dir = tenantBackupDir(tenant.name)
  fs.mkdirSync(dir, { recursive: true })

  const id      = backupId(now)
  const dbFile  = backupFilePath(tenant.name, id, 'db')
  const stFile  = backupFilePath(tenant.name, id, 'storage')
  if (fs.existsSync(dbFile)) throw new BackupError('A backup was already started this second. Try again.')

  const dbTmp = `${dbFile}.partial`
  const stTmp = `${stFile}.partial`
  try {
    await dumpDatabase(tenant.dbName, dbTmp)
    const hasStorage = await archiveStorage(tenant.name, stTmp)
    if (hasStorage) fs.renameSync(stTmp, stFile)
    fs.renameSync(dbTmp, dbFile)
  } catch (err) {
    removeQuietly(dbTmp)
    removeQuietly(stTmp)
    removeQuietly(stFile)
    throw err
  }

  return listBackups(tenant.name).find((b) => b.id === id)!
}

// ── Removing ─────────────────────────────────────────────────────────────────

export function deleteBackup(tenant: string, id: string): boolean {
  const db = backupFilePath(tenant, id, 'db')
  const st = backupFilePath(tenant, id, 'storage')
  const existed = fs.existsSync(db) || fs.existsSync(st)
  removeQuietly(db)
  removeQuietly(st)
  return existed
}

/** Delete all but the newest `keep` backups. Returns the ids removed. */
export function pruneBackups(tenant: string, keep: number): string[] {
  const old = listBackups(tenant).slice(Math.max(keep, 1))
  for (const b of old) deleteBackup(tenant, b.id)
  return old.map((b) => b.id)
}
