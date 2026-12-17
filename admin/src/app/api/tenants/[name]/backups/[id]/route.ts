import fs from 'fs'
import { Readable } from 'stream'
import { NextRequest, NextResponse } from 'next/server'
import { isAuthenticated } from '@/lib/auth'
import { readTenantConfig } from '@/lib/tenant'
import { backupFilePath, deleteBackup, downloadName, isValidBackupId, type BackupPart } from '@/lib/backup'

type Params = { params: Promise<{ name: string; id: string }> }

/**
 * GET /api/tenants/:name/backups/:id?part=db|storage
 *   Download the database dump (default) or the storage archive.
 */
export async function GET(req: NextRequest, { params }: Params) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { name, id } = await params
  if (!readTenantConfig(name) || !isValidBackupId(id)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const partParam = new URL(req.url).searchParams.get('part') ?? 'db'
  if (partParam !== 'db' && partParam !== 'storage') {
    return NextResponse.json({ error: 'part must be db or storage' }, { status: 400 })
  }
  const part: BackupPart = partParam

  const file = backupFilePath(name, id, part)
  if (!fs.existsSync(file)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const { size } = fs.statSync(file)
  const body = Readable.toWeb(fs.createReadStream(file)) as unknown as ReadableStream
  return new Response(body, {
    headers: {
      'content-type':        part === 'db' ? 'application/octet-stream' : 'application/gzip',
      'content-length':      String(size),
      'content-disposition': `attachment; filename="${downloadName(name, id, part)}"`,
      'cache-control':       'no-store',
    },
  })
}

/** DELETE /api/tenants/:name/backups/:id */
export async function DELETE(_req: NextRequest, { params }: Params) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { name, id } = await params
  if (!readTenantConfig(name) || !isValidBackupId(id)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  if (!deleteBackup(name, id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json({ ok: true })
}
