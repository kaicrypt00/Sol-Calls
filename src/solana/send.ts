import {
  createClient,
  lamports,
  type Instruction,
  type MicroLamports,
  type Signature,
  type TransactionSigner,
} from '@solana/kit'
import { solanaRpc } from '@solana/kit-plugin-rpc'
import { signer as signerPlugin } from '@solana/kit-plugin-signer'
import { SOLANA_RPC_URL, SOLANA_WS_URL } from '../config'
import { appClient, rpc } from './client'
import { formatSolanaError } from './errors'

export interface SendAndConfirmOptions {
  /** Transaction versions advertised by the connected browser wallet (omit for local KeyPairSigner). */
  supportedTransactionVersions?: ReadonlySet<'legacy' | 0 | 1>
  /** Number of retries on blockhash expiration (default 1). */
  retries?: number
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Polls signature status at `confirmed` commitment and fails fast if `err != null`.
 */
export async function confirmSignatureConfirmed(
  sig: Signature,
  timeoutMs = 60_000,
): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const useHistory = Date.now() - started > 2_000
    const { value } = await rpc
      .getSignatureStatuses([sig], { searchTransactionHistory: useHistory })
      .send()
    const status = value[0]
    if (status) {
      if (status.err) {
        throw new Error(`Transaction failed on-chain: ${JSON.stringify(status.err)}`)
      }
      if (
        status.confirmationStatus === 'confirmed' ||
        status.confirmationStatus === 'finalized'
      ) {
        return
      }
    }
    await sleep(300)
  }
  throw new Error('Transaction confirmation timed out. Check Solana Explorer with your signature.')
}

function createSignerRpcClient(txSigner: TransactionSigner, useV1: boolean) {
  return createClient()
    .use(signerPlugin(txSigner))
    .use(
      solanaRpc({
        rpcUrl: SOLANA_RPC_URL,
        ...(SOLANA_WS_URL ? { rpcSubscriptionsUrl: SOLANA_WS_URL } : {}),
        transactionConfig: useV1
          ? { version: 1, priorityFeeLamports: lamports(5_000n) }
          : { version: 0, microLamportsPerComputeUnit: 5_000n as MicroLamports },
      }),
    )
}

/**
 * Plans (estimating compute limits via simulation), signs, sends, and confirms a list of instructions.
 * Uses v0 transactions universally for compatibility across browser wallets, RPC nodes, and sol-sync.
 */
export async function sendAndConfirm(
  txSigner: TransactionSigner,
  instructions: readonly Instruction[],
  options: SendAndConfirmOptions = {},
): Promise<Signature> {
  const useV1 = options.supportedTransactionVersions
    ? !options.supportedTransactionVersions.has(0) && options.supportedTransactionVersions.has(1)
    : false
  const maxAttempts = (options.retries ?? 1) + 1

  let lastError: unknown
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const execClient = createSignerRpcClient(txSigner, useV1)
      const result = await execClient.sendTransaction([...instructions])
      const sig = result.context.signature
      await confirmSignatureConfirmed(sig)
      return sig
    } catch (err) {
      lastError = err
      const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase()
      const isExpired =
        msg.includes('block height exceeded') ||
        msg.includes('blockhash not found') ||
        msg.includes('expired')
      if (isExpired && attempt < maxAttempts) {
        continue
      }
      throw new Error(formatSolanaError(err))
    }
  }
  throw new Error(formatSolanaError(lastError))
}

/**
 * Convenience helper for transactions signed by the currently connected main wallet.
 */
export async function sendWithMainWallet(
  instructions: readonly Instruction[],
): Promise<Signature> {
  const connected = appClient.wallet.getState().connected
  if (!connected?.signer) {
    throw new Error('Connect a signing-capable Solana wallet first.')
  }
  return sendAndConfirm(connected.signer, instructions, {
    supportedTransactionVersions: connected.supportedTransactionVersions,
  })
}
