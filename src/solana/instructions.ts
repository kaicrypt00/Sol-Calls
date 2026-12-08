import { address as toAddress, type Address, type Instruction, type TransactionSigner } from '@solana/kit'
import { getTransferSolInstruction } from '@solana-program/system'
import {
  getCreateAssociatedTokenIdempotentInstruction,
  getTransferCheckedInstruction,
} from '@solana-program/token'
import {
  getClaimRefundInstructionAsync,
  getClaimWinningsInstructionAsync,
  getCreatePredictionInstructionAsync,
  getDeclareWinnerInstructionAsync,
  getExtendDeadlineInstructionAsync,
  getInitializeInstructionAsync,
  getLockBettingInstructionAsync,
  getMintBadgeInstructionAsync,
  getMintProfileInstructionAsync,
  getPlaceBetInstructionAsync,
  getRefundPredictionInstructionAsync,
  getSetResolverInstructionAsync,
  getSetTreasuryInstructionAsync,
  getUnlockBettingInstructionAsync,
  getUpdateProfileInstructionAsync,
} from './generated/src/generated'
import {
  SOL_CALLS_PROGRAM_ID,
  TOKEN_PROGRAM_ADDR,
  USDC_DECIMALS,
  USDC_MINT_ADDRESS,
} from './constants'
import {
  findAta,
  findBadgePda,
  findBetPda,
  findConfigPda,
  findPredictionPda,
  findProfilePda,
  findStatsPda,
  findVaultAuthorityPda,
} from './pda'

export async function buildCreateAtaIdempotentIx(
  payer: TransactionSigner,
  owner: Address,
  mint: Address = USDC_MINT_ADDRESS,
): Promise<Instruction> {
  const [ata] = await findAta(owner, mint)
  return getCreateAssociatedTokenIdempotentInstruction({
    payer,
    ata,
    owner,
    mint,
    tokenProgram: TOKEN_PROGRAM_ADDR,
  })
}

export async function buildFundSessionWalletIxs(params: {
  mainSigner: TransactionSigner
  sessionAddress: Address
  solLamports: bigint
  usdcRaw: bigint
  includeCreateSessionAta: boolean
}): Promise<Instruction[]> {
  const { mainSigner, sessionAddress, solLamports, usdcRaw, includeCreateSessionAta } = params
  const ixs: Instruction[] = []

  if (solLamports > 0n) {
    ixs.push(
      getTransferSolInstruction({
        source: mainSigner,
        destination: sessionAddress,
        amount: solLamports,
      }),
    )
  }

  if (includeCreateSessionAta) {
    ixs.push(await buildCreateAtaIdempotentIx(mainSigner, sessionAddress, USDC_MINT_ADDRESS))
  }

  if (usdcRaw > 0n) {
    const [[mainAta], [sessionAta]] = await Promise.all([
      findAta(mainSigner.address, USDC_MINT_ADDRESS),
      findAta(sessionAddress, USDC_MINT_ADDRESS),
    ])
    ixs.push(
      getTransferCheckedInstruction({
        source: mainAta,
        mint: USDC_MINT_ADDRESS,
        destination: sessionAta,
        authority: mainSigner,
        amount: usdcRaw,
        decimals: USDC_DECIMALS,
      }),
    )
  }

  return ixs
}

export async function buildSendUsdcIxs(params: {
  senderSigner: TransactionSigner
  destination: Address
  usdcRaw: bigint
  includeCreateDestAta: boolean
}): Promise<Instruction[]> {
  const { senderSigner, destination, usdcRaw, includeCreateDestAta } = params
  const ixs: Instruction[] = []

  if (includeCreateDestAta) {
    ixs.push(await buildCreateAtaIdempotentIx(senderSigner, destination, USDC_MINT_ADDRESS))
  }

  const [[sourceAta], [destAta]] = await Promise.all([
    findAta(senderSigner.address, USDC_MINT_ADDRESS),
    findAta(destination, USDC_MINT_ADDRESS),
  ])

  ixs.push(
    getTransferCheckedInstruction({
      source: sourceAta,
      mint: USDC_MINT_ADDRESS,
      destination: destAta,
      authority: senderSigner,
      amount: usdcRaw,
      decimals: USDC_DECIMALS,
    }),
  )

  return ixs
}

