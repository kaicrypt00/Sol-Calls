import {
  getAddressEncoder,
  getProgramDerivedAddress,
  getU64Encoder,
  getU8Encoder,
  type Address,
  type ProgramDerivedAddress,
} from '@solana/kit'
import { findAssociatedTokenPda } from '@solana-program/token'
import {
  SEED_BADGE,
  SEED_BET,
  SEED_CONFIG,
  SEED_PREDICTION,
  SEED_PROFILE,
  SEED_STATS,
  SEED_VAULT,
  SOL_CALLS_PROGRAM_ID,
  TOKEN_PROGRAM_ADDR,
  USDC_MINT_ADDRESS,
} from './constants'

const addressEncoder = getAddressEncoder()
const u64Encoder = getU64Encoder()
const u8Encoder = getU8Encoder()

export async function findConfigPda(
  programAddress: Address = SOL_CALLS_PROGRAM_ID,
): Promise<ProgramDerivedAddress> {
  return getProgramDerivedAddress({
    programAddress,
    seeds: [SEED_CONFIG],
  })
}

export async function findVaultAuthorityPda(
  programAddress: Address = SOL_CALLS_PROGRAM_ID,
): Promise<ProgramDerivedAddress> {
  return getProgramDerivedAddress({
    programAddress,
    seeds: [SEED_VAULT],
  })
}

export async function findPredictionPda(
  id: number | bigint,
  programAddress: Address = SOL_CALLS_PROGRAM_ID,
): Promise<ProgramDerivedAddress> {
  return getProgramDerivedAddress({
    programAddress,
    seeds: [SEED_PREDICTION, u64Encoder.encode(BigInt(id))],
  })
}

export async function findBetPda(
  prediction: Address,
  bettor: Address,
  programAddress: Address = SOL_CALLS_PROGRAM_ID,
): Promise<ProgramDerivedAddress> {
  return getProgramDerivedAddress({
    programAddress,
    seeds: [SEED_BET, addressEncoder.encode(prediction), addressEncoder.encode(bettor)],
  })
}

export async function findStatsPda(
  user: Address,
  programAddress: Address = SOL_CALLS_PROGRAM_ID,
): Promise<ProgramDerivedAddress> {
  return getProgramDerivedAddress({
    programAddress,
    seeds: [SEED_STATS, addressEncoder.encode(user)],
  })
}

export async function findProfilePda(
  owner: Address,
  programAddress: Address = SOL_CALLS_PROGRAM_ID,
): Promise<ProgramDerivedAddress> {
  return getProgramDerivedAddress({
    programAddress,
    seeds: [SEED_PROFILE, addressEncoder.encode(owner)],
  })
}

export async function findBadgePda(
  user: Address,
  badgeId: number,
  programAddress: Address = SOL_CALLS_PROGRAM_ID,
): Promise<ProgramDerivedAddress> {
  return getProgramDerivedAddress({
    programAddress,
    seeds: [SEED_BADGE, addressEncoder.encode(user), u8Encoder.encode(badgeId)],
  })
}

export async function findAta(
  owner: Address,
  mint: Address = USDC_MINT_ADDRESS,
): Promise<ProgramDerivedAddress> {
  return findAssociatedTokenPda({
    owner,
    mint,
    tokenProgram: TOKEN_PROGRAM_ADDR,
  })
}
