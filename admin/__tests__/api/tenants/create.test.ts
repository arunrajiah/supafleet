/**
 * Tests for POST /api/tenants (resource limits handling)
 */

import { NextRequest } from 'next/server'

const mockIsAuthenticated = jest.fn()
const mockCreateTenant = jest.fn()

jest.mock('@/lib/auth',   () => ({ isAuthenticated: () => mockIsAuthenticated() }))
jest.mock('@/lib/tenant', () => ({
  listTenants:  jest.fn(),
  createTenant: (...a: unknown[]) => mockCreateTenant(...a),
}))

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { POST } = require('@/app/api/tenants/route') as typeof import('@/app/api/tenants/route')

function makeReq(body: Record<string, unknown>): NextRequest {
  return new NextRequest('http://localhost/api/tenants', {
    method:  'POST',
    headers: { 'content-type': 'application/json' },
    body:    JSON.stringify(body),
  })
}

const ORIGINAL_ENV = { ...process.env }

beforeEach(() => {
  jest.clearAllMocks()
  process.env = { ...ORIGINAL_ENV, DOMAIN: 'example.com' }
  delete process.env.TENANT_MEMORY_LIMIT_MB
  delete process.env.TENANT_CPU_LIMIT
  mockIsAuthenticated.mockResolvedValue(true)
  mockCreateTenant.mockImplementation(async (name: string) => ({ name }))
})

afterAll(() => { process.env = ORIGINAL_ENV })

describe('POST /api/tenants limits', () => {
  it('uses no limits when none are given and no defaults are set', async () => {
    const res = await POST(makeReq({ name: 'myapp' }))
    expect(res.status).toBe(201)
    expect(mockCreateTenant).toHaveBeenCalledWith('myapp', 'http://myapp.example.com', { memoryMb: null, cpus: null })
  })

  it('falls back to the server defaults for omitted fields', async () => {
    process.env.TENANT_MEMORY_LIMIT_MB = '384'
    process.env.TENANT_CPU_LIMIT = '0.5'
    await POST(makeReq({ name: 'myapp', cpus: 1 }))
    expect(mockCreateTenant).toHaveBeenCalledWith('myapp', 'http://myapp.example.com', { memoryMb: 384, cpus: 1 })
  })

  it('lets an explicit null override a server default', async () => {
    process.env.TENANT_MEMORY_LIMIT_MB = '384'
    await POST(makeReq({ name: 'myapp', memoryMb: null }))
    expect(mockCreateTenant).toHaveBeenCalledWith('myapp', 'http://myapp.example.com', { memoryMb: null, cpus: null })
  })

  it('returns 400 for an invalid limit without provisioning', async () => {
    const res = await POST(makeReq({ name: 'myapp', memoryMb: 10 }))
    expect(res.status).toBe(400)
    expect(mockCreateTenant).not.toHaveBeenCalled()
  })

  it('returns 401 when not authenticated', async () => {
    mockIsAuthenticated.mockResolvedValue(false)
    const res = await POST(makeReq({ name: 'myapp' }))
    expect(res.status).toBe(401)
  })
})

describe('POST /api/tenants site URL', () => {
  it('accepts an https site URL', async () => {
    const res = await POST(makeReq({ name: 'myapp', siteUrl: 'https://app.example.org' }))
    expect(res.status).toBe(201)
    expect(mockCreateTenant).toHaveBeenCalledWith('myapp', 'https://app.example.org', expect.anything())
  })

  it('uses the default subdomain when no site URL is given', async () => {
    await POST(makeReq({ name: 'myapp' }))
    expect(mockCreateTenant).toHaveBeenCalledWith('myapp', 'http://myapp.example.com', expect.anything())
  })

  it.each(['javascript:alert(1)', 'ftp://example.org', 'not a url', 'https://a.example\nX=1', 42])(
    'rejects %p without provisioning',
    async (siteUrl) => {
      const res = await POST(makeReq({ name: 'myapp', siteUrl }))
      expect(res.status).toBe(400)
      expect(mockCreateTenant).not.toHaveBeenCalled()
    },
  )
})
