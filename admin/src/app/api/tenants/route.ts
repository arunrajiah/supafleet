import { NextRequest, NextResponse } from 'next/server'
import { isAuthenticated } from '@/lib/auth'
import { listTenants, createTenant } from '@/lib/tenant'
import { defaultLimits, parseLimits, LimitsError, type TenantLimits } from '@/lib/limits'

export async function GET() {
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const tenants = await listTenants()
  return NextResponse.json(tenants)
}

export async function POST(req: NextRequest) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { name, siteUrl, memoryMb, cpus } = await req.json()
  if (!name) return NextResponse.json({ error: 'name is required' }, { status: 400 })

  // Omitted limits fall back to the server defaults (TENANT_MEMORY_LIMIT_MB /
  // TENANT_CPU_LIMIT). An explicit null or empty value means "no limit".
  let limits: TenantLimits
  try {
    const defaults = defaultLimits()
    const parsed   = parseLimits({ memoryMb, cpus })
    limits = {
      memoryMb: memoryMb === undefined ? defaults.memoryMb : parsed.memoryMb,
      cpus:     cpus     === undefined ? defaults.cpus     : parsed.cpus,
    }
  } catch (err) {
    if (err instanceof LimitsError) return NextResponse.json({ error: err.message }, { status: 400 })
    throw err
  }

  if (siteUrl !== undefined && siteUrl !== null && siteUrl !== '' && !isHttpUrl(siteUrl)) {
    return NextResponse.json({ error: 'siteUrl must be an http:// or https:// URL.' }, { status: 400 })
  }

  const domain    = process.env.DOMAIN ?? 'localhost'
  const resolvedUrl = siteUrl || `http://${name}.${domain}`

  try {
    const config = await createTenant(name, resolvedUrl, limits)
    return NextResponse.json(config, { status: 201 })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Provisioning failed'
    return NextResponse.json({ error: message }, { status: 400 })
  }
}

/** The site URL becomes GoTrue's redirect target and Storage's public URL, so only plain web URLs are accepted. */
function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048 || /\s/.test(value)) return false
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== ''
  } catch {
    return false
  }
}
