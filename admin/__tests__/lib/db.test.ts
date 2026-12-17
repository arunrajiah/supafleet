const mockQuery   = jest.fn()
const mockConnect = jest.fn()
const mockEnd     = jest.fn()

jest.mock('pg', () => {
  const actual = jest.requireActual('pg')
  return {
    ...actual,
    Client: jest.fn().mockImplementation(() => ({
      connect: mockConnect,
      query:   mockQuery,
      end:     mockEnd,
    })),
  }
})

import { quoteTenantDbName, createTenantDatabase, dropTenantDatabase } from '../../src/lib/db'

beforeEach(() => {
  jest.clearAllMocks()
  mockConnect.mockResolvedValue(undefined)
  mockQuery.mockResolvedValue({ rows: [] })
  mockEnd.mockResolvedValue(undefined)
})

describe('quoteTenantDbName', () => {
  it('quotes a tenant database name', () => {
    expect(quoteTenantDbName('tenant_my_app')).toBe('"tenant_my_app"')
  })

  it.each(['postgres', 'tenant_', 'tenant_x"; DROP DATABASE postgres; --', 'tenant_My', 'tenant_a b'])(
    'refuses %p',
    (name) => {
      expect(() => quoteTenantDbName(name)).toThrow(/Invalid tenant database name/)
    },
  )
})

describe('createTenantDatabase', () => {
  it('creates the quoted database', async () => {
    await createTenantDatabase('tenant_myapp')
    expect(mockQuery).toHaveBeenCalledWith('CREATE DATABASE "tenant_myapp"')
  })

  it('refuses a bad name without connecting', async () => {
    await expect(createTenantDatabase('postgres')).rejects.toThrow(/Invalid tenant database name/)
    expect(mockConnect).not.toHaveBeenCalled()
  })
})

describe('dropTenantDatabase', () => {
  it('drops the quoted database', async () => {
    await dropTenantDatabase('tenant_myapp')
    expect(mockQuery).toHaveBeenLastCalledWith('DROP DATABASE IF EXISTS "tenant_myapp"')
  })

  it('refuses a bad name without connecting', async () => {
    await expect(dropTenantDatabase('template1')).rejects.toThrow(/Invalid tenant database name/)
    expect(mockConnect).not.toHaveBeenCalled()
  })
})
