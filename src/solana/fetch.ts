import { address as toAddress, type Address } from '@solana/kit'
import { fetchMaybeToken } from '@solana-program/token'
import {
  fetchMaybeBadge,
  fetchMaybeBet,
  fetchMaybeConfig,
  fetchMaybePrediction,
  fetchMaybeProfile,
  fetchMaybeUserStats,
  fetchAllMaybeBadge,
  type Badge,
  type Bet,
  type Config,
  type Prediction,
  type Profile,
  type UserStats,
  PredictionStatus,
} from './generated/src/generated'
import { rpc } from './client'
import { PROTOCOL_FEE_BPS, SOL_CALLS_PROGRAM_ID, USDC_DECIMALS, USDC_MINT_ADDRESS } from './constants'
import {
  findAta,
  findBadgePda,
  findBetPda,
  findConfigPda,
  findPredictionPda,
  findProfilePda,
  findStatsPda,
} from './pda'

export { PredictionStatus }

export interface ClaimableSummary {
  hasBet: boolean
  bet: Bet | null
  prediction: Prediction | null
  claimed: boolean
  canClaimWinnings: boolean
  canClaimRefund: boolean
  grossRaw: bigint
  feeRaw: bigint
  netRaw: bigint
  grossDisplay: string
  feeDisplay: string
  claimableDisplay: string
  onChainStatus: number
}

export interface BadgesSummary {
  betCount: number
  badgeCount: number
  mintedIds: Set<number>
  badges: Array<Badge | null>
}

export interface RentRequirements {
  zeroDataRent: bigint
  ataRent: bigint
  betRent: bigint
  statsRent: bigint
  profileRent: bigint
}

const TOKEN_ACCOUNT_BYTES = 165n
const BET_ACCOUNT_BYTES = 83n
const STATS_ACCOUNT_BYTES = 57n
const PROFILE_ACCOUNT_BYTES = 400n // generous upper bound with max-length UTF-8 strings

let cachedRent: RentRequirements | null = null

/** Format base-unit bigint (e.g. 6-decimal USDC or 9-decimal SOL) into fixed string safely. */
export function formatBaseUnits(raw: bigint, decimals: number, fixed = 2): string {
  const negative = raw < 0n
  const abs = negative ? -raw : raw
  const divisor = 10n ** BigInt(decimals)
  const whole = abs / divisor
  const frac = abs % divisor
  const fracPadded = frac.toString().padStart(decimals, '0')
  const clipped = fixed > 0 ? `.${fracPadded.slice(0, fixed)}` : ''
  return `${negative ? '-' : ''}${whole.toString()}${clipped}`
}

/** Parse decimal USDC string into 6-decimal bigint base units safely without float drift. */
export function parseUsdcToRaw(amount: string): bigint {
  const trimmed = amount.trim()
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error('Invalid USDC amount')
  }
  const [wholePart, fracPart = ''] = trimmed.split('.')
  if (fracPart.length > USDC_DECIMALS) {
    throw new Error(`USDC supports at most ${USDC_DECIMALS} decimal places`)
  }
  const padded = fracPart.padEnd(USDC_DECIMALS, '0')
  return BigInt(wholePart) * 1_000_000n + BigInt(padded)
}

export async function getRentRequirements(): Promise<RentRequirements> {
  if (cachedRent) return cachedRent
  const [zeroDataRent, ataRent, betRent, statsRent, profileRent] = await Promise.all([
    rpc.getMinimumBalanceForRentExemption(0n, { commitment: 'confirmed' }).send(),
    rpc.getMinimumBalanceForRentExemption(TOKEN_ACCOUNT_BYTES, { commitment: 'confirmed' }).send(),
    rpc.getMinimumBalanceForRentExemption(BET_ACCOUNT_BYTES, { commitment: 'confirmed' }).send(),
    rpc.getMinimumBalanceForRentExemption(STATS_ACCOUNT_BYTES, { commitment: 'confirmed' }).send(),
    rpc.getMinimumBalanceForRentExemption(PROFILE_ACCOUNT_BYTES, { commitment: 'confirmed' }).send(),
  ])
  cachedRent = { zeroDataRent, ataRent, betRent, statsRent, profileRent }
  return cachedRent
}

export async function getConfig(): Promise<Config | null> {
  const [pda] = await findConfigPda(SOL_CALLS_PROGRAM_ID)
  const acc = await fetchMaybeConfig(rpc, pda, { commitment: 'confirmed' })
  return acc.exists ? acc.data : null
}

