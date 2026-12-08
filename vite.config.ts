import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

function supabasePrefetchPlugin(url: string, anonKey: string): Plugin {
  return {
    name: 'sol-calls-supabase-prefetch',
    transformIndexHtml(html) {
      return html
        .replace('__SOL_SUPABASE_URL__', url)
        .replace('__SOL_SUPABASE_KEY__', anonKey)
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const nodeEnv = mode === 'production' ? 'production' : 'development'

  return {
    plugins: [
      react(),
      supabasePrefetchPlugin(
        env.VITE_SUPABASE_URL ?? '',
        env.VITE_SUPABASE_ANON_KEY ?? '',
      ),
    ],
    define: {
      'process.env.NODE_ENV': JSON.stringify(nodeEnv),
      'process.env["NODE_ENV"]': JSON.stringify(nodeEnv),
      'process.env': JSON.stringify({ NODE_ENV: nodeEnv }),
    },
    cacheDir: 'node_modules/.vite',
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
      dedupe: ['react', 'react-dom'],
    },
    optimizeDeps: {
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'react/jsx-runtime',
        '@tanstack/react-query',
        '@solana/kit',
        '@solana/kit-plugin-rpc',
        '@solana/kit-plugin-wallet',
        '@solana/kit-plugin-signer',
        '@solana/react',
        'react-router-dom',
        '@supabase/supabase-js',
      ],
    },
    server: {
      allowedHosts: true,
      cors: true,
    },
  }
})
