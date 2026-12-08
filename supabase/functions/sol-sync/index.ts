// supabase/functions/sol-sync/index.ts
// Sol Calls — Verified Server-Side Sync Edge Function (Solana)
// All database & storage mutations pass through here using SUPABASE_SERVICE_ROLE_KEY.
// User writes are verified directly against Solana RPC transactions/accounts & Ed25519 signatures.
// Admin off-chain writes require a valid Ed25519 signature from ADMIN_ONE or ADMIN_TWO.

import { createClient } from 'npm:@supabase/supabase-js@2.118.0'

const SOLANA_RPC_URL = Deno.env.get('SOLANA_RPC_URL') || 'https://api.devnet.solana.com'
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

const SOL_CALLS_PROGRAM_ID =
  Deno.env.get('SOL_CALLS_PROGRAM_ID') || 'o287gUCYmFxrRtaroEqoj2iEg9ZLJHKqfbtU6WSuRWS'

const USDC_MINT = Deno.env.get('USDC_MINT') || '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'

const ADMIN_WALLETS = new Set([
  '5Y3oURmW3GnW4sLGyeLjv2egxU6r4hG4Ah61YscmETaZ',
  '5ejJ5qRgE3Di4yw6ARKNW7hhJ1qKtvvJdjD69x5eYEqm',
])

const RESOLVER_WALLET =
  Deno.env.get('RESOLVER_WALLET') || '4VApmXs1ndfTPbxFBNyemzinXt9n9X6JLBHdm7rgLnf1'

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
})

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

// ─── Pure Zero-Dep Solana Helpers (Base58, PDA, Borsh, Ed25519) ─────────────
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const BASE58_MAP = new Map<string, number>([...BASE58_ALPHABET].map((c, i) => [c, i]))

function base58Encode(bytes: Uint8Array): string {
  let n = 0n
  for (const b of bytes) n = (n << 8n) + BigInt(b)
  let out = ''
  while (n > 0n) {
    out = BASE58_ALPHABET[Number(n % 58n)] + out
    n /= 58n
  }
  for (const b of bytes) {
    if (b === 0) out = '1' + out
    else break
  }
  return out
}

function base58Decode(str: string): Uint8Array {
  let n = 0n
  for (const c of str) {
    const val = BASE58_MAP.get(c)
    if (val === undefined) throw new Error('Invalid Base58 character')
    n = n * 58n + BigInt(val)
  }
  const bytes: number[] = []
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn))
    n >>= 8n
  }
  for (const c of str) {
    if (c === '1') bytes.unshift(0)
    else break
  }
  return new Uint8Array(bytes)
}

function encodeU64LE(val: bigint): Uint8Array {
  const buf = new Uint8Array(8)
  new DataView(buf.buffer).setBigUint64(0, val, true)
  return buf
}

// Ed25519 compressed curve check for exact Solana PDA derivation
const ED25519_P = (1n << 255n) - 19n
const ED25519_D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let r = 1n
  let b = ((base % mod) + mod) % mod
  let e = exp
  while (e > 0n) {
    if (e & 1n) r = (r * b) % mod
    e >>= 1n
    b = (b * b) % mod
  }
  return r
}

function isOnEd25519Curve(bytes: Uint8Array): boolean {
  let y = 0n
  for (let i = 0; i < 32; i++) y += BigInt(bytes[i]) << BigInt(8 * i)
  const sign = (y >> 255n) & 1n
  y &= (1n << 255n) - 1n
  if (y >= ED25519_P) return false

  const y2 = (y * y) % ED25519_P
  const u = (y2 - 1n + ED25519_P) % ED25519_P
  const v = (ED25519_D * y2 + 1n) % ED25519_P
  const v3 = (((v * v) % ED25519_P) * v) % ED25519_P
  const v7 = (((v3 * v3) % ED25519_P) * v) % ED25519_P
  const uv3 = (u * v3) % ED25519_P
  const uv7 = (u * v7) % ED25519_P
  const x = (uv3 * modPow(uv7, (ED25519_P - 5n) >> 3n, ED25519_P)) % ED25519_P
  const vx2 = (v * ((x * x) % ED25519_P)) % ED25519_P
  if (vx2 !== u && vx2 !== (ED25519_P - u) % ED25519_P) return false
  if (x === 0n && sign === 1n) return false
  return true
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()
const PROGRAM_ID_BYTES = base58Decode(SOL_CALLS_PROGRAM_ID)
const PDA_MARKER = textEncoder.encode('ProgramDerivedAddress')

async function derivePda(seeds: Uint8Array[]): Promise<string> {
  for (let bump = 255; bump >= 0; bump--) {
    const parts = [...seeds, new Uint8Array([bump]), PROGRAM_ID_BYTES, PDA_MARKER]
    const total = parts.reduce((sum, part) => sum + part.length, 0)
    const buf = new Uint8Array(total)
    let offset = 0
    for (const part of parts) {
      buf.set(part, offset)
      offset += part.length
    }
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', buf))
    if (!isOnEd25519Curve(hash)) {
      return base58Encode(hash)
    }
  }
  throw new Error('Failed to derive PDA')
}

const SEED_PREDICTION = textEncoder.encode('prediction')
const SEED_BET = textEncoder.encode('bet')
const SEED_PROFILE = textEncoder.encode('profile')

// Anchor account discriminators
const PREDICTION_ACCT_DISC = new Uint8Array([98, 127, 141, 187, 218, 33, 8, 14])
const BET_ACCT_DISC = new Uint8Array([147, 23, 35, 59, 15, 75, 155, 32])
const BET_ACCT_DISC_B58 = base58Encode(BET_ACCT_DISC)
const PROFILE_ACCT_DISC = new Uint8Array([184, 101, 165, 188, 95, 63, 127, 188])

// Anchor CPI self-log tag (emit_cpi!)
const ANCHOR_EVENT_IX_TAG = new Uint8Array([228, 69, 165, 46, 81, 203, 154, 29])

// Anchor Event Discriminators (matching Codama generated/events/*)
const EVENT_DISC = {
  PredictionCreated: new Uint8Array([132, 136, 244, 237, 14, 12, 159, 159]),
  BetPlaced: new Uint8Array([88, 88, 145, 226, 126, 206, 32, 0]),
  WinningsClaimed: new Uint8Array([187, 184, 29, 196, 54, 117, 70, 150]),
  RefundClaimed: new Uint8Array([136, 64, 242, 99, 4, 244, 208, 130]),
  BettingLocked: new Uint8Array([47, 160, 87, 25, 158, 169, 138, 225]),
  BettingUnlocked: new Uint8Array([42, 169, 157, 163, 180, 125, 213, 138]),
  DeadlineExtended: new Uint8Array([100, 53, 50, 91, 205, 71, 0, 103]),
  PredictionRefunded: new Uint8Array([161, 252, 152, 42, 202, 252, 251, 42]),
  WinnerDeclared: new Uint8Array([58, 14, 239, 225, 166, 50, 207, 70]),
  ProfileMinted: new Uint8Array([101, 45, 3, 217, 158, 159, 159, 122]),
  ProfileUpdated: new Uint8Array([186, 248, 62, 98, 112, 98, 161, 252]),
  BadgeMinted: new Uint8Array([53, 227, 68, 72, 115, 78, 25, 14]),
} as const

type EventName = keyof typeof EVENT_DISC

const BADGE_NAMES = ['Starter', 'Caller', 'Oracle', 'OG']

const BANNER_EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  })
}

