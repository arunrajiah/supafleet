import path from 'path'
import {
  isValidTenantName,
  assertValidTenantName,
  tenantPath,
  tenantFile,
} from '../../src/lib/tenant-name'

const BASE = '/project/tenants'

describe('isValidTenantName', () => {
  it.each(['abc', 'myapp', 'client-2', 'a'.repeat(30)])('accepts %s', (name) => {
    expect(isValidTenantName(name)).toBe(true)
  })

  it.each(['', 'ab', '..', '../etc', 'a/b', 'MyApp', '1app', '-app', 'a'.repeat(31), 'app.conf'])(
    'rejects %p',
    (name) => {
      expect(isValidTenantName(name)).toBe(false)
    },
  )

  it('rejects values that are not strings', () => {
    expect(isValidTenantName(undefined)).toBe(false)
    expect(isValidTenantName(42)).toBe(false)
  })
})

describe('assertValidTenantName', () => {
  it('throws a readable error for a bad name', () => {
    expect(() => assertValidTenantName('..')).toThrow(/Invalid tenant name/)
  })

  it('does nothing for a good name', () => {
    expect(() => assertValidTenantName('myapp')).not.toThrow()
  })
})

describe('tenantPath', () => {
  it('joins the name onto the base directory', () => {
    expect(tenantPath(BASE, 'myapp')).toBe(path.join(BASE, 'myapp'))
  })

  it('joins a file inside the tenant directory', () => {
    expect(tenantPath(BASE, 'myapp', 'config.json')).toBe(path.join(BASE, 'myapp', 'config.json'))
  })

  it.each(['..', '../..', '/etc', 'a/../../x'])('refuses %p', (name) => {
    expect(() => tenantPath(BASE, name)).toThrow(/Invalid tenant name/)
  })
})

describe('tenantFile', () => {
  it('builds <name><extension> in the base directory', () => {
    expect(tenantFile('/conf.d', 'myapp', '.conf')).toBe(path.join('/conf.d', 'myapp.conf'))
  })

  it('refuses a bad name', () => {
    expect(() => tenantFile('/conf.d', '../nginx', '.conf')).toThrow(/Invalid tenant name/)
  })
})
