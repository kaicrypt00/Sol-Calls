/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SOLANA_CLUSTER?: string
  readonly VITE_SOLANA_RPC_URL?: string
  readonly VITE_SOLANA_WS_URL?: string
  readonly VITE_PROGRAM_ID?: string
  readonly VITE_USDC_MINT?: string
  readonly VITE_SUPABASE_URL?: string
  readonly VITE_SUPABASE_ANON_KEY?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
