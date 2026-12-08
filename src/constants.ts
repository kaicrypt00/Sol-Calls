/**
 * Sol Calls — Program addresses, protocol roles, and constants
 * Note: Solana Base58 addresses are strictly case-sensitive. Never call .toLowerCase() on them.
 */

export const PROGRAM_ID: string =
  String(import.meta.env.VITE_PROGRAM_ID ?? '').trim() ||
  'o287gUCYmFxrRtaroEqoj2iEg9ZLJHKqfbtU6WSuRWS'

export const USDC_MINT: string =
  String(import.meta.env.VITE_USDC_MINT ?? '').trim() ||
  '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'

export const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' as const
export const ASSOCIATED_TOKEN_PROGRAM_ID = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL' as const
export const SYSTEM_PROGRAM_ID = '11111111111111111111111111111111' as const

// Two fixed program admins (Main wallets — exact Base58)
export const ADMIN_WALLETS = [
  '5Y3oURmW3GnW4sLGyeLjv2egxU6r4hG4Ah61YscmETaZ',
  '5ejJ5qRgE3Di4yw6ARKNW7hhJ1qKtvvJdjD69x5eYEqm',
] as const

export const TREASURY_WALLET = '3zkSdoKJtADN3wiUD8CaeMEBAL3AooRVcXBf96FkV4Hf' as const
export const RESOLVER_WALLET = '4VApmXs1ndfTPbxFBNyemzinXt9n9X6JLBHdm7rgLnf1' as const
export const AGENT_WALLET    = '4q7ScyqsQ4vHdpKWfhCWCHNBwi7b9MM7tFmVwesabiy8' as const

// Prediction market rules (matching sol_calls Anchor program)
// Min bet: 0.1 USDC = 100_000 base units (6 decimals)
export const MIN_BET_RAW = 100_000n
export const MIN_BET_DISPLAY = '0.1'
export const PROTOCOL_FEE_BPS = 300n // 3% on winning profit only

export const USDC_DECIMALS = 6
export const SOL_DECIMALS = 9

// Status enum indices matching on-chain PredictionStatus
export const PREDICTION_STATUS = {
  OPEN: 0,
  LOCKED: 1,
  YES_WINS: 2,
  NO_WINS: 3,
  REFUNDED: 4,
} as const

export const SIDE_YES = 1
export const SIDE_NO = 2

// Session wallet
export const SESSION_WALLET_PREFIX = 'sc_sw_'
export const DEFAULT_SESSION_SOL_TOPUP = '0.02'
export const SIGN_MESSAGE = `Sol Calls: Activate your Sol Calls Session Wallet.\nThis creates a deterministic session wallet for seamless calls without transaction popups.\nThis signature is free and off-chain. Your main wallet funds cannot be accessed through this signature.`

// Custom window events
export const EVENT_SESSION_WALLET_READY = 'solcalls:session-wallet-ready'
export const EVENT_BET_PLACED = 'solcalls-bet-placed'

// App URL
export const APP_URL = 'https://sol-calls.vercel.app'

// Supabase (publishable / anon key only)
export const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL ?? ''
export const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY ?? ''
