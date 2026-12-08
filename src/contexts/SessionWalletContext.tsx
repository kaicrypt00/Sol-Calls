import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  address as toAddress,
  createKeyPairSignerFromPrivateKeyBytes,
  isAddress,
  lamports,
  lamportsToSol,
  sol,
  solToLamports,
  formatDecimalFixedPoint,
  type Address,
  type KeyPairSigner,
} from '@solana/kit'
import {
  DEFAULT_SESSION_SOL_TOPUP,
  EVENT_SESSION_WALLET_READY,
  SESSION_WALLET_PREFIX,
  SIGN_MESSAGE,
  SOL_DECIMALS,
  USDC_DECIMALS,
  USDC_MINT,
} from '../constants'
import { useMainWallet } from '../hooks/useMainWallet'
import {
  ataExists,
  buildCreateAtaIdempotentIx,
  buildFundSessionWalletIxs,
  buildSendSolIx,
  buildSendUsdcIxs,
  formatBaseUnits,
  getRentRequirements,
  getSolBalance,
  getUsdcBalance,
  parseUsdcToRaw,
  sendAndConfirm,
  sendWithMainWallet,
} from '../solana'

export interface SessionWallet {
  signer: KeyPairSigner
  address: Address
}

export interface FundSessionParams {
  solAmount?: string
  usdcAmount?: string
}

interface SessionWalletContextValue {
  sessionWallet: SessionWallet | null
  hasSessionWallet: boolean
  isCreating: boolean
  usdcBalance: string
  rawUsdcBalance: bigint
  solBalance: string
  rawSolBalance: bigint
  usdcAtaExists: boolean
  needsSol: boolean
  minBetSolLamports: bigint
  zeroDataRentLamports: bigint
  ataRentLamports: bigint
  isLoadingBalances: boolean
  createSessionWallet: () => Promise<SessionWallet | null>
  clearSessionWallet: () => void
  loadBalances: () => Promise<void>
  ensureUsdcAta: () => Promise<void>
  fundSessionWallet: (params: FundSessionParams) => Promise<string>
  sendUSDC: (to: string, amount: string) => Promise<string>
  sendSOL: (to: string, amountOrAll: string) => Promise<string>
}

const SessionWalletContext = createContext<SessionWalletContextValue | null>(null)

const solDisplayFormatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
})

const TX_BASE_FEE_LAMPORTS = 5_000n
const PRIORITY_BUFFER_LAMPORTS = 15_000n

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i])
  }
  return btoa(bin)
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i)
  }
  return out
}

