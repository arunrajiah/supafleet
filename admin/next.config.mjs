/** @type {import('next').NextConfig} */
const config = {
  output: 'standalone',
  experimental: {
    // Starts the backup scheduler (src/instrumentation.ts) when the server boots.
    instrumentationHook: true,
    serverComponentsExternalPackages: ['dockerode', 'docker-modem', 'ssh2'],
  },
}

export default config
