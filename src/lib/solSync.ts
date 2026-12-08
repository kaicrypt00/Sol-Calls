import { getBase58Decoder, signBytes, type KeyPairSigner } from '@solana/kit'
import { supabase } from './supabase'

export interface AdminAuthPayload {
  address: string
  expiresAt: string
  signature: string
}

const ADMIN_SESSION_PREFIX = 'sol_admin_auth_'
const base58Decoder = getBase58Decoder()

/**
 * Invokes the verified `sol-sync` Supabase Edge Function.
 * Throws a clean Error with the server's message if the call fails.
 */
export async function invokeSolSync<T = { ok: boolean }>(payload: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('sol-sync', {
    body: payload,
  })
  if (error) {
    const errObj = error as { message?: string; context?: Response }
    let msg = errObj.message || 'Sync request failed'
    try {
      const ctx = errObj.context
      if (ctx && typeof ctx.json === 'function') {
        const parsed = (await ctx.json()) as { error?: string }
        if (parsed?.error) msg = parsed.error
      }
    } catch { /* keep fallback message */ }
    throw new Error(msg)
  }
  const resp = data as { ok?: boolean; error?: string } | null
  if (resp?.error) throw new Error(resp.error)
  return data as T
}

/**
 * Signs a deterministic Ed25519 sync proof with the local session signer (zero popup).
 * Preserves exact-case Base58 wallet addresses and returns Base58 signature.
 */
export async function signSessionSync(
  signer: KeyPairSigner,
  walletAddress: string,
  action: 'mint_profile' | 'update_profile' | 'withdraw' | 'deposit',
  txSignature: string,
): Promise<string> {
  const message = `Sol Calls Sync\nAction: ${action}\nWallet: ${walletAddress}\nTx: ${txSignature}`
  const msgBytes = new TextEncoder().encode(message)
  const sigBytes = await signBytes(signer.keyPair.privateKey, msgBytes)
  return base58Decoder.decode(sigBytes)
}

/**
 * Returns a cached 30-minute admin Ed25519 signature or prompts the admin wallet once.
 * Note: preserves exact-case Base58 address.
 */
export async function getAdminAuth(
  signMessageFn: (bytes: Uint8Array) => Promise<Uint8Array>,
  address: string,
): Promise<AdminAuthPayload> {
  const key = ADMIN_SESSION_PREFIX + address
  try {
    const raw = sessionStorage.getItem(key)
    if (raw) {
      const cached = JSON.parse(raw) as AdminAuthPayload
      if (new Date(cached.expiresAt).getTime() - Date.now() > 2 * 60 * 1000) {
        return cached
      }
    }
  } catch { /* ignore */ }

  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString()
  const message = `Sol Calls Admin Session\nAddress: ${address}\nExpires: ${expiresAt}`
  const sigBytes = await signMessageFn(new TextEncoder().encode(message))
  const signature = base58Decoder.decode(sigBytes)
  const auth: AdminAuthPayload = { address, expiresAt, signature }
  try { sessionStorage.setItem(key, JSON.stringify(auth)) } catch { /* ignore */ }
  return auth
}

export const EVENT_CACHE_INVALIDATED = 'solcalls:cache-invalidated'

/**
 * Clears cached UI state in localStorage and notifies DataPrefetchContext to refresh in-memory caches.
 */
export function invalidateClientCaches(walletAddress?: string) {
  try {
    localStorage.removeItem('sol_cache_predictions_all')
    localStorage.removeItem('sol_cache_leaderboard_top50')
    if (walletAddress) {
      localStorage.removeItem('sol_profile_stats_' + walletAddress)
    }
  } catch { /* ignore */ }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(EVENT_CACHE_INVALIDATED))
  }
}

/**
 * Converts a File (max 5MB) to raw base64 (without data URL prefix) for admin banner upload.
 */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const res = typeof reader.result === 'string' ? reader.result : ''
      const idx = res.indexOf(',')
      resolve(idx >= 0 ? res.slice(idx + 1) : res)
    }
    reader.onerror = () => reject(new Error('Failed to read file'))
    reader.readAsDataURL(file)
  })
}
