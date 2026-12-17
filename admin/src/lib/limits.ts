/**
 * Per-tenant resource limits.
 *
 * A tenant's memory limit is a budget for the whole project. It is split
 * across the three service containers by SERVICE_MEMORY_SHARE, so one noisy
 * project cannot push the rest of the server into swap or the OOM killer.
 *
 * The CPU limit caps each service container of the project at that many CPUs.
 *
 * `null` means "no limit" (Docker's default).
 */

export type TenantService = 'auth' | 'rest' | 'storage'

export interface TenantLimits {
  /** Memory budget for the whole tenant, in MB. */
  memoryMb: number | null
  /** CPU cap for each of the tenant's service containers. */
  cpus: number | null
}

export const NO_LIMITS: TenantLimits = { memoryMb: null, cpus: null }

export const MEMORY_MIN_MB = 256
export const MEMORY_MAX_MB = 65536
export const CPUS_MIN = 0.1
export const CPUS_MAX = 64

/** How the tenant's memory budget is split across its services. */
export const SERVICE_MEMORY_SHARE: Record<TenantService, number> = {
  auth:    0.2,
  rest:    0.3,
  storage: 0.5,
}

export class LimitsError extends Error {}

function parseOne(
  value: unknown,
  label: string,
  min: number,
  max: number,
  integer: boolean,
): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isFinite(n)) throw new LimitsError(`${label} must be a number.`)
  if (n === 0) return null
  if (integer && !Number.isInteger(n)) throw new LimitsError(`${label} must be a whole number.`)
  if (n < min || n > max) throw new LimitsError(`${label} must be between ${min} and ${max}, or empty for no limit.`)
  return n
}

/**
 * Validate limits from user input (API body or form).
 * Empty, null, undefined and 0 all mean "no limit".
 */
export function parseLimits(input: { memoryMb?: unknown; cpus?: unknown }): TenantLimits {
  return {
    memoryMb: parseOne(input.memoryMb, 'Memory limit (MB)', MEMORY_MIN_MB, MEMORY_MAX_MB, true),
    cpus:     parseOne(input.cpus,     'CPU limit',         CPUS_MIN,      CPUS_MAX,      false),
  }
}

/**
 * Server-wide defaults for new tenants, from TENANT_MEMORY_LIMIT_MB and
 * TENANT_CPU_LIMIT. An invalid value is ignored (treated as no limit) so a
 * typo in .env never blocks provisioning.
 */
export function defaultLimits(env: Record<string, string | undefined> = process.env): TenantLimits {
  const safe = (fn: () => number | null) => {
    try { return fn() } catch { return null }
  }
  return {
    memoryMb: safe(() => parseLimits({ memoryMb: env.TENANT_MEMORY_LIMIT_MB }).memoryMb),
    cpus:     safe(() => parseLimits({ cpus: env.TENANT_CPU_LIMIT }).cpus),
  }
}

/** Memory for one service of the tenant, in MB, or null for no limit. */
export function serviceMemoryMb(limits: TenantLimits | undefined, service: TenantService): number | null {
  if (!limits?.memoryMb) return null
  return Math.floor(limits.memoryMb * SERVICE_MEMORY_SHARE[service])
}

/** Docker HostConfig fields that apply the tenant's limits to one service. */
export function serviceHostConfig(
  limits: TenantLimits | undefined,
  service: TenantService,
): { Memory?: number; NanoCpus?: number } {
  const out: { Memory?: number; NanoCpus?: number } = {}
  const mem = serviceMemoryMb(limits, service)
  if (mem) out.Memory = mem * 1024 * 1024
  if (limits?.cpus) out.NanoCpus = Math.round(limits.cpus * 1e9)
  return out
}

/** Short human-readable summary, e.g. "512 MB, 0.5 CPU per service". */
export function describeLimits(limits: TenantLimits | undefined): string {
  if (!limits || (!limits.memoryMb && !limits.cpus)) return 'No limits'
  const parts: string[] = []
  if (limits.memoryMb) parts.push(`${limits.memoryMb} MB memory`)
  if (limits.cpus) parts.push(`${limits.cpus} CPU per service`)
  return parts.join(', ')
}
