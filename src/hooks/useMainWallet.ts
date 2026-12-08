import { useCallback, useMemo } from 'react'
import {
  useConnect,
  useConnectedWallet,
  useDisconnect,
  useSignMessage,
  useWalletStatus,
  useWallets,
} from '@solana/kit-plugin-wallet/react'
import type { UiWallet } from '@wallet-standard/ui'
import { ADMIN_WALLETS } from '../constants'
import { SOLANA_WALLET_CHAIN } from '../config'
import { appClient } from '../solana/client'

export function useMainWallet() {
  const wallets = useWallets(appClient)
  const connected = useConnectedWallet(appClient)
  const status = useWalletStatus(appClient)
  const { dispatchAsync: connectAsync, isRunning: isConnecting } = useConnect(appClient)
  const { dispatchAsync: disconnectAsync, isRunning: isDisconnecting } = useDisconnect(appClient)
  const { dispatchAsync: signMessageAsync } = useSignMessage(appClient)

  const address = connected?.account?.address ?? null
  const signer = connected?.signer ?? null
  const isConnected = status === 'connected' && !!connected
  const isReconnecting = status === 'pending' || status === 'reconnecting'

  const isAdmin = useMemo(() => {
    if (!address) return false
    return (ADMIN_WALLETS as readonly string[]).includes(address)
  }, [address])

  const clusterMismatch = useMemo(() => {
    if (!connected?.account?.chains?.length) return false
    return !connected.account.chains.includes(SOLANA_WALLET_CHAIN)
  }, [connected])

  const connect = useCallback(
    async (wallet: UiWallet) => {
      return connectAsync(wallet)
    },
    [connectAsync],
  )

  const disconnect = useCallback(async () => {
    await disconnectAsync()
  }, [disconnectAsync])

  const signMessage = useCallback(
    async (bytes: Uint8Array) => {
      return signMessageAsync(bytes)
    },
    [signMessageAsync],
  )

  return {
    address,
    signer,
    connected,
    wallets,
    status,
    isConnected,
    isConnecting,
    isDisconnecting,
    isReconnecting,
    isAdmin,
    clusterMismatch,
    supportedTransactionVersions: connected?.supportedTransactionVersions,
    connect,
    disconnect,
    signMessage,
  }
}
