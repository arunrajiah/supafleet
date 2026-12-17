/**
 * Runs once when the admin server starts. Starts the backup scheduler on the
 * Node.js runtime only.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.BACKUP_SCHEDULER !== 'off') {
    const { startBackupScheduler } = await import('./lib/backup-scheduler')
    startBackupScheduler()
  }
}