export async function getPrediction(id: number | bigint): Promise<Prediction | null> {
  const [pda] = await findPredictionPda(id, SOL_CALLS_PROGRAM_ID)
  const acc = await fetchMaybePrediction(rpc, pda, { commitment: 'confirmed' })
  return acc.exists ? acc.data : null
}

export async function getUserBet(id: number | bigint, user: string | Address): Promise<Bet | null> {
  const userAddr = typeof user === 'string' ? toAddress(user) : user
  const [predPda] = await findPredictionPda(id, SOL_CALLS_PROGRAM_ID)
  const [betPda] = await findBetPda(predPda, userAddr, SOL_CALLS_PROGRAM_ID)
  const acc = await fetchMaybeBet(rpc, betPda, { commitment: 'confirmed' })
  return acc.exists ? acc.data : null
}

/**
 * Computes exact claimable payout & fee in bigint matching the on-chain program formula:
 * gross = amount * total_pool / winning_pool (floor)
 * profit = max(gross - amount, 0)
 * fee = profit * 300 / 10_000 (floor)
 * net = gross - fee
 */
export async function getClaimable(
  id: number | bigint,
  user: string | Address,
): Promise<ClaimableSummary> {
  const userAddr = typeof user === 'string' ? toAddress(user) : user
  const [predPda] = await findPredictionPda(id, SOL_CALLS_PROGRAM_ID)
  const [betPda] = await findBetPda(predPda, userAddr, SOL_CALLS_PROGRAM_ID)

  const [predAcc, betAcc] = await Promise.all([
    fetchMaybePrediction(rpc, predPda, { commitment: 'confirmed' }),
    fetchMaybeBet(rpc, betPda, { commitment: 'confirmed' }),
  ])

  const prediction = predAcc.exists ? predAcc.data : null
  const bet = betAcc.exists ? betAcc.data : null

  if (!prediction || !bet) {
    return {
      hasBet: false,
      bet: null,
      prediction,
      claimed: false,
      canClaimWinnings: false,
      canClaimRefund: false,
      grossRaw: 0n,
      feeRaw: 0n,
      netRaw: 0n,
      grossDisplay: '0.00',
      feeDisplay: '0.00',
      claimableDisplay: '0.00',
      onChainStatus: prediction ? Number(prediction.status) : 0,
    }
  }

  const statusNum = Number(prediction.status)
  if (bet.claimed) {
    return {
      hasBet: true,
      bet,
      prediction,
      claimed: true,
      canClaimWinnings: false,
      canClaimRefund: false,
      grossRaw: 0n,
      feeRaw: 0n,
      netRaw: 0n,
      grossDisplay: '0.00',
      feeDisplay: '0.00',
      claimableDisplay: '0.00',
      onChainStatus: statusNum,
    }
  }

  if (statusNum === Number(PredictionStatus.Refunded)) {
    return {
      hasBet: true,
      bet,
      prediction,
      claimed: false,
      canClaimWinnings: false,
      canClaimRefund: bet.amount > 0n,
      grossRaw: bet.amount,
      feeRaw: 0n,
      netRaw: bet.amount,
      grossDisplay: formatBaseUnits(bet.amount, USDC_DECIMALS, 2),
      feeDisplay: '0.00',
      claimableDisplay: formatBaseUnits(bet.amount, USDC_DECIMALS, 2),
      onChainStatus: statusNum,
    }
  }

  const isWinningSide =
    (statusNum === Number(PredictionStatus.YesWins) && bet.side === 1) ||
    (statusNum === Number(PredictionStatus.NoWins) && bet.side === 2)

  if (!isWinningSide) {
    return {
      hasBet: true,
      bet,
      prediction,
      claimed: false,
      canClaimWinnings: false,
      canClaimRefund: false,
      grossRaw: 0n,
      feeRaw: 0n,
      netRaw: 0n,
      grossDisplay: '0.00',
      feeDisplay: '0.00',
      claimableDisplay: '0.00',
      onChainStatus: statusNum,
    }
  }

  const winningPool = statusNum === Number(PredictionStatus.YesWins) ? prediction.yesPool : prediction.noPool
  const totalPool = prediction.yesPool + prediction.noPool
  if (winningPool === 0n) {
    return {
      hasBet: true,
      bet,
      prediction,
      claimed: false,
      canClaimWinnings: false,
      canClaimRefund: false,
      grossRaw: 0n,
      feeRaw: 0n,
      netRaw: 0n,
      grossDisplay: '0.00',
      feeDisplay: '0.00',
      claimableDisplay: '0.00',
      onChainStatus: statusNum,
    }
  }

  const grossRaw = (bet.amount * totalPool) / winningPool
  const profit = grossRaw > bet.amount ? grossRaw - bet.amount : 0n
  const feeRaw = (profit * PROTOCOL_FEE_BPS) / 10_000n
  const netRaw = grossRaw - feeRaw

  return {
    hasBet: true,
    bet,
    prediction,
    claimed: false,
    canClaimWinnings: netRaw > 0n,
    canClaimRefund: false,
    grossRaw,
    feeRaw,
    netRaw,
    grossDisplay: formatBaseUnits(grossRaw, USDC_DECIMALS, 4),
    feeDisplay: formatBaseUnits(feeRaw, USDC_DECIMALS, 4),
    claimableDisplay: formatBaseUnits(netRaw, USDC_DECIMALS, 2),
    onChainStatus: statusNum,
  }
}