function isSafePfpUrl(url: string): boolean {
  if (!url) return true
  if (/^https:\/\//i.test(url)) return true
  return /^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(url)
}

function isSafeBannerUrl(url: string): boolean {
  if (!url) return true
  if (url.startsWith('/') && !url.startsWith('//')) return true
  return /^https:\/\//i.test(url)
}

function extractSafeBannerPath(url: string): string | null {
  if (!url || !url.includes('/banners/')) return null
  const raw = url.split('/banners/')[1]?.split(/[?#]/)[0]?.replace(/^\/+/, '') ?? ''
  if (!raw || raw.includes('..') || raw.includes('\\')) return null
  return raw
}

function isValidTxSignature(val: unknown): val is string {
  return typeof val === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(val.trim())
}

function isValidSolanaAddress(val: unknown): val is string {
  if (typeof val !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(val)) return false
  try {
    return base58Decode(val).length === 32
  } catch {
    return false
  }
}

function parsePositiveId(val: unknown): number {
  const n = Number(val)
  if (!Number.isInteger(n) || n <= 0) throw new Error('Invalid predictionId')
  return n
}

function statusEnumToDb(s: number): 'open' | 'locked' | 'yes_wins' | 'no_wins' | 'refunded' {
  switch (s) {
    case 1: return 'locked'
    case 2: return 'yes_wins'
    case 3: return 'no_wins'
    case 4: return 'refunded'
    default: return 'open'
  }
}

function rawUsdcToNumber(raw: bigint): number {
  return Number(raw) / 1_000_000
}

function bytesEqualPrefix(data: Uint8Array, prefix: Uint8Array): boolean {
  if (data.length < prefix.length) return false
  for (let i = 0; i < prefix.length; i++) {
    if (data[i] !== prefix[i]) return false
  }
  return true
}

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

// ─── Borsh Cursor & Account/Event Decoders ────────────────────────────────────
class BorshReader {
  private offset = 0
  private readonly view: DataView
  constructor(private readonly data: Uint8Array) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  }
  skip(n: number) {
    this.offset += n
  }
  readU8(): number {
    const v = this.data[this.offset]
    this.offset += 1
    return v
  }
  readBool(): boolean {
    return this.readU8() !== 0
  }
  readU64(): bigint {
    const v = this.view.getBigUint64(this.offset, true)
    this.offset += 8
    return v
  }
  readI64(): bigint {
    const v = this.view.getBigInt64(this.offset, true)
    this.offset += 8
    return v
  }
  readPubkey(): string {
    const v = base58Encode(this.data.subarray(this.offset, this.offset + 32))
    this.offset += 32
    return v
  }
  readString(): string {
    const len = this.view.getUint32(this.offset, true)
    this.offset += 4
    const s = textDecoder.decode(this.data.subarray(this.offset, this.offset + len))
    this.offset += len
    return s
  }
}

interface OnChainPrediction {
  id: bigint
  deadline: bigint
  status: number
  yesPool: bigint
  noPool: bigint
  totalBettors: bigint
  createdAt: bigint
  title: string
  description: string
  bannerUrl: string
}

interface OnChainBet {
  prediction: string
  bettor: string
  side: number
  amount: bigint
  claimed: boolean
}

interface OnChainProfile {
  authority: string
  mintedAt: bigint
  name: string
  bio: string
  pfpHash: string
  xUsername: string
}

function decodePredictionAccount(data: Uint8Array): OnChainPrediction {
  if (!bytesEqualPrefix(data, PREDICTION_ACCT_DISC)) {
    throw new Error('Account does not match Prediction discriminator')
  }
  const r = new BorshReader(data)
  r.skip(8)
  const id = r.readU64()
  const deadline = r.readI64()
  const status = r.readU8()
  const yesPool = r.readU64()
  const noPool = r.readU64()
  const totalBettors = r.readU64()
  const createdAt = r.readI64()
  r.skip(1) // bump
  const title = r.readString()
  const description = r.readString()
  const bannerUrl = r.readString()
  return { id, deadline, status, yesPool, noPool, totalBettors, createdAt, title, description, bannerUrl }
}

function decodeBetAccount(data: Uint8Array): OnChainBet {
  if (!bytesEqualPrefix(data, BET_ACCT_DISC)) {
    throw new Error('Account does not match Bet discriminator')
  }
  const r = new BorshReader(data)
  r.skip(8)
  const prediction = r.readPubkey()
  const bettor = r.readPubkey()
  const side = r.readU8()
  const amount = r.readU64()
  const claimed = r.readBool()
  return { prediction, bettor, side, amount, claimed }
}

function decodeProfileAccount(data: Uint8Array): OnChainProfile {
  if (!bytesEqualPrefix(data, PROFILE_ACCT_DISC)) {
    throw new Error('Account does not match Profile discriminator')
  }
  const r = new BorshReader(data)
  r.skip(8)
  const authority = r.readPubkey()
  const mintedAt = r.readI64()
  r.skip(1) // bump
  const name = r.readString()
  const bio = r.readString()
  const pfpHash = r.readString()
  const xUsername = r.readString()
  return { authority, mintedAt, name, bio, pfpHash, xUsername }
}

// ─── Solana JSON-RPC Helpers ──────────────────────────────────────────────────
async function rpcCall<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(SOLANA_RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  if (!res.ok) throw new Error(`Solana RPC HTTP ${res.status}`)
  const payload = await res.json() as { result?: T; error?: { message?: string } }
  if (payload.error) throw new Error(payload.error.message || `Solana RPC ${method} error`)
  return payload.result as T
}

interface RpcAccountKey {
  pubkey: string
  signer: boolean
  writable: boolean
}

interface RpcTokenBalance {
  accountIndex: number
  mint: string
  owner?: string
  uiTokenAmount?: { amount: string; decimals: number }
}

interface RpcTransactionResult {
  slot: number
  transaction: {
    message: {
      accountKeys: Array<RpcAccountKey | string>
      instructions: unknown[]
    }
  }
  meta: {
    err: unknown
    logMessages?: string[]
    preTokenBalances?: RpcTokenBalance[]
    postTokenBalances?: RpcTokenBalance[]
    innerInstructions?: Array<{
      index: number
      instructions: Array<{ programId?: string; data?: string }>
    }>
  } | null
}

async function waitForConfirmedTx(sig: string): Promise<RpcTransactionResult> {
  const cleanSig = sig.trim()
  for (let attempt = 0; attempt < 8; attempt++) {
    const tx = await rpcCall<RpcTransactionResult | null>('getTransaction', [
      cleanSig,
      { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' },
    ]).catch(() => null)
    if (tx) {
      if (tx.meta?.err != null) {
        throw new Error('Transaction reverted or failed on-chain')
      }
      return tx
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error('Confirmed transaction not found on Solana RPC yet')
}

function getTxSigners(tx: RpcTransactionResult): Set<string> {
  const signers = new Set<string>()
  for (const key of tx.transaction?.message?.accountKeys ?? []) {
    if (typeof key === 'object' && key !== null && key.signer && key.pubkey) {
      signers.add(key.pubkey)
    }
  }
  return signers
}

async function derivePredictionPda(id: number | bigint): Promise<string> {
  return derivePda([SEED_PREDICTION, encodeU64LE(BigInt(id))])
}

async function deriveBetPda(predPda: string, bettor: string): Promise<string> {
  return derivePda([SEED_BET, base58Decode(predPda), base58Decode(bettor)])
}

async function deriveProfilePda(wallet: string): Promise<string> {
  return derivePda([SEED_PROFILE, base58Decode(wallet)])
}

async function fetchAccountBytes(pda: string): Promise<Uint8Array | null> {
  const res = await rpcCall<{ value: { data: [string, string] } | null }>('getAccountInfo', [
    pda,
    { encoding: 'base64', commitment: 'confirmed' },
  ])
  if (!res?.value?.data?.[0]) return null
  return decodeBase64(res.value.data[0])
}

async function fetchPredictionFromChain(id: number | bigint): Promise<{ pda: string; data: OnChainPrediction } | null> {
  const pda = await derivePredictionPda(id)
  const raw = await fetchAccountBytes(pda)
  if (!raw) return null
  return { pda, data: decodePredictionAccount(raw) }
}

async function fetchBetFromChain(predPda: string, bettor: string): Promise<OnChainBet | null> {
  const betPda = await deriveBetPda(predPda, bettor)
  const raw = await fetchAccountBytes(betPda)
  if (!raw) return null
  return decodeBetAccount(raw)
}

async function fetchProfileFromChain(wallet: string): Promise<OnChainProfile | null> {
  const profilePda = await deriveProfilePda(wallet)
  const raw = await fetchAccountBytes(profilePda)
  if (!raw) return null
  return decodeProfileAccount(raw)
}

async function fetchAllMarketBetsFromChain(predPda: string): Promise<OnChainBet[]> {
  const rows = await rpcCall<Array<{ pubkey: string; account: { data: [string, string] } }>>(
    'getProgramAccounts',
    [
      SOL_CALLS_PROGRAM_ID,
      {
        encoding: 'base64',
        commitment: 'confirmed',
        filters: [
          { memcmp: { offset: 0, bytes: BET_ACCT_DISC_B58 } },
          { memcmp: { offset: 8, bytes: predPda } },
        ],
      },
    ],
  )
  const bets: OnChainBet[] = []
  for (const row of rows ?? []) {
    if (!row?.account?.data?.[0]) continue
    bets.push(decodeBetAccount(decodeBase64(row.account.data[0])))
  }
  return bets
}

// ─── Anchor Program Event Extractor (invoke-stack verified) ──────────────────
function extractProgramEventPayloads(tx: RpcTransactionResult): Uint8Array[] {
  const payloads: Uint8Array[] = []
  const logs = tx.meta?.logMessages ?? []
  const stack: string[] = []

  for (const line of logs) {
    const invokeMatch = line.match(/^Program ([1-9A-HJ-NP-Za-km-z]+) invoke \[(\d+)\]$/)
    if (invokeMatch) {
      stack.push(invokeMatch[1])
      continue
    }
    const endMatch = line.match(/^Program ([1-9A-HJ-NP-Za-km-z]+) (?:success|failed:.*)$/)
    if (endMatch) {
      if (stack.length > 0 && stack[stack.length - 1] === endMatch[1]) {
        stack.pop()
      }
      continue
    }
    if (stack[stack.length - 1] === SOL_CALLS_PROGRAM_ID && line.startsWith('Program data: ')) {
      const b64 = line.slice('Program data: '.length).trim()
      if (b64) {
        try {
          payloads.push(decodeBase64(b64))
        } catch {
          // ignore malformed log data
        }
      }
    }
  }

  for (const group of tx.meta?.innerInstructions ?? []) {
    for (const ix of group.instructions ?? []) {
      if (ix.programId !== SOL_CALLS_PROGRAM_ID || !ix.data) continue
      try {
        const raw = base58Decode(ix.data)
        if (bytesEqualPrefix(raw, ANCHOR_EVENT_IX_TAG) && raw.length > 16) {
          payloads.push(raw.subarray(8))
        }
      } catch {
        // ignore non-base58 instruction payload
      }
    }
  }

  return payloads
}

function decodeEvent<T extends EventName>(tx: RpcTransactionResult, eventName: T): Record<string, unknown> | null {
  const disc = EVENT_DISC[eventName]
  const payloads = extractProgramEventPayloads(tx)

  for (const raw of payloads) {
    if (!bytesEqualPrefix(raw, disc)) continue
    const r = new BorshReader(raw)
    r.skip(8)
    switch (eventName) {
      case 'PredictionCreated':
        return {
          id: r.readU64(),
          title: r.readString(),
          deadline: r.readI64(),
          createdAt: r.readI64(),
        }
      case 'BetPlaced':
        return {
          predictionId: r.readU64(),
          bettor: r.readPubkey(),
          side: r.readU8(),
          amount: r.readU64(),
        }
      case 'WinningsClaimed':
        return {
          predictionId: r.readU64(),
          bettor: r.readPubkey(),
          payout: r.readU64(),
          fee: r.readU64(),
        }
      case 'RefundClaimed':
        return {
          predictionId: r.readU64(),
          bettor: r.readPubkey(),
          amount: r.readU64(),
        }
      case 'BettingLocked':
        return { id: r.readU64(), lockedAt: r.readI64() }
      case 'BettingUnlocked':
        return { id: r.readU64(), unlockedAt: r.readI64() }
      case 'DeadlineExtended':
        return { id: r.readU64(), newDeadline: r.readI64() }
      case 'PredictionRefunded':
        return { id: r.readU64() }
      case 'WinnerDeclared':
        return {
          predictionId: r.readU64(),
          winningSide: r.readU8(),
          winningPool: r.readU64(),
          losingPool: r.readU64(),
        }
      case 'ProfileMinted':
        return { wallet: r.readPubkey(), name: r.readString(), mintedAt: r.readI64() }
      case 'ProfileUpdated':
        return { wallet: r.readPubkey(), name: r.readString() }
      case 'BadgeMinted':
        return {
          wallet: r.readPubkey(),
          badgeId: r.readU8(),
          betCount: r.readU64(),
          mintedAt: r.readI64(),
        }
    }
  }
  return null
}

// ─── Ed25519 Signature Verification (WebCrypto) ───────────────────────────────
async function verifyEd25519(walletAddr: string, message: string, signatureBase58: string): Promise<boolean> {
  if (!isValidSolanaAddress(walletAddr)) return false
  try {
    const pubBytes = base58Decode(walletAddr)
    const sigBytes = base58Decode(signatureBase58.trim())
    if (pubBytes.length !== 32 || sigBytes.length !== 64) return false
    const key = await crypto.subtle.importKey('raw', pubBytes, { name: 'Ed25519' }, false, ['verify'])
    return await crypto.subtle.verify('Ed25519', key, sigBytes, textEncoder.encode(message))
  } catch {
    return false
  }
}

interface AdminAuth {
  address: string
  expiresAt: string
  signature: string
}

async function verifyAdminSession(auth: AdminAuth | undefined): Promise<string> {
  if (!auth?.address || !auth?.expiresAt || !auth?.signature) {
    throw new Error('Missing admin session signature')
  }
  if (!isValidSolanaAddress(auth.address) || !ADMIN_WALLETS.has(auth.address)) {
    throw new Error('Address is not an authorized admin')
  }
  const expMs = new Date(auth.expiresAt).getTime()
  if (Number.isNaN(expMs) || Date.now() > expMs) {
    throw new Error('Admin session expired — please sign again')
  }
  if (expMs - Date.now() > 60 * 60 * 1000) {
    throw new Error('Invalid admin session expiry window')
  }
  const message = `Sol Calls Admin Session\nAddress: ${auth.address}\nExpires: ${auth.expiresAt}`
  const ok = await verifyEd25519(auth.address, message, auth.signature)
  if (!ok) throw new Error('Invalid admin signature')
  return auth.address
}

async function verifySessionWalletAuth(
  walletAddress: string,
  action: string,
  txSig: string,
  signature: string | undefined,
) {
  if (!signature) throw new Error('Missing wallet signature')
  const message = `Sol Calls Sync\nAction: ${action}\nWallet: ${walletAddress}\nTx: ${txSig}`
  const ok = await verifyEd25519(walletAddress, message, signature)
  if (!ok) throw new Error('Invalid session wallet signature')
}

// ─── Supabase Helpers ─────────────────────────────────────────────────────────
async function runInChunks<T>(items: readonly T[], size: number, fn: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += size) {
    await Promise.all(items.slice(i, i + size).map(fn))
  }
}

async function recomputeLeaderboardForWallet(walletAddr: string) {
  const [{ data: betRows, error: betsErr }, { data: profileRow }, { data: existingLb }] = await Promise.all([
    supabase
      .from('bets')
      .select('amount, result, payout')
      .eq('wallet_address', walletAddr),
    supabase
      .from('profiles')
      .select('name, pfp_url')
      .eq('wallet_address', walletAddr)
      .maybeSingle(),
    supabase
      .from('leaderboard')
      .select('name, pfp_url, is_agent')
      .eq('wallet_address', walletAddr)
      .maybeSingle(),
  ])

  if (betsErr) throw new Error(`Failed to recompute leaderboard: ${betsErr.message}`)

  let totalCalls = 0
  let wins = 0
  let losses = 0
  let totalVolume = 0
  let totalPnl = 0

  for (const b of betRows ?? []) {
    const amt = Number(b.amount ?? 0)
    const pay = Number(b.payout ?? 0)
    totalCalls += 1
    totalVolume += amt
    if (b.result === 'won') {
      wins += 1
      totalPnl += Math.max(0, pay) - amt
    } else if (b.result === 'lost') {
      losses += 1
      totalPnl -= amt
    }
  }

  const settledCount = wins + losses
  const winRate = settledCount > 0 ? Number(((wins / settledCount) * 100).toFixed(2)) : 0

  const { error: upsertErr } = await supabase.from('leaderboard').upsert(
    {
      wallet_address: walletAddr,
      name: profileRow?.name ?? existingLb?.name ?? '',
      pfp_url: profileRow?.pfp_url ?? existingLb?.pfp_url ?? '',
      total_calls: totalCalls,
      wins,
      losses,
      win_rate: winRate,
      total_volume: Number(totalVolume.toFixed(6)),
      total_pnl: Number(totalPnl.toFixed(6)),
      is_agent: existingLb?.is_agent ?? false,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'wallet_address' },
  )
  if (upsertErr) throw new Error(`Leaderboard upsert failed: ${upsertErr.message}`)
}

async function insertWalletTxOnce(row: {
  wallet_address: string
  type: string
  label: string
  amount: number | null
  tx_hash: string
}) {
  const { error } = await supabase.from('wallet_transactions').insert({
    wallet_address: row.wallet_address,
    type: row.type,
    label: row.label,
    amount: row.amount,
    tx_hash: row.tx_hash,
    created_at: new Date().toISOString(),
  })
  // Ignore unique violation on duplicate replay
  if (error && error.code !== '23505') {
    throw new Error(`wallet_transactions insert failed: ${error.message}`)
  }
}

function computeBetSettlement(
  statusNum: number,
  sideNum: number,
  amtRaw: bigint,
  yesPoolRaw: bigint,
  noPoolRaw: bigint,
): { result: 'pending' | 'won' | 'lost' | 'refunded'; payout: number } {
  const amtNum = rawUsdcToNumber(amtRaw)
  if (statusNum === 4) {
    return { result: 'refunded', payout: amtNum }
  }
  if (statusNum === 2 || statusNum === 3) {
    const winningSideNum = statusNum === 2 ? 1 : 2
    const winningPoolRaw = statusNum === 2 ? yesPoolRaw : noPoolRaw
    if (sideNum === winningSideNum && winningPoolRaw > 0n) {
      const totalPoolRaw = yesPoolRaw + noPoolRaw
      const gross = (amtRaw * totalPoolRaw) / winningPoolRaw
      const profit = gross > amtRaw ? gross - amtRaw : 0n
      const fee = (profit * 300n) / 10_000n
      return { result: 'won', payout: rawUsdcToNumber(gross - fee) }
    }
    return { result: 'lost', payout: 0 }
  }
  return { result: 'pending', payout: 0 }
}

async function settleMarketFromChain(predictionId: number) {
  const [predRes, { data: existingPred }, { data: existingBetRows }] = await Promise.all([
    fetchPredictionFromChain(predictionId),
    supabase
      .from('predictions_display')
      .select('id, banner_url, no_deadline, category, x_monitor, eco_monitor, settled_at, created_at')
      .eq('id', predictionId)
      .maybeSingle(),
    supabase
      .from('bets')
      .select('wallet_address, tx_hash, created_at')
      .eq('prediction_id', predictionId),
  ])

  if (!predRes) throw new Error(`Prediction #${predictionId} not found on Solana`)
  const { pda: predPda, data: onChain } = predRes

  const statusNum = onChain.status
  const dbStatus = statusEnumToDb(statusNum)
  const yesPool = rawUsdcToNumber(onChain.yesPool)
  const noPool = rawUsdcToNumber(onChain.noPool)
  const isFinished = statusNum === 2 || statusNum === 3 || statusNum === 4

  const upsertPayload = {
    id: predictionId,
    title: onChain.title,
    description: onChain.description,
    banner_url: existingPred?.banner_url ?? onChain.bannerUrl ?? '',
    deadline: new Date(Number(onChain.deadline) * 1000).toISOString(),
    no_deadline: existingPred?.no_deadline ?? false,
    status: dbStatus,
    yes_pool: yesPool,
    no_pool: noPool,
    category: existingPred?.category ?? 'community_calls',
    winner: statusNum === 2 ? 'YES' : statusNum === 3 ? 'NO' : null,
    settled_at: isFinished ? (existingPred?.settled_at ?? new Date().toISOString()) : null,
    x_monitor: existingPred?.x_monitor ?? null,
    eco_monitor: existingPred?.eco_monitor ?? null,
    created_at: existingPred?.created_at ??
      (Number(onChain.createdAt) > 0
        ? new Date(Number(onChain.createdAt) * 1000).toISOString()
        : new Date().toISOString()),
  }

  const { error: predErr } = await supabase
    .from('predictions_display')
    .upsert(upsertPayload, { onConflict: 'id' })
  if (predErr) throw new Error(`predictions_display upsert failed: ${predErr.message}`)

  const existingBetMap = new Map<string, { txHash: string; createdAt: string | null }>()
  for (const row of existingBetRows ?? []) {
    existingBetMap.set(String(row.wallet_address), {
      txHash: String(row.tx_hash || ''),
      createdAt: row.created_at ? String(row.created_at) : null,
    })
  }

  const chainBets = await fetchAllMarketBetsFromChain(predPda)
  const touchedWallets = new Set<string>(existingBetMap.keys())

  await runInChunks(chainBets, 12, async (bet) => {
    if (bet.side === 0 || bet.amount === 0n) return
    const walletAddr = bet.bettor
    touchedWallets.add(walletAddr)

    const sideStr = bet.side === 1 ? 'YES' : 'NO'
    const amtNum = rawUsdcToNumber(bet.amount)
    const { result, payout: payoutNum } = computeBetSettlement(
      statusNum,
      bet.side,
      bet.amount,
      onChain.yesPool,
      onChain.noPool,
    )
    const prevBet = existingBetMap.get(walletAddr)

    const { error: upsertBetErr } = await supabase.from('bets').upsert(
      {
        prediction_id: predictionId,
        wallet_address: walletAddr,
        side: sideStr,
        amount: amtNum,
        result,
        payout: payoutNum,
        tx_hash: prevBet?.txHash || `chain-sync-${predictionId}-${walletAddr}`,
        created_at: prevBet?.createdAt || new Date().toISOString(),
      },
      { onConflict: 'prediction_id,wallet_address' },
    )
    if (upsertBetErr) throw new Error(`bets upsert failed for ${walletAddr}: ${upsertBetErr.message}`)
  })

  await runInChunks([...touchedWallets], 10, recomputeLeaderboardForWallet)

  return { dbStatus, yesPool, noPool, bettorCount: chainBets.length }
}

function getUsdcOwnerDeltas(tx: RpcTransactionResult): Map<string, bigint> {
  const preByAcct = new Map<number, { owner: string; amount: bigint }>()
  for (const row of tx.meta?.preTokenBalances ?? []) {
    if (row.mint !== USDC_MINT || !row.owner) continue
    preByAcct.set(row.accountIndex, {
      owner: row.owner,
      amount: BigInt(row.uiTokenAmount?.amount || '0'),
    })
  }

  const postByAcct = new Map<number, { owner: string; amount: bigint }>()
  for (const row of tx.meta?.postTokenBalances ?? []) {
    if (row.mint !== USDC_MINT || !row.owner) continue
    postByAcct.set(row.accountIndex, {
      owner: row.owner,
      amount: BigInt(row.uiTokenAmount?.amount || '0'),
    })
  }

  const allIndexes = new Set<number>([...preByAcct.keys(), ...postByAcct.keys()])
  const ownerDelta = new Map<string, bigint>()
  for (const idx of allIndexes) {
    const pre = preByAcct.get(idx)
    const post = postByAcct.get(idx)
    const owner = post?.owner ?? pre?.owner
    if (!owner) continue
    const delta = (post?.amount ?? 0n) - (pre?.amount ?? 0n)
    ownerDelta.set(owner, (ownerDelta.get(owner) ?? 0n) + delta)
  }
  return ownerDelta
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS })
  }
  if (req.method !== 'POST') {
    return json(405, { error: 'Method not allowed' })
  }

  // Global per-IP rate limit: 15 requests per 60 seconds
  const rightMostForwarded = req.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim()
  const clientIp =
    req.headers.get('cf-connecting-ip') ||
    req.headers.get('x-real-ip') ||
    rightMostForwarded ||
    'unknown'
  const { data: allowed, error: rlErr } = await supabase.rpc('check_rate_limit', {
    p_key: `ip:${clientIp}`,
    p_limit: 15,
    p_window_seconds: 60,
  })
  if (rlErr) {
    console.warn('[sol-sync] rate limit RPC unavailable:', rlErr.message)
  } else if (allowed === false) {
    return new Response(
      JSON.stringify({ error: 'Too many requests — please wait a moment and try again.' }),
      {
        status: 429,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json', 'Retry-After': '60' },
      },
    )
  }

  try {
    const body = await req.json()
    const action = String(body?.action || '')

    // ── 1. USER BET ───────────────────────────────────────────────────────────
    if (action === 'bet') {
      const txSig = String(body.txHash || '').trim()
      if (!isValidTxSignature(txSig)) return json(400, { error: 'Invalid txHash signature' })

      const tx = await waitForConfirmedTx(txSig)
      const args = decodeEvent(tx, 'BetPlaced')
      if (!args) return json(400, { error: 'BetPlaced event not found in transaction' })

      const predictionId = Number(args.predictionId)
      const bettor = String(args.bettor)
      const side = Number(args.side) === 1 ? 'YES' : 'NO'
      const amountNum = rawUsdcToNumber(args.amount as bigint)

      const predRes = await fetchPredictionFromChain(predictionId)
      if (!predRes) return json(404, { error: `Prediction #${predictionId} not found on-chain` })

      const userBet = await fetchBetFromChain(predRes.pda, bettor)
      const yesPool = rawUsdcToNumber(predRes.data.yesPool)
      const noPool = rawUsdcToNumber(predRes.data.noPool)
      const effectiveSideNum = userBet && userBet.side > 0 ? userBet.side : Number(args.side)
      const effectiveAmtRaw = userBet && userBet.amount > 0n ? userBet.amount : (args.amount as bigint)

      const { result: betResult, payout: betPayout } = computeBetSettlement(
        predRes.data.status,
        effectiveSideNum,
        effectiveAmtRaw,
        predRes.data.yesPool,
        predRes.data.noPool,
      )

      const { error: betErr } = await supabase.from('bets').upsert(
        {
          prediction_id: predictionId,
          wallet_address: bettor,
          side,
          amount: amountNum,
          result: betResult,
          payout: betPayout,
          tx_hash: txSig,
          created_at: new Date().toISOString(),
        },
        { onConflict: 'prediction_id,wallet_address' },
      )
      if (betErr) throw new Error(`bets upsert failed: ${betErr.message}`)

      const { error: poolErr } = await supabase
        .from('predictions_display')
        .update({ yes_pool: yesPool, no_pool: noPool })
        .eq('id', predictionId)
      if (poolErr) throw new Error(`pool update failed: ${poolErr.message}`)

      await insertWalletTxOnce({
        wallet_address: bettor,
        type: 'bet',
        label: `Called ${amountNum} USDC ${side} – ${predRes.data.title.slice(0, 40)}`,
        amount: amountNum,
        tx_hash: txSig,
      })

      await recomputeLeaderboardForWallet(bettor)
      return json(200, { ok: true, predictionId, yesPool, noPool, side, amount: amountNum })
    }

    // ── 2. USER CLAIM / REFUND ────────────────────────────────────────────────
    if (action === 'claim') {
      const txSig = String(body.txHash || '').trim()
      if (!isValidTxSignature(txSig)) return json(400, { error: 'Invalid txHash signature' })

      const tx = await waitForConfirmedTx(txSig)
      const winArgs = decodeEvent(tx, 'WinningsClaimed')
      const refArgs = winArgs ? null : decodeEvent(tx, 'RefundClaimed')
      if (!winArgs && !refArgs) {
        return json(400, { error: 'WinningsClaimed or RefundClaimed event not found in transaction' })
      }

      const isRefund = Boolean(refArgs)
      const args = (refArgs ?? winArgs)!
      const predictionId = Number(args.predictionId)
      const bettor = String(args.bettor)
      const payoutRaw = (isRefund ? args.amount : args.payout) as bigint
      const payoutNum = rawUsdcToNumber(payoutRaw)

      const predRes = await fetchPredictionFromChain(predictionId)
      if (!predRes) return json(404, { error: `Prediction #${predictionId} not found on-chain` })

      const [userBet, { data: existingBet }] = await Promise.all([
        fetchBetFromChain(predRes.pda, bettor),
        supabase
          .from('bets')
          .select('id')
          .eq('prediction_id', predictionId)
          .eq('wallet_address', bettor)
          .maybeSingle(),
      ])

      const resultVal = isRefund ? 'refunded' : 'won'
      if (existingBet) {
        const { error: updErr } = await supabase
          .from('bets')
          .update({ result: resultVal, payout: payoutNum })
          .eq('prediction_id', predictionId)
          .eq('wallet_address', bettor)
        if (updErr) throw new Error(`bets claim update failed: ${updErr.message}`)
      } else {
        const sideStr = userBet?.side === 1 ? 'YES' : 'NO'
        const amtNum = userBet && userBet.amount > 0n ? rawUsdcToNumber(userBet.amount) : payoutNum
        const { error: insErr } = await supabase.from('bets').upsert(
          {
            prediction_id: predictionId,
            wallet_address: bettor,
            side: sideStr,
            amount: amtNum,
            result: resultVal,
            payout: payoutNum,
            tx_hash: txSig,
            created_at: new Date().toISOString(),
          },
          { onConflict: 'prediction_id,wallet_address' },
        )
        if (insErr) throw new Error(`bets claim heal upsert failed: ${insErr.message}`)
      }

      await insertWalletTxOnce({
        wallet_address: bettor,
        type: isRefund ? 'refund' : 'claim',
        label: isRefund
          ? `Claimed refund – ${predRes.data.title.slice(0, 40)}`
          : `Claimed ${payoutNum.toFixed(2)} USDC winnings – ${predRes.data.title.slice(0, 40)}`,
        amount: payoutNum,
        tx_hash: txSig,
      })

      await recomputeLeaderboardForWallet(bettor)
      return json(200, { ok: true, predictionId, isRefund, payout: payoutNum })
    }

    // ── 3. HEAL STALE OR MISSING BET FROM CHAIN ───────────────────────────────
    if (action === 'heal_bet') {
      const predictionId = parsePositiveId(body.predictionId)
      const walletAddr = String(body.walletAddress || '')
      if (!isValidSolanaAddress(walletAddr)) {
        return json(400, { error: 'Invalid walletAddress' })
      }

      const predRes = await fetchPredictionFromChain(predictionId)
      if (!predRes) return json(200, { ok: true, skipped: true })

      const [userBet, { data: existingBet }] = await Promise.all([
        fetchBetFromChain(predRes.pda, walletAddr),
        supabase
          .from('bets')
          .select('id, result')
          .eq('prediction_id', predictionId)
          .eq('wallet_address', walletAddr)
          .maybeSingle(),
      ])

      if (!userBet || userBet.side === 0 || userBet.amount === 0n) {
        return json(200, { ok: true, skipped: true })
      }

      const statusNum = predRes.data.status
      const sideStr = userBet.side === 1 ? 'YES' : 'NO'
      const amtNum = rawUsdcToNumber(userBet.amount)
      const { result, payout: payoutNum } = computeBetSettlement(
        statusNum,
        userBet.side,
        userBet.amount,
        predRes.data.yesPool,
        predRes.data.noPool,
      )

      if (!existingBet) {
        const { error: insErr } = await supabase.from('bets').upsert(
          {
            prediction_id: predictionId,
            wallet_address: walletAddr,
            side: sideStr,
            amount: amtNum,
            result,
            payout: payoutNum,
            tx_hash: `chain-sync-${predictionId}-${walletAddr}`,
            created_at: new Date().toISOString(),
          },
          { onConflict: 'prediction_id,wallet_address', ignoreDuplicates: true },
        )
        if (insErr) throw new Error(`heal_bet upsert failed: ${insErr.message}`)
        await supabase
          .from('predictions_display')
          .update({
            yes_pool: rawUsdcToNumber(predRes.data.yesPool),
            no_pool: rawUsdcToNumber(predRes.data.noPool),
          })
          .eq('id', predictionId)
        await recomputeLeaderboardForWallet(walletAddr)
      } else if (userBet.claimed || statusNum >= 2) {
        await supabase
          .from('bets')
          .update({ result, payout: payoutNum })
          .eq('prediction_id', predictionId)
          .eq('wallet_address', walletAddr)
        await recomputeLeaderboardForWallet(walletAddr)
      }
      return json(200, { ok: true, result, payout: payoutNum })
    }

    // ── 4. MINT / UPDATE PROFILE / CHAIN RECOVERY ─────────────────────────────
    if (action === 'sync_profile_from_chain') {
      const walletAddr = String(body.walletAddress || '')
      if (!isValidSolanaAddress(walletAddr)) {
        return json(400, { error: 'Invalid walletAddress' })
      }

      const [{ data: existingProf }, onChainProf] = await Promise.all([
        supabase
          .from('profiles')
          .select('*')
          .eq('wallet_address', walletAddr)
          .maybeSingle(),
        fetchProfileFromChain(walletAddr),
      ])

      if (existingProf) {
        let syncedProfile = existingProf
        if (
          onChainProf?.name &&
          (existingProf.name !== onChainProf.name ||
            (existingProf.bio ?? '') !== onChainProf.bio ||
            (existingProf.x_username ?? '') !== onChainProf.xUsername)
        ) {
          const updatedRow = {
            ...existingProf,
            name: onChainProf.name,
            bio: onChainProf.bio,
            x_username: onChainProf.xUsername,
          }
          await supabase
            .from('profiles')
            .update({ name: onChainProf.name, bio: onChainProf.bio, x_username: onChainProf.xUsername })
            .eq('wallet_address', walletAddr)
          await supabase
            .from('leaderboard')
            .update({ name: onChainProf.name, updated_at: new Date().toISOString() })
            .eq('wallet_address', walletAddr)
          syncedProfile = updatedRow
        }
        await supabase.from('leaderboard').upsert(
          {
            wallet_address: walletAddr,
            name: syncedProfile.name ?? '',
            pfp_url: syncedProfile.pfp_url ?? '',
            total_calls: 0,
            wins: 0,
            losses: 0,
            win_rate: 0,
            total_pnl: 0,
            total_volume: 0,
            is_agent: false,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'wallet_address', ignoreDuplicates: true },
        )
        return json(200, { ok: true, profile: syncedProfile })
      }

      if (!onChainProf?.name) return json(404, { error: 'Profile not found on-chain' })

      const row = {
        wallet_address: walletAddr,
        name: onChainProf.name,
        bio: onChainProf.bio,
        pfp_url: '',
        x_username: onChainProf.xUsername,
        minted_at: Number(onChainProf.mintedAt) > 0
          ? new Date(Number(onChainProf.mintedAt) * 1000).toISOString()
          : new Date().toISOString(),
      }
      await supabase.from('profiles').upsert(row, { onConflict: 'wallet_address' })
      await supabase.from('leaderboard').upsert(
        {
          wallet_address: walletAddr,
          name: onChainProf.name,
          pfp_url: '',
          total_calls: 0,
          wins: 0,
          losses: 0,
          win_rate: 0,
          total_pnl: 0,
          total_volume: 0,
          is_agent: false,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'wallet_address', ignoreDuplicates: true },
      )
      return json(200, { ok: true, profile: row })
    }

    if (action === 'mint_profile' || action === 'update_profile') {
      const txSig = String(body.txHash || '').trim()
      const walletAddr = String(body.walletAddress || '')
      const pfpUrl = typeof body.pfpUrl === 'string' ? body.pfpUrl : ''
      const signature = typeof body.signature === 'string' ? body.signature : undefined

      if (!isValidTxSignature(txSig) || !isValidSolanaAddress(walletAddr)) {
        return json(400, { error: 'Invalid txHash or walletAddress' })
      }
      if (!isSafePfpUrl(pfpUrl)) {
        return json(400, { error: 'Invalid pfpUrl format (only HTTPS or JPEG/PNG/WebP/GIF allowed)' })
      }
      if (pfpUrl.length > 500_000) {
        return json(400, { error: 'Profile image too large' })
      }

      await verifySessionWalletAuth(walletAddr, action, txSig, signature)

      const tx = await waitForConfirmedTx(txSig)
      const eventName: EventName = action === 'mint_profile' ? 'ProfileMinted' : 'ProfileUpdated'
      const args = decodeEvent(tx, eventName)
      if (!args || String(args.wallet) !== walletAddr) {
        return json(400, { error: `${eventName} event for wallet not found in transaction` })
      }

      const onChainProf = await fetchProfileFromChain(walletAddr)
      if (!onChainProf) return json(404, { error: 'Profile account not found on-chain' })

      const mintedIso = Number(onChainProf.mintedAt) > 0
        ? new Date(Number(onChainProf.mintedAt) * 1000).toISOString()
        : new Date().toISOString()

      const { error: profErr } = await supabase.from('profiles').upsert(
        {
          wallet_address: walletAddr,
          name: onChainProf.name,
          bio: onChainProf.bio,
          pfp_url: pfpUrl,
          x_username: onChainProf.xUsername,
          minted_at: mintedIso,
        },
        { onConflict: 'wallet_address' },
      )
      if (profErr) throw new Error(`profiles upsert failed: ${profErr.message}`)

      const { data: existingLb } = await supabase
        .from('leaderboard')
        .select('wallet_address')
        .eq('wallet_address', walletAddr)
        .maybeSingle()

      if (existingLb) {
        await supabase
          .from('leaderboard')
          .update({ name: onChainProf.name, pfp_url: pfpUrl, updated_at: new Date().toISOString() })
          .eq('wallet_address', walletAddr)
      } else {
        await supabase.from('leaderboard').insert({
          wallet_address: walletAddr,
          name: onChainProf.name,
          pfp_url: pfpUrl,
          total_calls: 0,
          wins: 0,
          losses: 0,
          win_rate: 0,
          total_pnl: 0,
          total_volume: 0,
          is_agent: false,
          updated_at: new Date().toISOString(),
        })
      }

      if (action === 'mint_profile') {
        await insertWalletTxOnce({
          wallet_address: walletAddr,
          type: 'profile_creation',
          label: `Minted Profile: ${onChainProf.name}`,
          amount: null,
          tx_hash: txSig,
        })
      }

      return json(200, { ok: true, name: onChainProf.name })
    }

    // ── 5. BADGE MINT LOG ─────────────────────────────────────────────────────
    if (action === 'badge') {
      const txSig = String(body.txHash || '').trim()
      if (!isValidTxSignature(txSig)) return json(400, { error: 'Invalid txHash signature' })

      const tx = await waitForConfirmedTx(txSig)
      const args = decodeEvent(tx, 'BadgeMinted')
      if (!args) return json(400, { error: 'BadgeMinted event not found in transaction' })

      const walletAddr = String(args.wallet)
      const badgeId = Number(args.badgeId)
      const badgeName = BADGE_NAMES[badgeId] ?? `Badge #${badgeId}`

      await insertWalletTxOnce({
        wallet_address: walletAddr,
        type: 'claim',
        label: `Minted ${badgeName} badge`,
        amount: null,
        tx_hash: txSig,
      })
      return json(200, { ok: true })
    }

    // ── 6. USDC DEPOSIT & WITHDRAWAL LOGS (verified SPL balance delta + sig) ──
    if (action === 'deposit') {
      const txSig = String(body.txHash || '').trim()
      const signature = typeof body.signature === 'string' ? body.signature : undefined
      if (!isValidTxSignature(txSig)) return json(400, { error: 'Invalid txHash signature' })

      const tx = await waitForConfirmedTx(txSig)
      const deltas = getUsdcOwnerDeltas(tx)
      const recipients = [...deltas.entries()].filter(([, d]) => d > 0n)
      if (recipients.length === 0) {
        return json(400, { error: 'No USDC deposit delta found in transaction' })
      }

      let matchedWallet: string | null = null
      let matchedDelta = 0n
      for (const [owner, delta] of recipients) {
        const msg = `Sol Calls Sync\nAction: deposit\nWallet: ${owner}\nTx: ${txSig}`
        if (signature && await verifyEd25519(owner, msg, signature)) {
          matchedWallet = owner
          matchedDelta = delta
          break
        }
      }
      if (!matchedWallet) return json(401, { error: 'Invalid session wallet signature for deposit' })

      const amtNum = rawUsdcToNumber(matchedDelta)
      const sender = [...deltas.entries()].find(([, d]) => d < 0n)?.[0]
      const shortFrom = sender ? `${sender.slice(0, 4)}...${sender.slice(-4)}` : ''

      await insertWalletTxOnce({
        wallet_address: matchedWallet,
        type: 'deposit',
        label: shortFrom ? `Deposited ${amtNum} USDC from ${shortFrom}` : `Deposited ${amtNum} USDC`,
        amount: amtNum,
        tx_hash: txSig,
      })
      return json(200, { ok: true })
    }

    if (action === 'withdraw') {
      const txSig = String(body.txHash || '').trim()
      const signature = typeof body.signature === 'string' ? body.signature : undefined
      if (!isValidTxSignature(txSig)) return json(400, { error: 'Invalid txHash signature' })

      const tx = await waitForConfirmedTx(txSig)
      const deltas = getUsdcOwnerDeltas(tx)
      const senders = [...deltas.entries()].filter(([, d]) => d < 0n)
      if (senders.length === 0) {
        return json(400, { error: 'No USDC withdrawal delta found in transaction' })
      }

      let matchedWallet: string | null = null
      let matchedAmtRaw = 0n
      for (const [owner, delta] of senders) {
        const msg = `Sol Calls Sync\nAction: withdraw\nWallet: ${owner}\nTx: ${txSig}`
        if (signature && await verifyEd25519(owner, msg, signature)) {
          matchedWallet = owner
          matchedAmtRaw = -delta
          break
        }
      }
      if (!matchedWallet) return json(401, { error: 'Invalid session wallet signature for withdraw' })

      const amtNum = rawUsdcToNumber(matchedAmtRaw)
      const recipient = [...deltas.entries()].find(([, d]) => d > 0n)?.[0]
      const shortTo = recipient ? `${recipient.slice(0, 4)}...${recipient.slice(-4)}` : 'external wallet'

      await insertWalletTxOnce({
        wallet_address: matchedWallet,
        type: 'withdrawal',
        label: `Withdrew ${amtNum} USDC to ${shortTo}`,
        amount: amtNum,
        tx_hash: txSig,
      })
      return json(200, { ok: true })
    }

    // ── 7. ADMIN ON-CHAIN ACTIONS ─────────────────────────────────────────────
    if (action === 'create_prediction') {
      const adminAddr = await verifyAdminSession(body.adminAuth)
      const txSig = String(body.txHash || '').trim()
      if (!isValidTxSignature(txSig)) return json(400, { error: 'Invalid txHash signature' })

      const tx = await waitForConfirmedTx(txSig)
      const signers = getTxSigners(tx)
      if (![...signers].some((s) => ADMIN_WALLETS.has(s))) {
        return json(403, { error: 'Transaction signer is not an admin wallet' })
      }
      const args = decodeEvent(tx, 'PredictionCreated')
      if (!args) return json(400, { error: 'PredictionCreated event not found in transaction' })

      const predId = Number(args.id)
      const predRes = await fetchPredictionFromChain(predId)
      if (!predRes) return json(404, { error: `Prediction #${predId} not found on-chain` })

      const category = body.category === 'official_calls' ? 'official_calls' : 'community_calls'
      const noDeadline = Boolean(body.noDeadline)
      const rawBanner = typeof body.bannerUrl === 'string' ? body.bannerUrl : predRes.data.bannerUrl
      if (!isSafeBannerUrl(rawBanner)) {
        return json(400, { error: 'Invalid bannerUrl (only HTTPS or local / paths allowed)' })
      }
      const xMonitor = body.xMonitor ?? null
      const ecoMonitor = body.ecoMonitor ?? null

      const { error: insErr } = await supabase.from('predictions_display').upsert(
        {
          id: predId,
          title: predRes.data.title,
          description: predRes.data.description,
          banner_url: rawBanner || '',
          deadline: new Date(Number(predRes.data.deadline) * 1000).toISOString(),
          no_deadline: noDeadline,
          status: statusEnumToDb(predRes.data.status),
          yes_pool: rawUsdcToNumber(predRes.data.yesPool),
          no_pool: rawUsdcToNumber(predRes.data.noPool),
          category,
          winner: null,
          settled_at: null,
          x_monitor: xMonitor,
          eco_monitor: ecoMonitor,
          created_at: new Date(Number(predRes.data.createdAt) * 1000).toISOString(),
        },
        { onConflict: 'id' },
      )
      if (insErr) throw new Error(`predictions_display upsert failed: ${insErr.message}`)

      await insertWalletTxOnce({
        wallet_address: adminAddr,
        type: 'admin_action',
        label: `Created prediction #${predId}: ${predRes.data.title.slice(0, 45)}`,
        amount: null,
        tx_hash: txSig,
      })

      return json(200, { ok: true, id: predId })
    }

    if (
      action === 'lock_prediction' ||
      action === 'unlock_prediction' ||
      action === 'extend_deadline' ||
      action === 'refund_prediction' ||
      action === 'declare_winner'
    ) {
      const txSig = String(body.txHash || '').trim()
      if (!isValidTxSignature(txSig)) return json(400, { error: 'Invalid txHash signature' })

      const tx = await waitForConfirmedTx(txSig)
      const signers = getTxSigners(tx)
      const authorizedAdmin = [...signers].find((s) => ADMIN_WALLETS.has(s))
      const isResolverLock = action === 'lock_prediction' && signers.has(RESOLVER_WALLET)
      if (!authorizedAdmin && !isResolverLock) {
        return json(403, { error: 'Transaction signer is not authorized for this action' })
      }

      let predId: number | null = null
      if (action === 'lock_prediction') {
        const a = decodeEvent(tx, 'BettingLocked')
        if (a) predId = Number(a.id)
      } else if (action === 'unlock_prediction') {
        const a = decodeEvent(tx, 'BettingUnlocked')
        if (a) predId = Number(a.id)
      } else if (action === 'extend_deadline') {
        const a = decodeEvent(tx, 'DeadlineExtended')
        if (a) predId = Number(a.id)
      } else if (action === 'refund_prediction') {
        const a = decodeEvent(tx, 'PredictionRefunded')
        if (a) predId = Number(a.id)
      } else if (action === 'declare_winner') {
        const win = decodeEvent(tx, 'WinnerDeclared')
        const ref = win ? null : decodeEvent(tx, 'PredictionRefunded')
        if (win) predId = Number(win.predictionId)
        else if (ref) predId = Number(ref.id)
      }

      if (!predId) return json(400, { error: 'Matching program event not found in transaction' })

      const synced = await settleMarketFromChain(predId)

      const { data: predRow } = await supabase
        .from('predictions_display')
        .select('title')
        .eq('id', predId)
        .maybeSingle()
      const titleSlice = (predRow?.title || `#${predId}`).slice(0, 40)
      const actorAddr = authorizedAdmin ?? RESOLVER_WALLET

      await insertWalletTxOnce({
        wallet_address: actorAddr,
        type: 'admin_action',
        label: `${action.replace('_', ' ')} #${predId}: ${titleSlice}`,
        amount: null,
        tx_hash: txSig,
      })

      return json(200, { ok: true, id: predId, ...synced })
    }

    // ── 8. ADMIN SIGNATURE-PROTECTED OFF-CHAIN / RECOVERY ACTIONS ─────────────
    await verifyAdminSession(body.adminAuth)

    if (action === 'sync_prediction') {
      const predId = parsePositiveId(body.predictionId)
      const synced = await settleMarketFromChain(predId)
      return json(200, { ok: true, id: predId, ...synced })
    }

    if (action === 'upload_banner') {
      const rawBase64 = String(body.base64 || '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '')
      const contentType = String(body.contentType || 'image/jpeg')
      const ext = BANNER_EXT_BY_MIME[contentType]
      if (!rawBase64 || rawBase64.length > 7_000_000) {
        return json(400, { error: 'Invalid or oversized banner payload (max 5MB)' })
      }
      if (!ext) {
        return json(400, { error: 'Unsupported image MIME type' })
      }
      const bytes = decodeBase64(rawBase64)
      if (bytes.length > 5 * 1024 * 1024) {
        return json(400, { error: 'Banner exceeds 5MB limit' })
      }

      const path = `banner_${Date.now()}_${crypto.randomUUID().slice(0, 6)}.${ext}`
      const { error: upErr } = await supabase.storage.from('banners').upload(path, bytes, {
        upsert: true,
        contentType,
      })
      if (upErr) throw new Error(`Banner upload failed: ${upErr.message}`)
      const { data: pub } = supabase.storage.from('banners').getPublicUrl(path)
      return json(200, { ok: true, publicUrl: pub.publicUrl })
    }

    if (action === 'update_banner') {
      const predId = parsePositiveId(body.predictionId)
      const bannerUrl = String(body.bannerUrl || '')
      if (!isSafeBannerUrl(bannerUrl)) {
        return json(400, { error: 'Invalid bannerUrl (only HTTPS or local / paths allowed)' })
      }
      const oldBannerUrl = String(body.oldBannerUrl || '')
      if (oldBannerUrl !== bannerUrl) {
        const oldPath = extractSafeBannerPath(oldBannerUrl)
        if (oldPath) await supabase.storage.from('banners').remove([oldPath])
      }
      const { error } = await supabase
        .from('predictions_display')
        .update({ banner_url: bannerUrl })
        .eq('id', predId)
      if (error) throw new Error(`Banner DB update failed: ${error.message}`)
      return json(200, { ok: true })
    }

    if (action === 'set_x_monitor') {
      const predId = parsePositiveId(body.predictionId)
      const updatePayload: Record<string, unknown> = { x_monitor: body.xMonitor ?? null }
      if (body.xMonitor != null) updatePayload.eco_monitor = null
      const { error } = await supabase
        .from('predictions_display')
        .update(updatePayload)
        .eq('id', predId)
      if (error) throw new Error(`x_monitor update failed: ${error.message}`)
      return json(200, { ok: true })
    }

    if (action === 'set_eco_monitor') {
      const predId = parsePositiveId(body.predictionId)
      const updatePayload: Record<string, unknown> = { eco_monitor: body.ecoMonitor ?? null }
      if (body.ecoMonitor != null) updatePayload.x_monitor = null
      const { error } = await supabase
        .from('predictions_display')
        .update(updatePayload)
        .eq('id', predId)
      if (error) throw new Error(`eco_monitor update failed: ${error.message}`)
      return json(200, { ok: true })
    }

    if (action === 'remove_from_history') {
      const predId = parsePositiveId(body.predictionId)
      const bannerUrl = String(body.bannerUrl || '')
      const { data: row } = await supabase
        .from('predictions_display')
        .select('status')
        .eq('id', predId)
        .maybeSingle()
      if (!row || !['yes_wins', 'no_wins', 'refunded'].includes(row.status)) {
        return json(400, { error: 'Only settled or refunded markets can be removed from history' })
      }
      const { data: affectedBets } = await supabase
        .from('bets')
        .select('wallet_address')
        .eq('prediction_id', predId)
      const affectedWallets = [...new Set((affectedBets ?? []).map((b) => String(b.wallet_address)))]

      const oldPath = extractSafeBannerPath(bannerUrl)
      if (oldPath) await supabase.storage.from('banners').remove([oldPath])
      const { error: delLogsErr } = await supabase.from('x_monitor_logs').delete().eq('prediction_id', predId)
      if (delLogsErr) throw new Error(`x_monitor_logs delete failed: ${delLogsErr.message}`)
      const { error: delBetsErr } = await supabase.from('bets').delete().eq('prediction_id', predId)
      if (delBetsErr) throw new Error(`bets delete failed: ${delBetsErr.message}`)
      const { error: delPredErr } = await supabase.from('predictions_display').delete().eq('id', predId)
      if (delPredErr) throw new Error(`predictions_display delete failed: ${delPredErr.message}`)

      await runInChunks(affectedWallets, 10, recomputeLeaderboardForWallet)
      return json(200, { ok: true })
    }

    if (action === 'save_template') {
      const title = String(body.title || '').trim()
      const description = String(body.description || '').trim()
      if (!title) return json(400, { error: 'Template title required' })
      const { error } = await supabase.from('templates').insert({ title, description })
      if (error) throw new Error(`Template save failed: ${error.message}`)
      return json(200, { ok: true })
    }

    if (action === 'delete_template') {
      const templateId = parsePositiveId(body.templateId)
      const { error } = await supabase.from('templates').delete().eq('id', templateId)
      if (error) throw new Error(`Template delete failed: ${error.message}`)
      return json(200, { ok: true })
    }

    return json(400, { error: `Unknown action: ${action}` })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[sol-sync] error:', message)
    return json(400, { error: message })
  }
})