export function buildSendSolIx(params: {
  senderSigner: TransactionSigner
  destination: Address
  lamportsAmount: bigint
}): Instruction {
  return getTransferSolInstruction({
    source: params.senderSigner,
    destination: params.destination,
    amount: params.lamportsAmount,
  })
}

export async function buildInitializeIx(params: {
  adminSigner: TransactionSigner
  treasury: string | Address
  resolver: string | Address
}): Promise<Instruction> {
  const [config] = await findConfigPda(SOL_CALLS_PROGRAM_ID)
  const [vaultAuthority] = await findVaultAuthorityPda(SOL_CALLS_PROGRAM_ID)
  const [vaultUsdc] = await findAta(vaultAuthority, USDC_MINT_ADDRESS)
  return getInitializeInstructionAsync(
    {
      admin: params.adminSigner,
      config,
      usdcMint: USDC_MINT_ADDRESS,
      vaultAuthority,
      vaultUsdc,
      treasury: typeof params.treasury === 'string' ? toAddress(params.treasury) : params.treasury,
      resolver: typeof params.resolver === 'string' ? toAddress(params.resolver) : params.resolver,
    },
    { programAddress: SOL_CALLS_PROGRAM_ID },
  )
}

export async function buildCreatePredictionIx(params: {
  adminSigner: TransactionSigner
  predictionId: number | bigint
  title: string
  description: string
  bannerUrl: string
  deadlineUnix: number | bigint
}): Promise<Instruction> {
  const [config] = await findConfigPda(SOL_CALLS_PROGRAM_ID)
  const [prediction] = await findPredictionPda(params.predictionId, SOL_CALLS_PROGRAM_ID)
  return getCreatePredictionInstructionAsync(
    {
      admin: params.adminSigner,
      config,
      prediction,
      title: params.title,
      description: params.description,
      bannerUrl: params.bannerUrl,
      deadline: BigInt(params.deadlineUnix),
    },
    { programAddress: SOL_CALLS_PROGRAM_ID },
  )
}

export async function buildLockBettingIx(params: {
  authoritySigner: TransactionSigner
  predictionId: number | bigint
}): Promise<Instruction> {
  const [config] = await findConfigPda(SOL_CALLS_PROGRAM_ID)
  const [prediction] = await findPredictionPda(params.predictionId, SOL_CALLS_PROGRAM_ID)
  return getLockBettingInstructionAsync(
    {
      authority: params.authoritySigner,
      config,
      prediction,
    },
    { programAddress: SOL_CALLS_PROGRAM_ID },
  )
}

export async function buildUnlockBettingIx(params: {
  adminSigner: TransactionSigner
  predictionId: number | bigint
}): Promise<Instruction> {
  const [config] = await findConfigPda(SOL_CALLS_PROGRAM_ID)
  const [prediction] = await findPredictionPda(params.predictionId, SOL_CALLS_PROGRAM_ID)
  return getUnlockBettingInstructionAsync(
    {
      admin: params.adminSigner,
      config,
      prediction,
    },
    { programAddress: SOL_CALLS_PROGRAM_ID },
  )
}

export async function buildDeclareWinnerIx(params: {
  adminSigner: TransactionSigner
  predictionId: number | bigint
  winningSide: 1 | 2
}): Promise<Instruction> {
  const [config] = await findConfigPda(SOL_CALLS_PROGRAM_ID)
  const [prediction] = await findPredictionPda(params.predictionId, SOL_CALLS_PROGRAM_ID)
  return getDeclareWinnerInstructionAsync(
    {
      admin: params.adminSigner,
      config,
      prediction,
      winningSide: params.winningSide,
    },
    { programAddress: SOL_CALLS_PROGRAM_ID },
  )
}

export async function buildExtendDeadlineIx(params: {
  adminSigner: TransactionSigner
  predictionId: number | bigint
  newDeadlineUnix: number | bigint
}): Promise<Instruction> {
  const [config] = await findConfigPda(SOL_CALLS_PROGRAM_ID)
  const [prediction] = await findPredictionPda(params.predictionId, SOL_CALLS_PROGRAM_ID)
  return getExtendDeadlineInstructionAsync(
    {
      admin: params.adminSigner,
      config,
      prediction,
      newDeadline: BigInt(params.newDeadlineUnix),
    },
    { programAddress: SOL_CALLS_PROGRAM_ID },
  )
}

