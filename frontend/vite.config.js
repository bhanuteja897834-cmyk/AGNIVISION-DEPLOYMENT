import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { publicAuthConfig } from './src/auth/publicConfig.js'

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  if (command === 'build' && ['preview', 'production'].includes(process.env.VERCEL_ENV) &&
      loadEnv(mode, process.cwd(), 'VITE_API_BASE').VITE_API_BASE) {
    throw new Error('Unset VITE_API_BASE on Vercel so requests use the same-origin API rewrites.')
  }
  const env = loadEnv(mode, process.cwd(), 'VITE_SUPABASE_')
  for (const key of Object.keys(env)) {
    if (!['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY', 'VITE_SUPABASE_ANON_KEY'].includes(key)) {
      throw new Error('Only public Supabase configuration belongs in Vite environment variables.')
    }
  }
  publicAuthConfig(env)

  return {
    plugins: [react()],
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [{ name: 'supabase', test: /[\\/]node_modules[\\/]@supabase[\\/]/ }],
          },
        },
      },
    },
    server: {
      host: '0.0.0.0',
      port: 5173,
    },
  }
})
