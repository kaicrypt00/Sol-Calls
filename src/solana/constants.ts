import { address, type Address } from '@solana/kit'
import {
  ADMIN_WALLETS,
  AGENT_WALLET,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  MIN_BET_RAW,
  PROGRAM_ID,
  PROTOCOL_FEE_BPS,
  RESOLVER_WALLET,
  SOL_DECIMALS,
  SYSTEM_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  TREASURY_WALLET,
  USDC_DECIMALS,
  USDC_MINT,
} from '../constants'

export const SOL_CALLS_PROGRAM_ID: Address = address(PROGRAM_ID)
export const USDC_MINT_ADDRESS: Address = address(USDC_MINT)
export const TOKEN_PROGRAM_ADDR: Address = address(TOKEN_PROGRAM_ID)
export const ASSOCIATED_TOKEN_PROGRAM_ADDR: Address = address(ASSOCIATED_TOKEN_PROGRAM_ID)
export const SYSTEM_PROGRAM_ADDR: Address = address(SYSTEM_PROGRAM_ID)

export const ADMIN_ADDRESSES: readonly Address[] = ADMIN_WALLETS.map((w) => address(w))
export const TREASURY_ADDRESS: Address = address(TREASURY_WALLET)
export const RESOLVER_ADDRESS: Address = address(RESOLVER_WALLET)
export const AGENT_ADDRESS: Address = address(AGENT_WALLET)

export {
  MIN_BET_RAW,
  PROTOCOL_FEE_BPS,
  SOL_DECIMALS,
  USDC_DECIMALS,
}

export const BADGE_THRESHOLDS = [1n, 10n, 100n, 500n] as const

export const SEED_CONFIG = new TextEncoder().encode('config')
export const SEED_VAULT = new TextEncoder().encode('vault')
export const SEED_PREDICTION = new TextEncoder().encode('prediction')
export const SEED_BET = new TextEncoder().encode('bet')
export const SEED_STATS = new TextEncoder().encode('stats')
export const SEED_PROFILE = new TextEncoder().encode('profile')
export const SEED_BADGE = new TextEncoder().encode('badge')
