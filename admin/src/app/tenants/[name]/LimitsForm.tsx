'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

interface Props {
  tenantName: string
  memoryMb:   number | null
  cpus:       number | null
}

export default function LimitsForm({ tenantName, memoryMb, cpus }: Props) {
  const router = useRouter()
  const [mem, setMem]         = useState(memoryMb ? String(memoryMb) : '')
  const [cpu, setCpu]         = useState(cpus ? String(cpus) : '')
  const [loading, setLoading] = useState(false)
  const [result, setResult]   = useState<{ ok: boolean; message: string } | null>(null)

  const unchanged = mem === (memoryMb ? String(memoryMb) : '') && cpu === (cpus ? String(cpus) : '')

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setResult(null)
    try {
      const res = await fetch(`/api/tenants/${encodeURIComponent(tenantName)}/containers`, {
        method:  'POST',
        headers: { 'content-type': 'application/json' },
        body:    JSON.stringify({ action: 'set-limits', memoryMb: mem || null, cpus: cpu || null }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
      setResult({ ok: true, message: 'Saved and applied' })
      setTimeout(() => router.refresh(), 800)
    } catch (err) {
      setResult({ ok: false, message: err instanceof Error ? err.message : 'Unknown error' })
    } finally {
      setLoading(false)
    }
  }

  const input = 'w-full bg-gray-950 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600 focus:outline-none focus:border-brand'

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs text-gray-500 mb-1.5">Memory for the project (MB)</label>
          <input
            type="number" min={256} max={65536} step={1}
            value={mem} onChange={(e) => setMem(e.target.value)}
            placeholder="No limit" className={input}
          />
        </div>
        <div>
          <label className="block text-xs text-gray-500 mb-1.5">CPUs per service</label>
          <input
            type="number" min={0.1} max={64} step={0.1}
            value={cpu} onChange={(e) => setCpu(e.target.value)}
            placeholder="No limit" className={input}
          />
        </div>
      </div>
      <p className="text-xs text-gray-600">
        Memory is split across the services: Auth 20%, REST 30%, Storage 50%.
        Below about 384 MB the Storage service may be restarted under load.
        Saving recreates this project&apos;s services, so its API is unavailable for a few seconds.
        Leave a field empty for no limit.
      </p>
      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={loading || unchanged}
          className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed bg-brand text-black hover:bg-brand/90"
        >
          {loading ? 'Applying…' : 'Save limits'}
        </button>
        {result?.ok === true  && <span className="text-xs text-green-400">✓ {result.message}</span>}
        {result?.ok === false && <span className="text-xs text-red-400">✗ {result.message}</span>}
      </div>
    </form>
  )
}