export async function getProfile(owner: string | Address): Promise<Profile | null> {
  const ownerAddr = typeof owner === 'string' ? toAddress(owner) : owner
  const [pda] = await findProfilePda(ownerAddr, SOL_CALLS_PROGRAM_ID)
  const acc = await fetchMaybeProfile(rpc, pda, { commitment: 'confirmed' })
  return acc.exists ? acc.data : null
}

export async function getUserStats(user: string | Address): Promise<UserStats | null> {
  const userAddr = typeof user === 'string' ? toAddress(user) : user
  const [pda] = await findStatsPda(userAddr, SOL_CALLS_PROGRAM_ID)
  const acc = await fetchMaybeUserStats(rpc, pda, { commitment: 'confirmed' })
  return acc.exists ? acc.data : null
}

export async function getBadges(user: string | Address): Promise<BadgesSummary> {
  const userAddr = typeof user === 'string' ? toAddress(user) : user
  const [badgePdas, stats] = await Promise.all([
    Promise.all([0, 1, 2, 3].map((id) => findBadgePda(userAddr, id, SOL_CALLS_PROGRAM_ID))),
    getUserStats(userAddr),
  ])

  const badgeAccounts = await fetchAllMaybeBadge(
    rpc,
    badgePdas.map(([pda]) => pda),
    { commitment: 'confirmed' },
  )

  const mintedIds = new Set<number>()
  const badges: Array<Badge | null> = badgeAccounts.map((acc, idx) => {
    if (acc.exists) {
      mintedIds.add(idx)
      return acc.data
    }
    return null
  })

  return {
    betCount: stats ? Number(stats.betCount) : 0,
    badgeCount: stats ? Number(stats.badgeCount) : mintedIds.size,
    mintedIds,
    badges,
  }
}

export async function hasBadgeOnChain(user: string | Address, badgeId: number): Promise<boolean> {
  const userAddr = typeof user === 'string' ? toAddress(user) : user
  const [pda] = await findBadgePda(userAddr, badgeId, SOL_CALLS_PROGRAM_ID)
  const acc = await fetchMaybeBadge(rpc, pda, { commitment: 'confirmed' })
  return acc.exists
}

export async function getSolBalance(owner: string | Address): Promise<bigint> {
  const ownerAddr = typeof owner === 'string' ? toAddress(owner) : owner
  const { value } = await rpc.getBalance(ownerAddr, { commitment: 'confirmed' }).send()
  return value
}

export async function ataExists(
  owner: string | Address,
  mint: Address = USDC_MINT_ADDRESS,
): Promise<{ exists: boolean; ata: Address }> {
  const ownerAddr = typeof owner === 'string' ? toAddress(owner) : owner
  const [ata] = await findAta(ownerAddr, mint)
  const tokenAcc = await fetchMaybeToken(rpc, ata, { commitment: 'confirmed' })
  return { exists: tokenAcc.exists, ata }
}

/**
 * Returns total USDC balance across the user's ATA (0n if ATA does not exist yet).
 */
export async function getUsdcBalance(owner: string | Address): Promise<bigint> {
  const ownerAddr = typeof owner === 'string' ? toAddress(owner) : owner
  const [ata] = await findAta(ownerAddr, USDC_MINT_ADDRESS)
  const tokenAcc = await fetchMaybeToken(rpc, ata, { commitment: 'confirmed' })
  if (tokenAcc.exists) {
    return tokenAcc.data.amount
  }
  return 0n
}
