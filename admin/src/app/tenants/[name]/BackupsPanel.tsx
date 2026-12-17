'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

interface Backup {
  id:           string
  createdAt:    string
  dbBytes:      number | null
  storageBytes: number | null
}

interface Props {
  tenantName: string
  enabled:    boolean
  everyHours: number
  keep:       number
  backups:    Backup[]
  running:    boolean
  lastError:  { at: string; message: string } | null
}

function formatBytes(n: number | null): string {
  if (n === null) return 'none'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export default function BackupsPanel(props: Props) {
  const { tenantName, backups, running, lastError } = props
  const router = useRouter()
  const base   = `/api/tenants/${encodeURIComponent(tenantName)}/backups`
  // Backup ids are checked on the server, and are encoded here as well so a
  // listed file name can never change where a link or request points.
  const backupUrl = (id: string, part?: 'db' | 'storage') =>
    `${base}/${encodeURIComponent(id)}${part ? `?part=${part}` : ''}`

  const [enabled, setEnabled]       = useState(props.enabled)
  const [everyHours, setEveryHours] = useState(String(props.everyHours))
  const [keep, setKeep]             = useState(String(props.keep))
  const [busy, setBusy]             = useState<string | null>(null)
  const [result, setResult]         = useState<{ ok: boolean; message: string } | null>(null)

  const unchanged =
    enabled === props.enabled && everyHours === String(props.everyHours) && keep === String(props.keep)

  async function call(kind: string, url: string, init: RequestInit, okMessage: string) {
    setBusy(kind)
    setResult(null)
    try {
      const res  = await fetch(url, init)
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
      setResult({ ok: true, message: okMessage })
      setTimeout(() => router.refresh(), 500)
    } catch (err) {
      setResult({ ok: false, message: err instanceof Error ? err.message : 'Unknown error' })
    } finally {
      setBusy(null)
    }
  }

  const post = (body: object): RequestInit => ({
    method:  'POST',
    headers: { 'content-type': 'application/json' },
    body:    JSON.stringify(body),
  })

  function saveSettings(e: React.FormEvent) {
    e.preventDefault()
    call('save', base, post({ action: 'settings', enabled, everyHours, keep }), 'Schedule saved')
  }

  function runNow() {
    call('run', base, post({ action: 'run' }), 'Backup finished')
  }

  function remove(id: string) {
    if (!confirm(`Delete the backup from ${new Date(backups.find(b => b.id === id)!.createdAt).toLocaleString()}?`)) return
    call(id, backupUrl(id), { method: 'DELETE' }, 'Backup deleted')
  }

  const input = 'w-full bg-gray-950 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600 focus:outline-none focus:border-brand'

  return (
    <div className="space-y-5">
      <form onSubmit={saveSettings} className="space-y-4">
        <label className="flex items-center gap-2 text-sm text-gray-300">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="accent-brand"
          />
          Back up on a schedule
        </label>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs text-gray-500 mb-1.5">Hours between backups</label>
            <input type="number" min={1} max={168} step={1} value={everyHours}
              onChange={(e) => setEveryHours(e.target.value)} className={input} />
          </div>
          <div>
            <label className="block text-xs text-gray-500 mb-1.5">Backups to keep</label>
            <input type="number" min={1} max={90} step={1} value={keep}
              onChange={(e) => setKeep(e.target.value)} className={input} />
          </div>
        </div>

        <p className="text-xs text-gray-600">
          Each backup is a database dump plus the project&apos;s Storage files, saved under{' '}
          <span className="font-mono">backups/{tenantName}/</span> on the server. Older backups beyond the
          number to keep are deleted after each new one. Copy them off the server too.
        </p>

        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={busy !== null || unchanged}
            className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed bg-brand text-black hover:bg-brand/90"
          >
            {busy === 'save' ? 'Saving…' : 'Save schedule'}
          </button>
          <button
            type="button"
            onClick={runNow}
            disabled={busy !== null || running}
            className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed bg-gray-800 text-gray-200 hover:bg-gray-700"
          >
            {busy === 'run' || running ? 'Backing up…' : 'Back up now'}
          </button>
          {result?.ok === true  && <span className="text-xs text-green-400">✓ {result.message}</span>}
          {result?.ok === false && <span className="text-xs text-red-400">✗ {result.message}</span>}
        </div>
      </form>

      {lastError && (
        <p className="text-xs text-red-400">
          Last backup failed {new Date(lastError.at).toLocaleString()}: {lastError.message}
        </p>
      )}

      <div className="border-t border-gray-800 pt-4">
        {backups.length === 0 ? (
          <p className="text-xs text-gray-500">No backups yet.</p>
        ) : (
          <table className="w-full text-xs">
            <thead>
              <tr className="text-gray-500 text-left">
                <th className="font-normal pb-2">Taken</th>
                <th className="font-normal pb-2">Database</th>
                <th className="font-normal pb-2">Storage</th>
                <th className="pb-2" />
              </tr>
            </thead>
            <tbody>
              {backups.map((b) => (
                <tr key={b.id} className="border-t border-gray-800/60 text-gray-300">
                  <td className="py-2">{new Date(b.createdAt).toLocaleString()}</td>
                  <td className="py-2">
                    <a className="hover:text-brand" href={backupUrl(b.id, 'db')}>{formatBytes(b.dbBytes)} ↓</a>
                  </td>
                  <td className="py-2">
                    {b.storageBytes === null ? (
                      <span className="text-gray-600">none</span>
                    ) : (
                      <a className="hover:text-brand" href={backupUrl(b.id, 'storage')}>{formatBytes(b.storageBytes)} ↓</a>
                    )}
                  </td>
                  <td className="py-2 text-right">
                    <button
                      onClick={() => remove(b.id)}
                      disabled={busy !== null}
                      className="text-gray-500 hover:text-red-400 disabled:opacity-40"
                    >
                      {busy === b.id ? 'Deleting…' : 'Delete'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
