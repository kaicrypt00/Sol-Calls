// Shared Solana Anchor program helpers for Sol Agent.
// Handles PDAs, SPL USDC ATAs, account decoding, and instruction building/sending.
// Never logs private keys or secret material.

import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  getAddressDecoder,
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
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
} from '@solana-program/token'

export const SOL_CALLS_PROGRAM_ID = address(
  process.env.SOL_CALLS_PROGRAM_ID || 'o287gUCYmFxrRtaroEqoj2iEg9ZLJHKqfbtU6WSuRWS',
)

export const USDC_MINT_ADDRESS = address(
  process.env.USDC_MINT_ADDRESS || '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
)

export const TOKEN_PROGRAM_ADDR = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
export const SYSTEM_PROGRAM_ADDR = address('11111111111111111111111111111111')
export const DEFAULT_SOLANA_RPC =
  process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com'

export const PROTOCOL_FEE_BPS = 300n
export const USDC_DECIMALS = 6

export function explorerTxUrl(signature) {
  const cluster = (process.env.SOLANA_EXPLORER_CLUSTER || 'devnet').trim()
  const suffix = cluster === 'mainnet-beta' ? '' : `?cluster=${cluster}`
  return `https://explorer.solana.com/tx/${signature}${suffix}`
}

const SEED_CONFIG = new TextEncoder().encode('config')
const SEED_VAULT = new TextEncoder().encode('vault')
const SEED_PREDICTION = new TextEncoder().encode('prediction')
const SEED_BET = new TextEncoder().encode('bet')
const SEED_STATS = new TextEncoder().encode('stats')
const SEED_PROFILE = new TextEncoder().encode('profile')

// Exact Anchor discriminators from sol_calls IDL
const DISC_MINT_PROFILE = new Uint8Array([196, 209, 171, 134, 147, 51, 39, 81])
const DISC_PLACE_BET = new Uint8Array([222, 62, 67, 220, 63, 166, 126, 33])
const DISC_CLAIM_WINNINGS = new Uint8Array([161, 215, 24, 59, 14, 236, 242, 221])
const DISC_CLAIM_REFUND = new Uint8Array([15, 16, 30, 161, 255, 228, 97, 60])

const addressEncoder = getAddressEncoder()
const addressDecoder = getAddressDecoder()
const u64Encoder = getU64Encoder()
const base58Encoder = getBase58Encoder()
const utf8Encoder = new TextEncoder()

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
  return createKeyPairSignerFromBytes(parseKeypairBytes(rawSecret))
}

export function parseUsdcToRaw(amountStr) {
  const trimmed = String(amountStr).trim()
  if (!/^\d+(\.\d+)?$/.test(trimmed)) throw new Error(`Invalid USDC amount: ${amountStr}`)
  const [whole, frac = ''] = trimmed.split('.')
  if (frac.length > USDC_DECIMALS) throw new Error(`USDC max ${USDC_DECIMALS} decimals`)
  return BigInt(whole) * 1_000_000n + BigInt(frac.padEnd(USDC_DECIMALS, '0'))
}

export function rawToUsdcNumber(raw) {
  return Number(raw) / 1_000_000
}

// ─── PDA DERIVATION ───────────────────────────────────────────────────────────

export async function findConfigPda() {
  return getProgramDerivedAddress({ programAddress: SOL_CALLS_PROGRAM_ID, seeds: [SEED_CONFIG] })
}

export async function findVaultAuthorityPda() {
  return getProgramDerivedAddress({ programAddress: SOL_CALLS_PROGRAM_ID, seeds: [SEED_VAULT] })
}

export async function findPredictionPda(predictionId) {
  return getProgramDerivedAddress({
    programAddress: SOL_CALLS_PROGRAM_ID,
    seeds: [SEED_PREDICTION, u64Encoder.encode(BigInt(predictionId))],
  })
}

export async function findBetPda(predictionPda, bettorAddress) {
  return getProgramDerivedAddress({
    programAddress: SOL_CALLS_PROGRAM_ID,
    seeds: [SEED_BET, addressEncoder.encode(predictionPda), addressEncoder.encode(bettorAddress)],
  })
}

export async function findStatsPda(userAddress) {
  return getProgramDerivedAddress({
    programAddress: SOL_CALLS_PROGRAM_ID,
    seeds: [SEED_STATS, addressEncoder.encode(userAddress)],
  })
}

