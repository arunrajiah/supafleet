import fs from 'fs'
import path from 'path'
import { generateJWT, generateSecret } from './jwt-gen'
import { createTenantDatabase, dropTenantDatabase, initTenantDatabase, databaseExists } from './db'
import { startTenantContainers, stopTenantContainers, getTenantStatus, resolveHostPath, reloadNginx, restartTenantContainers, restartSingleTenantContainer, pullLatestImages, ContainerStatus } from './docker'

export { restartTenantContainers, restartSingleTenantContainer }
import { writeTenantNginxConf, removeTenantNginxConf } from './nginx'
import { defaultLimits, NO_LIMITS, type TenantLimits } from './limits'
import { DEFAULT_BACKUP_SETTINGS, type BackupSettings } from './backup'
import { assertValidTenantName, isValidTenantName, tenantPath } from './tenant-name'

const PROJECT_DIR  = process.env.PROJECT_DIR  ?? '/project'
const TENANTS_DIR  = path.join(PROJECT_DIR, 'tenants')
const STORAGE_DIR  = path.join(PROJECT_DIR, 'volumes', 'storage')

export interface TenantConfig {
  name:            string
  dbName:          string
  siteUrl:         string
  jwtSecret:       string
  anonKey:         string
  serviceRoleKey:  string
  s3Key:           string
  s3Secret:        string
  createdAt:       string
  /** Absent on tenants created before limits existed, which means no limits. */
  limits?:         TenantLimits
  /** Absent until backup settings are saved, which means scheduled backups are off. */
  backups?:        BackupSettings
}

export interface TenantSummary extends TenantConfig {
  containers: ContainerStatus[]
}

export function tenantDbName(name: string): string {
  return `tenant_${name.replace(/-/g, '_')}`
}

function tenantDir(name: string) {
  return tenantPath(TENANTS_DIR, name)
}

function configPath(name: string) {
  return tenantPath(TENANTS_DIR, name, 'config.json')
}

function storageDir(name: string) {
  return tenantPath(STORAGE_DIR, name)
}

/** Returns null for unknown tenants, including names that are not valid tenant names. */
export function readTenantConfig(name: string): TenantConfig | null {
  if (!isValidTenantName(name)) return null
  try {
    return JSON.parse(fs.readFileSync(configPath(name), 'utf8')) as TenantConfig
  } catch {
    return null
  }
}

export function listTenantNames(): string[] {
  if (!fs.existsSync(TENANTS_DIR)) return []
  return fs.readdirSync(TENANTS_DIR).filter(
    (d) => fs.statSync(path.join(TENANTS_DIR, d)).isDirectory(),
  )
}

export async function listTenants(): Promise<TenantSummary[]> {
  const names = listTenantNames()
  return Promise.all(
    names.map(async (name) => {
      const cfg = readTenantConfig(name)!
      const containers = await getTenantStatus(name)
      return { ...cfg, containers }
    }),
  )
}

export async function createTenant(
  name: string,
  siteUrl: string,
  limits: TenantLimits = defaultLimits(),
): Promise<TenantConfig> {
  assertValidTenantName(name)
  const dir = tenantDir(name)
  if (fs.existsSync(dir)) throw new Error(`Tenant '${name}' already exists.`)

  const dbName         = tenantDbName(name)
  const jwtSecret      = generateSecret(40)
  const anonKey        = generateJWT(jwtSecret, 'anon')
  const serviceRoleKey = generateJWT(jwtSecret, 'service_role')
  const s3Key          = generateSecret(16)
  const s3Secret       = generateSecret(32)
  const jwtExp         = Number(process.env.JWT_EXPIRY ?? 3600)
  const domain         = process.env.DOMAIN ?? 'localhost'

  // 1. Postgres
  await createTenantDatabase(dbName)
  await initTenantDatabase(dbName, jwtSecret, jwtExp)

  // 2. Storage directory
  const storagePath = storageDir(name)
  fs.mkdirSync(storagePath, { recursive: true })

  // 3. Save config
  fs.mkdirSync(dir, { recursive: true })
  const config: TenantConfig = {
    name, dbName, siteUrl, jwtSecret, anonKey, serviceRoleKey,
    s3Key, s3Secret, createdAt: new Date().toISOString(), limits,
  }
  fs.writeFileSync(configPath(name), JSON.stringify(config, null, 2))

  // 4. Docker containers (resolve HOST path for storage bind)
  const hostStoragePath = await resolveHostPath(`/project/volumes/storage/${name}`)
  await startTenantContainers({
    tenantName: name, dbName, jwtSecret, anonKey, serviceRoleKey,
    s3Key, s3Secret, siteUrl, hostStoragePath, limits,
  })

  // 5. Nginx
  writeTenantNginxConf(name, domain)
  await reloadNginx()

  return config
}

