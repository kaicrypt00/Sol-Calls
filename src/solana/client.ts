import { createClient, type MicroLamports } from '@solana/kit'
import { solanaRpc } from '@solana/kit-plugin-rpc'
import { walletSigner } from '@solana/kit-plugin-wallet'
import { solCallsProgram } from './generated/src/generated'
import { SOLANA_RPC_URL, SOLANA_WALLET_CHAIN, SOLANA_WS_URL } from '../config'

/**
 * Single shared @solana/kit client for Wallet Standard connection + RPC reads + program client.
 */
export const appClient = createClient()
  .use(
    walletSigner({
      chain: SOLANA_WALLET_CHAIN,
      storageKey: 'sol_calls_wallet',
      autoConnect: true,
    }),
  )
  .use(
    solanaRpc({
      rpcUrl: SOLANA_RPC_URL,
      ...(SOLANA_WS_URL ? { rpcSubscriptionsUrl: SOLANA_WS_URL } : {}),
      transactionConfig: {
        version: 0,
        microLamportsPerComputeUnit: 5_000n as MicroLamports,
      },
    }),
  )
  .use(solCallsProgram())

export type AppClient = typeof appClient
export const rpc = appClient.rpc
export const rpcSubscriptions = appClient.rpcSubscriptions