export async function findProfilePda(ownerAddress) {
  return getProgramDerivedAddress({
    programAddress: SOL_CALLS_PROGRAM_ID,
    seeds: [SEED_PROFILE, addressEncoder.encode(ownerAddress)],
  })
}

export async function findUsdcAta(ownerAddress) {
  return findAssociatedTokenPda({
    mint: USDC_MINT_ADDRESS,
    owner: ownerAddress,
    tokenProgram: TOKEN_PROGRAM_ADDR,
  })
}

// ─── ON-CHAIN READS ───────────────────────────────────────────────────────────

export async function fetchConfigOnChain(rpc) {
  const [configPda] = await findConfigPda()
  const resp = await rpc.getAccountInfo(configPda, { encoding: 'base64' }).send()
  const info = resp?.value
  if (!info || !info.data?.[0]) throw new Error(`Config PDA ${configPda} not initialized`)

  const buf = Buffer.from(info.data[0], 'base64')
  if (buf.length < 178) throw new Error(`Invalid Config account byte length ${buf.length}`)

  return {
    address: configPda,
    adminOne: addressDecoder.decode(buf.subarray(8, 40)),
    adminTwo: addressDecoder.decode(buf.subarray(40, 72)),
    treasury: addressDecoder.decode(buf.subarray(72, 104)),
    resolver: addressDecoder.decode(buf.subarray(104, 136)),
    usdcMint: addressDecoder.decode(buf.subarray(136, 168)),
    nextId: buf.readBigUInt64LE(168),
  }
}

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

export async function fetchBetOnChain(rpc, predictionId, bettorAddress) {
  const [predictionPda] = await findPredictionPda(predictionId)
  const [betPda] = await findBetPda(predictionPda, bettorAddress)
  const resp = await rpc.getAccountInfo(betPda, { encoding: 'base64' }).send()
  const info = resp?.value
  if (!info || !info.data?.[0]) return null

  const buf = Buffer.from(info.data[0], 'base64')
  if (buf.length < 83) return null

  return {
    address: betPda,
    prediction: addressDecoder.decode(buf.subarray(8, 40)),
    bettor: addressDecoder.decode(buf.subarray(40, 72)),
    side: buf.readUInt8(72),
    amountRaw: buf.readBigUInt64LE(73),
    claimed: buf.readUInt8(81) !== 0,
  }
}

export async function hasProfileOnChain(rpc, ownerAddress) {
  const [profilePda] = await findProfilePda(ownerAddress)
  const resp = await rpc.getAccountInfo(profilePda, { encoding: 'base64' }).send()
  return Boolean(resp?.value?.data?.[0])
}

export async function fetchUsdcBalanceRaw(rpc, ownerAddress) {
  const [ata] = await findUsdcAta(ownerAddress)
  const info = await rpc.getAccountInfo(ata, { encoding: 'base64' }).send()
  if (!info?.value) return { exists: false, ata, balanceRaw: 0n }
  const bal = await rpc.getTokenAccountBalance(ata).send()
  return { exists: true, ata, balanceRaw: BigInt(bal?.value?.amount || '0') }
}

// ─── TRANSACTION SENDING ──────────────────────────────────────────────────────

async function sendAndConfirmIxs(rpc, payerSigner, instructions) {
  const { value: latestBlockhash } = await rpc
    .getLatestBlockhash({ commitment: 'confirmed' })
    .send()

  const txMessage = pipe(
    createTransactionMessage({ version: 0 }),
    tx => setTransactionMessageFeePayerSigner(payerSigner, tx),
    tx => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
    tx => appendTransactionMessageInstructions(instructions, tx),
  )

  const signedTx = await signTransactionMessageWithSigners(txMessage)
  const signature = getSignatureFromTransaction(signedTx)
  const wireTx = getBase64EncodedWireTransaction(signedTx)

  await rpc
    .sendTransaction(wireTx, { encoding: 'base64', preflightCommitment: 'confirmed' })
    .send()

  const started = Date.now()
  while (Date.now() - started < 45_000) {
    const res = await rpc
      .getSignatureStatuses([signature], { searchTransactionHistory: true })
      .send()
    const st = res?.value?.[0]
    if (st) {
      if (st.err) throw new Error(`Transaction ${signature} failed on-chain: ${JSON.stringify(st.err)}`)
      if (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized') {
        return signature
      }
    }
    await new Promise(r => setTimeout(r, 1500))
  }
  throw new Error(`Timed out confirming ${signature}`)
}