export async function buildRefundPredictionIx(params: {
  adminSigner: TransactionSigner
  predictionId: number | bigint
}): Promise<Instruction> {
  const [config] = await findConfigPda(SOL_CALLS_PROGRAM_ID)
  const [prediction] = await findPredictionPda(params.predictionId, SOL_CALLS_PROGRAM_ID)
  return getRefundPredictionInstructionAsync(
    {
      admin: params.adminSigner,
      config,
      prediction,
    },
    { programAddress: SOL_CALLS_PROGRAM_ID },
  )
}

export async function buildSetTreasuryIx(params: {
  adminSigner: TransactionSigner
  newTreasury: string | Address
}): Promise<Instruction> {
  const [config] = await findConfigPda(SOL_CALLS_PROGRAM_ID)
  const [vaultAuthority] = await findVaultAuthorityPda(SOL_CALLS_PROGRAM_ID)
  return getSetTreasuryInstructionAsync(
    {
      admin: params.adminSigner,
      config,
      vaultAuthority,
      newTreasury:
        typeof params.newTreasury === 'string'
          ? toAddress(params.newTreasury)
          : params.newTreasury,
    },
    { programAddress: SOL_CALLS_PROGRAM_ID },
  )
}

export async function buildSetResolverIx(params: {
  adminSigner: TransactionSigner
  newResolver: string | Address
}): Promise<Instruction> {
  const [config] = await findConfigPda(SOL_CALLS_PROGRAM_ID)
  const [vaultAuthority] = await findVaultAuthorityPda(SOL_CALLS_PROGRAM_ID)
  return getSetResolverInstructionAsync(
    {
      admin: params.adminSigner,
      config,
      vaultAuthority,
      newResolver:
        typeof params.newResolver === 'string'
          ? toAddress(params.newResolver)
          : params.newResolver,
    },
    { programAddress: SOL_CALLS_PROGRAM_ID },
  )
}

export async function buildPlaceBetIxs(params: {
  bettorSigner: TransactionSigner
  predictionId: number | bigint
  side: 1 | 2
  amountRaw: bigint
  includeCreateAta?: boolean
}): Promise<Instruction[]> {
  const { bettorSigner, predictionId, side, amountRaw, includeCreateAta } = params
  const [
    [config],
    [prediction],
    [vaultAuthority],
    [bettorUsdc],
    [stats],
  ] = await Promise.all([
    findConfigPda(SOL_CALLS_PROGRAM_ID),
    findPredictionPda(predictionId, SOL_CALLS_PROGRAM_ID),
    findVaultAuthorityPda(SOL_CALLS_PROGRAM_ID),
    findAta(bettorSigner.address, USDC_MINT_ADDRESS),
    findStatsPda(bettorSigner.address, SOL_CALLS_PROGRAM_ID),
  ])
  const [[bet], [vaultUsdc]] = await Promise.all([
    findBetPda(prediction, bettorSigner.address, SOL_CALLS_PROGRAM_ID),
    findAta(vaultAuthority, USDC_MINT_ADDRESS),
  ])

  const ixs: Instruction[] = []
  if (includeCreateAta) {
    ixs.push(await buildCreateAtaIdempotentIx(bettorSigner, bettorSigner.address, USDC_MINT_ADDRESS))
  }
  ixs.push(
    await getPlaceBetInstructionAsync(
      {
        bettor: bettorSigner,
        config,
        prediction,
        bet,
        stats,
        usdcMint: USDC_MINT_ADDRESS,
        bettorUsdc,
        vaultAuthority,
        vaultUsdc,
        side,
        amount: amountRaw,
      },
      { programAddress: SOL_CALLS_PROGRAM_ID },
    ),
  )
  return ixs
}

