// Shared Solana Anchor program helpers for autonomous Sol Calls resolvers.
// Never logs private keys or secret material.

import {
  AccountRole,
  address,
  appendTransactionMessageInstruction,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  getAddressEncoder,
  getBase58Encoder,
  getBase64EncodedWireTransaction,
  getProgramDerivedAddress,
  getSignatureFromTransaction,
  getU64Encoder,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from '@solana/kit'

export const SOL_CALLS_PROGRAM_ID = address(
  process.env.SOL_CALLS_PROGRAM_ID || 'o287gUCYmFxrRtaroEqoj2iEg9ZLJHKqfbtU6WSuRWS',
)

export const DEFAULT_SOLANA_RPC =
  process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com'

export const DEFAULT_SOLANA_EXPLORER_TX =
  process.env.SOLANA_EXPLORER_CLUSTER === 'mainnet-beta'
    ? 'https://explorer.solana.com/tx/'
    : 'https://explorer.solana.com/tx/'

export function explorerTxUrl(signature) {
  const cluster = (process.env.SOLANA_EXPLORER_CLUSTER || 'devnet').trim()
  const suffix = cluster === 'mainnet-beta' ? '' : `?cluster=${cluster}`
  return `https://explorer.solana.com/tx/${signature}${suffix}`
}

const SEED_CONFIG = new TextEncoder().encode('config')
const SEED_PREDICTION = new TextEncoder().encode('prediction')
const LOCK_BETTING_DISCRIMINATOR = new Uint8Array([9, 125, 7, 62, 99, 72, 131, 204])

const addressEncoder = getAddressEncoder()
const u64Encoder = getU64Encoder()
const base58Encoder = getBase58Encoder()

export const PREDICTION_STATUS = {
  0: 'open',
  1: 'locked',
  2: 'yes_wins',
  3: 'no_wins',
  4: 'refunded',
}

export function createRpcClient(rpcUrl = DEFAULT_SOLANA_RPC) {
  return createSolanaRpc(rpcUrl)
}

export function rawToUsdcNumber(raw) {
  return Number(raw) / 1_000_000
}

/**
 * Parse a 64-byte Solana secret key from:
 *   1. JSON array string "[12, 34, ...]" (solana-keygen format)
 *   2. Base58 64-byte private key string (Phantom/Solflare export)
 *   3. 128-char hex string
 */
export function parseKeypairBytes(rawInput) {
  const raw = (rawInput || '').trim().replace(/^['"]|['"]$/g, '')
  if (!raw) throw new Error('Private key string is empty.')

  if (raw.startsWith('[')) {
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr) || arr.length !== 64) {
      throw new Error(`Expected 64-byte JSON keypair array, got length ${arr?.length}`)
    }
    return new Uint8Array(arr)
  }

  if (/^(0x)?[0-9a-fA-F]{128}$/.test(raw)) {
    const hex = raw.startsWith('0x') ? raw.slice(2) : raw
    const bytes = new Uint8Array(64)
    for (let i = 0; i < 64; i++) {
      bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
    }
    return bytes
  }

  const decoded = base58Encoder.encode(raw)
  if (decoded.length !== 64) {
    throw new Error(`Decoded base58 key must be 64 bytes (got ${decoded.length}).`)
  }
  return new Uint8Array(decoded)
}

export async function createSignerFromSecret(rawSecret) {
  const bytes = parseKeypairBytes(rawSecret)
  return createKeyPairSignerFromBytes(bytes)
}

export async function findConfigPda(programAddress = SOL_CALLS_PROGRAM_ID) {
  return getProgramDerivedAddress({ programAddress, seeds: [SEED_CONFIG] })
}

export async function findPredictionPda(predictionId, programAddress = SOL_CALLS_PROGRAM_ID) {
  return getProgramDerivedAddress({
    programAddress,
    seeds: [SEED_PREDICTION, u64Encoder.encode(BigInt(predictionId))],
  })
}

/**
 * Fetch and decode on-chain Prediction PDA fixed-layout fields:
 * [0..8]   discriminator
 * [8..16]  id (u64 LE)
 * [16..24] deadline (i64 LE)
 * [24]     status (u8: 0=Open, 1=Locked, 2=YesWins, 3=NoWins, 4=Refunded)
 * [25..33] yesPool (u64 LE)
 * [33..41] noPool (u64 LE)
 * [41..49] totalBettors (u64 LE)
 * [49..57] createdAt (i64 LE)
 * [57]     bump (u8)
 */
export async function fetchPredictionOnChain(rpc, predictionId) {
  const [predictionPda] = await findPredictionPda(predictionId)
  const resp = await rpc.getAccountInfo(predictionPda, { encoding: 'base64' }).send()
  const info = resp?.value
  if (!info || !info.data?.[0]) return null

  const buf = Buffer.from(info.data[0], 'base64')
  if (buf.length < 58) return null

  const statusNum = buf.readUInt8(24)
  return {
    address: predictionPda,
    id: buf.readBigUInt64LE(8),
    deadline: Number(buf.readBigInt64LE(16)),
    statusNum,
    status: PREDICTION_STATUS[statusNum] ?? 'unknown',
    yesPoolRaw: buf.readBigUInt64LE(25),
    noPoolRaw: buf.readBigUInt64LE(33),
    totalBettors: Number(buf.readBigUInt64LE(41)),
    createdAt: Number(buf.readBigInt64LE(49)),
  }
}

export async function confirmSignaturePolling(rpc, signature, timeoutMs = 45_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const res = await rpc
      .getSignatureStatuses([signature], { searchTransactionHistory: true })
      .send()
    const st = res?.value?.[0]
    if (st) {
      if (st.err) {
        throw new Error(`Transaction ${signature} failed on-chain: ${JSON.stringify(st.err)}`)
      }
      if (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized') {
        return st
      }
    }
    await new Promise(r => setTimeout(r, 1500))
  }
  throw new Error(`Timed out confirming transaction ${signature} after ${timeoutMs}ms`)
}

export async function sendLockBettingTx(rpc, authoritySigner, predictionId) {
  const [[config], [prediction]] = await Promise.all([
    findConfigPda(),
    findPredictionPda(predictionId),
  ])

  const lockIx = {
    programAddress: SOL_CALLS_PROGRAM_ID,
    accounts: [
      { address: authoritySigner.address, role: AccountRole.READONLY_SIGNER, signer: authoritySigner },
      { address: config, role: AccountRole.READONLY },
      { address: prediction, role: AccountRole.WRITABLE },
    ],
    data: LOCK_BETTING_DISCRIMINATOR,
  }

  const { value: latestBlockhash } = await rpc
    .getLatestBlockhash({ commitment: 'confirmed' })
    .send()

  const txMessage = pipe(
    createTransactionMessage({ version: 0 }),
    tx => setTransactionMessageFeePayerSigner(authoritySigner, tx),
    tx => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
    tx => appendTransactionMessageInstruction(lockIx, tx),
  )

  const signedTx = await signTransactionMessageWithSigners(txMessage)
  const signature = getSignatureFromTransaction(signedTx)
  const wireTx = getBase64EncodedWireTransaction(signedTx)

  await rpc
    .sendTransaction(wireTx, { encoding: 'base64', preflightCommitment: 'confirmed' })
    .send()

  await confirmSignaturePolling(rpc, signature)
  return signature
}