function encodeBorshString(str) {
  const textBytes = utf8Encoder.encode(str)
  const out = Buffer.alloc(4 + textBytes.length)
  out.writeUInt32LE(textBytes.length, 0)
  Buffer.from(textBytes).copy(out, 4)
  return out
}

export async function sendMintProfileTx(rpc, authoritySigner, { name, bio, pfpHash = '', xUsername }) {
  const [profilePda] = await findProfilePda(authoritySigner.address)
  const data = Buffer.concat([
    Buffer.from(DISC_MINT_PROFILE),
    encodeBorshString(name),
    encodeBorshString(bio),
    encodeBorshString(pfpHash),
    encodeBorshString(xUsername),
  ])

  const ix = {
    programAddress: SOL_CALLS_PROGRAM_ID,
    accounts: [
      { address: authoritySigner.address, role: AccountRole.WRITABLE_SIGNER, signer: authoritySigner },
      { address: profilePda, role: AccountRole.WRITABLE },
      { address: SYSTEM_PROGRAM_ADDR, role: AccountRole.READONLY },
    ],
    data: new Uint8Array(data),
  }

  return sendAndConfirmIxs(rpc, authoritySigner, [ix])
}

export async function sendEnsureUsdcAtaTx(rpc, ownerSigner) {
  const [ata] = await findUsdcAta(ownerSigner.address)
  const ix = getCreateAssociatedTokenIdempotentInstruction({
    payer: ownerSigner,
    ata,
    owner: ownerSigner.address,
    mint: USDC_MINT_ADDRESS,
    tokenProgram: TOKEN_PROGRAM_ADDR,
  })
  return sendAndConfirmIxs(rpc, ownerSigner, [ix])
}

export async function sendPlaceBetTx(rpc, bettorSigner, { predictionId, side, amountRaw, includeCreateAta = false }) {
  const [
    [config],
    [prediction],
    [vaultAuthority],
    [bettorUsdc],
    [stats],
  ] = await Promise.all([
    findConfigPda(),
    findPredictionPda(predictionId),
    findVaultAuthorityPda(),
    findUsdcAta(bettorSigner.address),
    findStatsPda(bettorSigner.address),
  ])
  const [[bet], [vaultUsdc]] = await Promise.all([
    findBetPda(prediction, bettorSigner.address),
    findUsdcAta(vaultAuthority),
  ])

  const data = Buffer.alloc(8 + 1 + 8)
  Buffer.from(DISC_PLACE_BET).copy(data, 0)
  data.writeUInt8(side, 8)
  data.writeBigUInt64LE(BigInt(amountRaw), 9)

  const ixs = []
  if (includeCreateAta) {
    ixs.push(
      getCreateAssociatedTokenIdempotentInstruction({
        payer: bettorSigner,
        ata: bettorUsdc,
        owner: bettorSigner.address,
        mint: USDC_MINT_ADDRESS,
        tokenProgram: TOKEN_PROGRAM_ADDR,
      }),
    )
  }

  ixs.push({
    programAddress: SOL_CALLS_PROGRAM_ID,
    accounts: [
      { address: bettorSigner.address, role: AccountRole.WRITABLE_SIGNER, signer: bettorSigner },
      { address: config, role: AccountRole.READONLY },
      { address: prediction, role: AccountRole.WRITABLE },
      { address: bet, role: AccountRole.WRITABLE },
      { address: stats, role: AccountRole.WRITABLE },
      { address: USDC_MINT_ADDRESS, role: AccountRole.READONLY },
      { address: bettorUsdc, role: AccountRole.WRITABLE },
      { address: vaultAuthority, role: AccountRole.READONLY },
      { address: vaultUsdc, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ADDR, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ADDR, role: AccountRole.READONLY },
    ],
    data: new Uint8Array(data),
  })

  return sendAndConfirmIxs(rpc, bettorSigner, ixs)
}

