/**
 * Runs scheduled backups inside the admin server.
 *
 * Every few minutes the scheduler looks at each tenant's backup settings and
 * the time of its newest backup on disk, and backs up the tenants that are
 * due, one at a time. Because "last backup" comes from the files themselves,
 * a restart of the admin container never skips or repeats a backup.
 */

import { createBackup, lastBackupAt, pruneBackups, BackupError, type BackupInfo, type BackupSettings } from './backup'
import { listTenantNames, readTenantConfig, tenantBackupSettings, type TenantConfig } from './tenant'

export const TICK_MS = 5 * 60 * 1000
/** After a failed scheduled backup, wait this long before trying that tenant again. */
export const RETRY_AFTER_MS = 60 * 60 * 1000

const HOUR_MS = 60 * 60 * 1000

/**
 * A backup is due when scheduling is on and the newest backup is at least
 * `everyHours` old. One tick of slack keeps a daily backup from drifting later
 * by up to five minutes every day.
 */
export function isBackupDue(settings: BackupSettings, last: Date | null, now: Date): boolean {
  if (!settings.enabled) return false
  if (!last) return true
  return now.getTime() - last.getTime() >= settings.everyHours * HOUR_MS - TICK_MS
}

const running   = new Set<string>()
const lastError = new Map<string, { at: Date; message: string }>()

export function backupInProgress(tenant: string): boolean {
  return running.has(tenant)
}

/** The most recent backup failure for a tenant, cleared by the next success. */
export function lastBackupError(tenant: string): { at: string; message: string } | null {
  const e = lastError.get(tenant)
  return e ? { at: e.at.toISOString(), message: e.message } : null
}

/**
 * Back up one tenant now and apply its retention. Used by the scheduler and by
 * the "Back up now" button. Only one backup per tenant runs at a time.
 */
export async function runTenantBackup(cfg: TenantConfig, now: Date = new Date()): Promise<BackupInfo> {
  if (running.has(cfg.name)) throw new BackupError(`A backup of ${cfg.name} is already running.`)
  running.add(cfg.name)
  try {
    const info = await createBackup(cfg, now)
    pruneBackups(cfg.name, tenantBackupSettings(cfg).keep)
    lastError.delete(cfg.name)
    return info
  } catch (err) {
    lastError.set(cfg.name, { at: now, message: err instanceof Error ? err.message : String(err) })
    throw err
  } finally {
    running.delete(cfg.name)
  }
}

/** One pass of the scheduler. Returns the tenants it backed up. */
export async function backupTick(now: Date = new Date()): Promise<string[]> {
  const done: string[] = []
  for (const name of listTenantNames()) {
    const cfg = readTenantConfig(name)
    if (!cfg) continue

    const failed = lastError.get(name)
    if (failed && now.getTime() - failed.at.getTime() < RETRY_AFTER_MS) continue

    if (!isBackupDue(tenantBackupSettings(cfg), lastBackupAt(name), now)) continue
    if (running.has(name)) continue

    try {
      await runTenantBackup(cfg, now)
      done.push(name)
    } catch (err) {
      console.error(`[backups] ${name}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return done
}

const STARTED = Symbol.for('supafleet.backupScheduler')

/** Start the scheduler once per server process. */
export function startBackupScheduler(): void {
  const g = globalThis as unknown as Record<symbol, boolean>
  if (g[STARTED]) return
  g[STARTED] = true

  let ticking = false
  const tick = async () => {
    if (ticking) return
    ticking = true
    try {
      await backupTick()
    } catch (err) {
      console.error('[backups] scheduler error:', err)
    } finally {
      ticking = false
    }
  }

  // First pass a minute after start, so a fresh boot settles before any dump.
  setTimeout(tick, 60 * 1000).unref?.()
  setInterval(tick, TICK_MS).unref?.()
}