/**
 * Upgrade a tenant's service containers to the image tags in versions.json.
 *
 * Sequence:
 * 1. Force-pull latest images (so the new tags are cached before we remove the old containers)
 * 2. Stop & remove existing containers
 * 3. Recreate containers with the new images + the same tenant config
 */
export async function upgradeTenant(name: string): Promise<void> {
  const cfg = readTenantConfig(name)
  if (!cfg) throw new Error(`Tenant '${name}' not found.`)

  await pullLatestImages()
  await recreateTenantContainers(cfg)
}

/**
 * Change a tenant's memory and CPU limits.
 *
 * The new limits are saved to the tenant's config.json and the service
 * containers are recreated with them (images already on disk are reused, so
 * this takes a few seconds). The database and storage files are untouched.
 */
export async function setTenantLimits(name: string, limits: TenantLimits): Promise<TenantConfig> {
  const cfg = readTenantConfig(name)
  if (!cfg) throw new Error(`Tenant '${name}' not found.`)

  const updated: TenantConfig = { ...cfg, limits }
  fs.writeFileSync(configPath(name), JSON.stringify(updated, null, 2))

  await recreateTenantContainers(updated)
  return updated
}

/** Effective limits for a tenant (tenants created before limits existed have none). */
export function tenantLimits(cfg: TenantConfig): TenantLimits {
  return cfg.limits ?? NO_LIMITS
}

/** Save a tenant's backup schedule. The scheduler picks it up on its next check. */
export function setTenantBackupSettings(name: string, settings: BackupSettings): TenantConfig {
  const cfg = readTenantConfig(name)
  if (!cfg) throw new Error(`Tenant '${name}' not found.`)

  const updated: TenantConfig = { ...cfg, backups: settings }
  fs.writeFileSync(configPath(name), JSON.stringify(updated, null, 2))
  return updated
}

/** Effective backup settings for a tenant (off until saved). */
export function tenantBackupSettings(cfg: TenantConfig): BackupSettings {
  return cfg.backups ?? DEFAULT_BACKUP_SETTINGS
}

async function recreateTenantContainers(cfg: TenantConfig): Promise<void> {
  await stopTenantContainers(cfg.name)

  const hostStoragePath = await resolveHostPath(`/project/volumes/storage/${cfg.name}`)
  await startTenantContainers({
    tenantName:     cfg.name,
    dbName:         cfg.dbName,
    jwtSecret:      cfg.jwtSecret,
    anonKey:        cfg.anonKey,
    serviceRoleKey: cfg.serviceRoleKey,
    s3Key:          cfg.s3Key,
    s3Secret:       cfg.s3Secret,
    siteUrl:        cfg.siteUrl,
    hostStoragePath,
    limits:         tenantLimits(cfg),
  })
}

export async function deleteTenant(name: string, dropDb: boolean): Promise<void> {
  assertValidTenantName(name)
  const cfg = readTenantConfig(name)

  // Stop & remove containers
  await stopTenantContainers(name)

  // Nginx
  removeTenantNginxConf(name)
  await reloadNginx().catch(() => {})

  // Tenant directory
  const dir = tenantDir(name)
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true })

  if (dropDb && cfg) {
    await dropTenantDatabase(cfg.dbName)
    const storagePath = storageDir(name)
    if (fs.existsSync(storagePath)) fs.rmSync(storagePath, { recursive: true, force: true })
  }
}