export function SessionWalletProvider({ children }: { children: ReactNode }) {
  const { address: mainAddress, signMessage, clusterMismatch } = useMainWallet()

  const [sessionWallet, setSessionWallet] = useState<SessionWallet | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  const [usdcBalance, setUsdcBalance] = useState('0.00')
  const [rawUsdcBalance, setRawUsdcBalance] = useState(0n)
  const [solBalance, setSolBalance] = useState('0.0000')
  const [rawSolBalance, setRawSolBalance] = useState(0n)
  const [usdcAtaExists, setUsdcAtaExists] = useState(false)
  const [minBetSolLamports, setMinBetSolLamports] = useState(3_000_000n)
  const [zeroDataRentLamports, setZeroDataRentLamports] = useState(890_880n)
  const [ataRentLamports, setAtaRentLamports] = useState(2_039_280n)
  const [isLoadingBalances, setIsLoadingBalances] = useState(false)
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // Restore deterministic session seed from localStorage (exact-case Base58 key)
  useEffect(() => {
    let cancelled = false
    setUsdcBalance('0.00')
    setRawUsdcBalance(0n)
    setSolBalance('0.0000')
    setRawSolBalance(0n)
    setUsdcAtaExists(false)

    if (!mainAddress) {
      setSessionWallet(null)
      return
    }

    const storageKey = `${SESSION_WALLET_PREFIX}${mainAddress}`
    const stored = localStorage.getItem(storageKey)
    if (!stored) {
      setSessionWallet(null)
      return
    }

    ;(async () => {
      try {
        const seed = base64ToBytes(stored)
        if (seed.length !== 32) throw new Error('Invalid stored session seed length')
        const signer = await createKeyPairSignerFromPrivateKeyBytes(seed, false)
        if (!cancelled) {
          setSessionWallet({ signer, address: signer.address })
        }
      } catch {
        localStorage.removeItem(storageKey)
        if (!cancelled) setSessionWallet(null)
      }
    })()

    return () => { cancelled = true }
  }, [mainAddress])

  const loadBalances = useCallback(async () => {
    if (!sessionWallet) return
    setIsLoadingBalances(true)
    try {
      const [solRaw, usdcRaw, ataState, rent] = await Promise.all([
        getSolBalance(sessionWallet.address),
        getUsdcBalance(sessionWallet.address),
        ataExists(sessionWallet.address, toAddress(USDC_MINT)),
        getRentRequirements(),
      ])

      setRawSolBalance(solRaw)
      setSolBalance(formatDecimalFixedPoint(solDisplayFormatter, lamportsToSol(lamports(solRaw))))
      setRawUsdcBalance(usdcRaw)
      setUsdcBalance(formatBaseUnits(usdcRaw, USDC_DECIMALS, 2))
      setUsdcAtaExists(ataState.exists)
      setZeroDataRentLamports(rent.zeroDataRent)
      setAtaRentLamports(rent.ataRent)
      // Minimum SOL budget for placing a bet safely (Bet PDA + Stats PDA + tx fee + safety margin)
      setMinBetSolLamports(
        rent.betRent + rent.statsRent + TX_BASE_FEE_LAMPORTS + PRIORITY_BUFFER_LAMPORTS + 500_000n,
      )
    } catch {
      // ignore transient RPC poll errors
    } finally {
      setIsLoadingBalances(false)
    }
  }, [sessionWallet])

  useEffect(() => {
    if (sessionWallet) {
      loadBalances()
      intervalRef.current = setInterval(loadBalances, 15_000)
    } else {
      setUsdcBalance('0.00')
      setRawUsdcBalance(0n)
      setSolBalance('0.0000')
      setRawSolBalance(0n)
      setUsdcAtaExists(false)
      if (intervalRef.current) clearInterval(intervalRef.current)
    }
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current)
    }
  }, [sessionWallet, loadBalances])

  const createSessionWallet = useCallback(async (): Promise<SessionWallet | null> => {
    if (!mainAddress) return null
    if (clusterMismatch) {
      throw new Error('Switch your wallet network to match Sol Calls before activating.')
    }
    setIsCreating(true)
    try {
      const msgBytes = new TextEncoder().encode(SIGN_MESSAGE)
      let sigBytes: Uint8Array
      try {
        sigBytes = await signMessage(msgBytes)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (msg.toLowerCase().includes('unimplemented') || msg.toLowerCase().includes('unsupported')) {
          throw new Error('Your connected wallet does not support deterministic message signing.')
        }
        throw err
      }

      const copy = new Uint8Array(sigBytes.length)
      copy.set(sigBytes)
      const digest = await crypto.subtle.digest('SHA-256', copy.buffer)
      const seed32 = new Uint8Array(digest)
      const signer = await createKeyPairSignerFromPrivateKeyBytes(seed32, false)

      const storageKey = `${SESSION_WALLET_PREFIX}${mainAddress}`
      localStorage.setItem(storageKey, bytesToBase64(seed32))

      const walletObj: SessionWallet = { signer, address: signer.address }
      setSessionWallet(walletObj)
      window.dispatchEvent(new Event(EVENT_SESSION_WALLET_READY))
      return walletObj
    } finally {
      setIsCreating(false)
    }
  }, [mainAddress, clusterMismatch, signMessage])

  const clearSessionWallet = useCallback(() => {
    if (!mainAddress) return
    const storageKey = `${SESSION_WALLET_PREFIX}${mainAddress}`
    localStorage.removeItem(storageKey)
    setSessionWallet(null)
    setRawUsdcBalance(0n)
    setUsdcBalance('0.00')
    setRawSolBalance(0n)
    setSolBalance('0.0000')
    setUsdcAtaExists(false)
  }, [mainAddress])

  const ensureUsdcAta = useCallback(async () => {
    if (!sessionWallet) throw new Error('No session wallet')
    const { exists } = await ataExists(sessionWallet.address, toAddress(USDC_MINT))
    if (exists) {
      setUsdcAtaExists(true)
      return
    }
    const ix = await buildCreateAtaIdempotentIx(sessionWallet.signer, sessionWallet.address)
    await sendAndConfirm(sessionWallet.signer, [ix])
    setUsdcAtaExists(true)
  }, [sessionWallet])

  /**
   * Funds the session wallet in a single main-wallet transaction:
   * 1. SOL transfer (for fees & PDA rent)
   * 2. Idempotent session USDC ATA creation (paid by main wallet if missing)
   * 3. SPL USDC transfer_checked (main -> session)
   */
  const fundSessionWallet = useCallback(
    async ({ solAmount = DEFAULT_SESSION_SOL_TOPUP, usdcAmount = '0' }: FundSessionParams): Promise<string> => {
      if (!mainAddress || !sessionWallet) throw new Error('Activate your Sol Calls Wallet first')
      if (clusterMismatch) {
        throw new Error('Switch your wallet network to match Sol Calls before funding.')
      }

      const cleanSol = solAmount.trim() || '0'
      const cleanUsdc = usdcAmount.trim() || '0'

      const solLamports = Number(cleanSol) > 0 ? BigInt(solToLamports(sol(cleanSol))) : 0n
      const usdcRaw = Number(cleanUsdc) > 0 ? parseUsdcToRaw(cleanUsdc) : 0n
      if (solLamports === 0n && usdcRaw === 0n) {
        throw new Error('Enter a SOL or USDC amount to deposit.')
      }

      const [rent, liveSessionSol, sessionAtaState, mainUsdcRaw] = await Promise.all([
        getRentRequirements(),
        getSolBalance(sessionWallet.address),
        ataExists(sessionWallet.address, toAddress(USDC_MINT)),
        usdcRaw > 0n ? getUsdcBalance(mainAddress) : Promise.resolve(0n),
      ])

      // Never leave a freshly created account below rent-exempt minimum
      if (liveSessionSol === 0n && solLamports > 0n && solLamports < rent.zeroDataRent) {
        const minSolStr = formatBaseUnits(rent.zeroDataRent, SOL_DECIMALS, 4)
        throw new Error(`First SOL deposit must be at least ${minSolStr} SOL (rent-exempt minimum).`)
      }

      if (usdcRaw > 0n && usdcRaw > mainUsdcRaw) {
        throw new Error('Insufficient USDC balance in your connected main wallet.')
      }

      const needCreateAta = !sessionAtaState.exists && (usdcRaw > 0n || solLamports > 0n)
      const state = (await import('../solana/client')).appClient.wallet.getState().connected
      if (!state?.signer) throw new Error('Connected main wallet cannot sign transactions.')

      const ixs = await buildFundSessionWalletIxs({
        mainSigner: state.signer,
        sessionAddress: sessionWallet.address,
        solLamports,
        usdcRaw,
        includeCreateSessionAta: needCreateAta,
      })

      const sig = await sendWithMainWallet(ixs)
      await loadBalances()
      return sig
    },
    [mainAddress, sessionWallet, clusterMismatch, loadBalances],
  )

  const sendUSDC = useCallback(
    async (to: string, amount: string): Promise<string> => {
      if (!sessionWallet) throw new Error('No session wallet')
      const trimmedTo = to.trim()
      if (!isAddress(trimmedTo)) {
        throw new Error('Invalid Solana recipient address')
      }
      const destAddr = toAddress(trimmedTo)
      const amountRaw = parseUsdcToRaw(amount)
      if (amountRaw <= 0n) throw new Error('Amount must be greater than 0')

      const [liveUsdcRaw, liveSolRaw, destAtaState, rent] = await Promise.all([
        getUsdcBalance(sessionWallet.address),
        getSolBalance(sessionWallet.address),
        ataExists(destAddr, toAddress(USDC_MINT)),
        getRentRequirements(),
      ])

      if (amountRaw > liveUsdcRaw) {
        throw new Error('Insufficient USDC balance in your Sol Calls Wallet.')
      }

      const requiredSol =
        TX_BASE_FEE_LAMPORTS +
        PRIORITY_BUFFER_LAMPORTS +
        (destAtaState.exists ? 0n : rent.ataRent)

      if (liveSolRaw < requiredSol + rent.zeroDataRent) {
        const neededDisplay = formatBaseUnits(requiredSol, SOL_DECIMALS, 4)
        throw new Error(
          destAtaState.exists
            ? `Not enough SOL for network fee (~${neededDisplay} SOL needed).`
            : `Destination has no USDC account yet — session wallet needs ~${neededDisplay} SOL to create it.`,
        )
      }

      const ixs = await buildSendUsdcIxs({
        senderSigner: sessionWallet.signer,
        destination: destAddr,
        usdcRaw: amountRaw,
        includeCreateDestAta: !destAtaState.exists,
      })

      const sig = await sendAndConfirm(sessionWallet.signer, ixs)
      await loadBalances()
      return sig
    },
    [sessionWallet, loadBalances],
  )

  const sendSOL = useCallback(
    async (to: string, amountOrAll: string): Promise<string> => {
      if (!sessionWallet) throw new Error('No session wallet')
      const trimmedTo = to.trim()
      if (!isAddress(trimmedTo)) throw new Error('Invalid Solana recipient address')
      const destAddr = toAddress(trimmedTo)

      const [liveSolRaw, rent] = await Promise.all([
        getSolBalance(sessionWallet.address),
        getRentRequirements(),
      ])
      const feeBudget = TX_BASE_FEE_LAMPORTS
      const isSweepAll = amountOrAll.trim().toUpperCase() === 'ALL'

      let sendLamports: bigint
      if (isSweepAll) {
        if (liveSolRaw <= feeBudget) throw new Error('Insufficient SOL to cover withdrawal fee.')
        sendLamports = liveSolRaw - feeBudget
      } else {
        sendLamports = BigInt(solToLamports(sol(amountOrAll.trim())))
        if (sendLamports <= 0n) throw new Error('Amount must be greater than 0')
        const remaining = liveSolRaw - sendLamports - feeBudget
        if (remaining < 0n) {
          throw new Error('Insufficient SOL balance for transfer + fee.')
        }
        if (remaining > 0n && remaining < rent.zeroDataRent) {
          const minKeep = formatBaseUnits(rent.zeroDataRent, SOL_DECIMALS, 4)
          throw new Error(
            `Must either leave at least ${minKeep} SOL (rent-exempt) or withdraw ALL.`,
          )
        }
      }

      const ix = buildSendSolIx({
        senderSigner: sessionWallet.signer,
        destination: destAddr,
        lamportsAmount: sendLamports,
      })

      const sig = await sendAndConfirm(sessionWallet.signer, [ix])
      await loadBalances()
      return sig
    },
    [sessionWallet, loadBalances],
  )

  const needsSol = !!sessionWallet && rawSolBalance < minBetSolLamports

  return (
    <SessionWalletContext.Provider
      value={{
        sessionWallet,
        hasSessionWallet: !!sessionWallet,
        isCreating,
        usdcBalance,
        rawUsdcBalance,
        solBalance,
        rawSolBalance,
        usdcAtaExists,
        needsSol,
        minBetSolLamports,
        zeroDataRentLamports,
        ataRentLamports,
        isLoadingBalances,
        createSessionWallet,
        clearSessionWallet,
        loadBalances,
        ensureUsdcAta,
        fundSessionWallet,
        sendUSDC,
        sendSOL,
      }}
    >
      {children}
    </SessionWalletContext.Provider>
  )
}

export function useSessionWallet() {
  const ctx = useContext(SessionWalletContext)
  if (!ctx) throw new Error('useSessionWallet must be used within SessionWalletProvider')
  return ctx
}
