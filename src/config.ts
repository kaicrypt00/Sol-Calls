/**
 * Solana cluster configuration — Sol Calls
 * Single source of truth for cluster, RPC, and Explorer links.
 */

export type SolanaCluster = 'devnet' | 'mainnet-beta'

const rawCluster = String(import.meta.env.VITE_SOLANA_CLUSTER ?? 'devnet').trim().toLowerCase()
export const SOLANA_CLUSTER: SolanaCluster = rawCluster === 'mainnet-beta' ? 'mainnet-beta' : 'devnet'

export const SOLANA_WALLET_CHAIN = SOLANA_CLUSTER === 'mainnet-beta' ? 'solana:mainnet' : 'solana:devnet'
export const IS_DEVNET = SOLANA_CLUSTER === 'devnet'

export const SOLANA_RPC_URL: string =
  String(import.meta.env.VITE_SOLANA_RPC_URL ?? '').trim() ||
  (SOLANA_CLUSTER === 'mainnet-beta'
    ? 'https://api.mainnet-beta.solana.com'
    : 'https://api.devnet.solana.com')

export const SOLANA_WS_URL: string | undefined =
  String(import.meta.env.VITE_SOLANA_WS_URL ?? '').trim() || undefined

export const EXPLORER_BASE_URL = 'https://explorer.solana.com'
export const EXPLORER_URL = EXPLORER_BASE_URL

export function getExplorerTxUrl(signature: string): string {
  return IS_DEVNET
    ? `${EXPLORER_BASE_URL}/tx/${signature}?cluster=devnet`
    : `${EXPLORER_BASE_URL}/tx/${signature}`
}

export function getExplorerAddressUrl(address: string): string {
  return IS_DEVNET
    ? `${EXPLORER_BASE_URL}/address/${address}?cluster=devnet`
    : `${EXPLORER_BASE_URL}/address/${address}`
}

export function getClusterLabel(): string {
  return IS_DEVNET ? 'Solana Devnet' : 'Solana Mainnet'
}
