import path from 'path'

/**
 * Tenant names become directory names, nginx file names, container names and
 * database names, so they are kept to a small, safe alphabet.
 */
export const TENANT_NAME_RE = /^[a-z][a-z0-9-]{2,29}$/

export const TENANT_NAME_RULE = '3–30 chars, lowercase, letters/digits/hyphens, start with letter.'

export function isValidTenantName(name: unknown): name is string {
  return typeof name === 'string' && TENANT_NAME_RE.test(name)
}

export function assertValidTenantName(name: unknown): asserts name is string {
  if (!isValidTenantName(name)) {
    throw new Error(`Invalid tenant name: ${TENANT_NAME_RULE}`)
  }
}

function inside(baseDir: string, relative: string): string {
  const base     = path.resolve(baseDir)
  const resolved = path.resolve(base, relative)
  if (!resolved.startsWith(base + path.sep)) {
    throw new Error(`Invalid tenant name: ${TENANT_NAME_RULE}`)
  }
  return resolved
}

/**
 * Join a tenant name (plus an optional file inside the tenant's directory)
 * onto a base directory and make sure the result stays inside it. Names come
 * from URLs, so this is the last line of defence against values like `..`.
 */
export function tenantPath(baseDir: string, name: string, file?: string): string {
  assertValidTenantName(name)
  return inside(baseDir, file ? path.join(name, file) : name)
}

/** Path of a per-tenant file named after the tenant, such as `<name>.conf`. */
export function tenantFile(baseDir: string, name: string, extension: string): string {
  assertValidTenantName(name)
  return inside(baseDir, `${name}${extension}`)
}