export async function buildClaimWinningsIxs(params: {
  bettorSigner: TransactionSigner
  predictionId: number | bigint
  treasuryAddress: Address
  includeCreateAta?: boolean
}): Promise<Instruction[]> {
  const { bettorSigner, predictionId, treasuryAddress, includeCreateAta } = params
  const [
    [config],
    [prediction],
    [vaultAuthority],
    [bettorUsdc],
    [treasuryUsdc],
  ] = await Promise.all([
    findConfigPda(SOL_CALLS_PROGRAM_ID),
    findPredictionPda(predictionId, SOL_CALLS_PROGRAM_ID),
    findVaultAuthorityPda(SOL_CALLS_PROGRAM_ID),
    findAta(bettorSigner.address, USDC_MINT_ADDRESS),
    findAta(treasuryAddress, USDC_MINT_ADDRESS),
  ])
  const [[bet], [vaultUsdc]] = await Promise.all([
    findBetPda(prediction, bettorSigner.address, SOL_CALLS_PROGRAM_ID),
    findAta(vaultAuthority, USDC_MINT_ADDRESS),
  ])

  const ixs: Instruction[] = []
  if (includeCreateAta) {
    ixs.push(await buildCreateAtaIdempotentIx(bettorSigner, bettorSigner.address, USDC_MINT_ADDRESS))
  }
  ixs.push(
    await getClaimWinningsInstructionAsync(
      {
        bettor: bettorSigner,
        config,
        prediction,
        bet,
        usdcMint: USDC_MINT_ADDRESS,
        bettorUsdc,
        treasury: treasuryAddress,
        treasuryUsdc,
        vaultAuthority,
        vaultUsdc,
      },
      { programAddress: SOL_CALLS_PROGRAM_ID },
    ),
  )
  return ixs
}

export async function buildClaimRefundIxs(params: {
  bettorSigner: TransactionSigner
  predictionId: number | bigint
  includeCreateAta?: boolean
}): Promise<Instruction[]> {
  const { bettorSigner, predictionId, includeCreateAta } = params
  const [
    [config],
    [prediction],
    [vaultAuthority],
    [bettorUsdc],
  ] = await Promise.all([
    findConfigPda(SOL_CALLS_PROGRAM_ID),
    findPredictionPda(predictionId, SOL_CALLS_PROGRAM_ID),
    findVaultAuthorityPda(SOL_CALLS_PROGRAM_ID),
    findAta(bettorSigner.address, USDC_MINT_ADDRESS),
  ])
  const [[bet], [vaultUsdc]] = await Promise.all([
    findBetPda(prediction, bettorSigner.address, SOL_CALLS_PROGRAM_ID),
    findAta(vaultAuthority, USDC_MINT_ADDRESS),
  ])

  const ixs: Instruction[] = []
  if (includeCreateAta) {
    ixs.push(await buildCreateAtaIdempotentIx(bettorSigner, bettorSigner.address, USDC_MINT_ADDRESS))
  }
  ixs.push(
    await getClaimRefundInstructionAsync(
      {
        bettor: bettorSigner,
        config,
        prediction,
        bet,
        usdcMint: USDC_MINT_ADDRESS,
        bettorUsdc,
        vaultAuthority,
        vaultUsdc,
      },
      { programAddress: SOL_CALLS_PROGRAM_ID },
    ),
  )
  return ixs
}

export async function buildMintProfileIx(params: {
  authoritySigner: TransactionSigner
  name: string
  bio: string
  xUsername: string
}): Promise<Instruction> {
  const [profile] = await findProfilePda(params.authoritySigner.address, SOL_CALLS_PROGRAM_ID)
  return getMintProfileInstructionAsync(
    {
      authority: params.authoritySigner,
      profile,
      name: params.name,
      bio: params.bio,
      pfpHash: '',
      xUsername: params.xUsername,
    },
    { programAddress: SOL_CALLS_PROGRAM_ID },
  )
}

export async function buildUpdateProfileIx(params: {
  authoritySigner: TransactionSigner
  name: string
  bio: string
  xUsername: string
}): Promise<Instruction> {
  const [profile] = await findProfilePda(params.authoritySigner.address, SOL_CALLS_PROGRAM_ID)
  return getUpdateProfileInstructionAsync(
    {
      authority: params.authoritySigner,
      profile,
      name: params.name,
      bio: params.bio,
      pfpHash: '',
      xUsername: params.xUsername,
    },
    { programAddress: SOL_CALLS_PROGRAM_ID },
  )
}

export async function buildMintBadgeIx(params: {
  userSigner: TransactionSigner
  badgeId: number
}): Promise<Instruction> {
  const [[stats], [badge]] = await Promise.all([
    findStatsPda(params.userSigner.address, SOL_CALLS_PROGRAM_ID),
    findBadgePda(params.userSigner.address, params.badgeId, SOL_CALLS_PROGRAM_ID),
  ])
  return getMintBadgeInstructionAsync(
    {
      user: params.userSigner,
      stats,
      badge,
      badgeId: params.badgeId,
    },
    { programAddress: SOL_CALLS_PROGRAM_ID },
  )
}