export async function sendClaimWinningsTx(rpc, bettorSigner, { predictionId, treasuryAddress, includeCreateAta = false }) {
  const [
    [config],
    [prediction],
    [vaultAuthority],
    [bettorUsdc],
    [treasuryUsdc],
  ] = await Promise.all([
    findConfigPda(),
    findPredictionPda(predictionId),
    findVaultAuthorityPda(),
    findUsdcAta(bettorSigner.address),
    findUsdcAta(treasuryAddress),
  ])
  const [[bet], [vaultUsdc]] = await Promise.all([
    findBetPda(prediction, bettorSigner.address),
    findUsdcAta(vaultAuthority),
  ])

  const ixs = []
  if (includeCreateAta) {
    ixs.push(
      getCreateAssociatedTokenIdempotentInstruction({
        payer: bettorSigner,
        ata: bettorUsdc,
        owner: bettorSigner.address,
        mint: USDC_MINT_ADDRESS,
        tokenProgram: TOKEN_PROGRAM_ADDR,
      }),
    )
  }

  ixs.push({
    programAddress: SOL_CALLS_PROGRAM_ID,
    accounts: [
      { address: bettorSigner.address, role: AccountRole.READONLY_SIGNER, signer: bettorSigner },
      { address: config, role: AccountRole.READONLY },
      { address: prediction, role: AccountRole.READONLY },
      { address: bet, role: AccountRole.WRITABLE },
      { address: USDC_MINT_ADDRESS, role: AccountRole.READONLY },
      { address: bettorUsdc, role: AccountRole.WRITABLE },
      { address: treasuryAddress, role: AccountRole.READONLY },
      { address: treasuryUsdc, role: AccountRole.WRITABLE },
      { address: vaultAuthority, role: AccountRole.READONLY },
      { address: vaultUsdc, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ADDR, role: AccountRole.READONLY },
    ],
    data: DISC_CLAIM_WINNINGS,
  })

  return sendAndConfirmIxs(rpc, bettorSigner, ixs)
}

export async function sendClaimRefundTx(rpc, bettorSigner, { predictionId, includeCreateAta = false }) {
  const [
    [config],
    [prediction],
    [vaultAuthority],
    [bettorUsdc],
  ] = await Promise.all([
    findConfigPda(),
    findPredictionPda(predictionId),
    findVaultAuthorityPda(),
    findUsdcAta(bettorSigner.address),
  ])
  const [[bet], [vaultUsdc]] = await Promise.all([
    findBetPda(prediction, bettorSigner.address),
    findUsdcAta(vaultAuthority),
  ])

  const ixs = []
  if (includeCreateAta) {
    ixs.push(
      getCreateAssociatedTokenIdempotentInstruction({
        payer: bettorSigner,
        ata: bettorUsdc,
        owner: bettorSigner.address,
        mint: USDC_MINT_ADDRESS,
        tokenProgram: TOKEN_PROGRAM_ADDR,
      }),
    )
  }

  ixs.push({
    programAddress: SOL_CALLS_PROGRAM_ID,
    accounts: [
      { address: bettorSigner.address, role: AccountRole.READONLY_SIGNER, signer: bettorSigner },
      { address: config, role: AccountRole.READONLY },
      { address: prediction, role: AccountRole.READONLY },
      { address: bet, role: AccountRole.WRITABLE },
      { address: USDC_MINT_ADDRESS, role: AccountRole.READONLY },
      { address: bettorUsdc, role: AccountRole.WRITABLE },
      { address: vaultAuthority, role: AccountRole.READONLY },
      { address: vaultUsdc, role: AccountRole.WRITABLE },
      { address: TOKEN_PROGRAM_ADDR, role: AccountRole.READONLY },
    ],
    data: DISC_CLAIM_REFUND,
  })

  return sendAndConfirmIxs(rpc, bettorSigner, ixs)
}

export function computeClaimableNetRaw({ betAmountRaw, yesPoolRaw, noPoolRaw, statusNum }) {
  const winningPool = statusNum === 2 ? yesPoolRaw : noPoolRaw
  const totalPool = yesPoolRaw + noPoolRaw
  if (winningPool === 0n) return 0n
  const gross = (betAmountRaw * totalPool) / winningPool
  const profit = gross > betAmountRaw ? gross - betAmountRaw : 0n
  const fee = (profit * PROTOCOL_FEE_BPS) / 10_000n
  return gross - fee
}
