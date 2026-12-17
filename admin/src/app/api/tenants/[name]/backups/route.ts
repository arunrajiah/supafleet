import { NextRequest, NextResponse } from 'next/server'
import { isAuthenticated } from '@/lib/auth'
import { readTenantConfig, setTenantBackupSettings, tenantBackupSettings } from '@/lib/tenant'
import { listBackups, parseBackupSettings, BackupError } from '@/lib/backup'
import { runTenantBackup, backupInProgress, lastBackupError } from '@/lib/backup-scheduler'

type Params = { params: Promise<{ name: string }> }

/**
 * GET /api/tenants/:name/backups
 *   → { settings, running, lastError, backups: [{ id, createdAt, dbBytes, storageBytes }] }
 */
export async function GET(_req: NextRequest, { params }: Params) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { name } = await params
  const cfg = readTenantConfig(name)
  if (!cfg) return NextResponse.json({ error: 'Tenant not found.' }, { status: 404 })

  return NextResponse.json({
    settings:  tenantBackupSettings(cfg),
    running:   backupInProgress(name),
    lastError: lastBackupError(name),
    backups:   listBackups(name),
  })
}

/**
 * POST /api/tenants/:name/backups
 *
 * Body:
 *   { "action": "run" }                                              back up now
 *   { "action": "settings", "enabled": true, "everyHours": 24, "keep": 7 }
 *                                                                    save the schedule
 */
export async function POST(req: NextRequest, { params }: Params) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { name } = await params
  const cfg = readTenantConfig(name)
  if (!cfg) return NextResponse.json({ error: 'Tenant not found.' }, { status: 404 })

  let body: { action?: string; enabled?: unknown; everyHours?: unknown; keep?: unknown }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }

  switch (body.action) {
    case 'run': {
      try {
        const backup = await runTenantBackup(cfg)
        return NextResponse.json({ ok: true, action: 'run', backup })
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Backup failed'
        const status  = err instanceof BackupError && backupInProgress(name) ? 409 : 500
        return NextResponse.json({ error: message }, { status })
      }
    }

    case 'settings': {
      try {
        const settings = parseBackupSettings(body)
        setTenantBackupSettings(name, settings)
        return NextResponse.json({ ok: true, action: 'settings', settings })
      } catch (err) {
        if (err instanceof BackupError) return NextResponse.json({ error: err.message }, { status: 400 })
        throw err
      }
    }

    default:
      return NextResponse.json({ error: 'action must be one of: run, settings' }, { status: 400 })
  }
}
