import {
  createContext, useContext, useState, useEffect, useCallback, useRef, ReactNode
} from 'react'
import { useMainWallet } from '../hooks/useMainWallet'
import { type SessionWallet, useSessionWallet } from './SessionWalletContext'
import { getProfile } from '../solana'
import { EVENT_SESSION_WALLET_READY, SESSION_WALLET_PREFIX } from '../constants'
import { supabase, type DbProfile } from '../lib/supabase'
import { invokeSolSync } from '../lib/solSync'
import { useDataPrefetch } from './DataPrefetchContext'

interface ProfileContextValue {
  profile: DbProfile | null
  profileLoading: boolean
  showMintModal: boolean
  navState: 1 | 2 | 3
  appInitialized: boolean
  refreshProfile: (walletOverride?: SessionWallet) => Promise<DbProfile | null>
  updateProfileData: (patch: Partial<DbProfile>) => void
  setShowMintModal: (v: boolean) => void
}

const ProfileContext = createContext<ProfileContextValue | null>(null)

const PROFILE_CACHE_KEY = 'sol_profile_'

export function ProfileProvider({ children }: { children: ReactNode }) {
  const { address, isConnected, isConnecting, isReconnecting, status } = useMainWallet()
  const { sessionWallet, hasSessionWallet } = useSessionWallet()
  const dataPrefetch = useDataPrefetch()
  const dataReady = dataPrefetch?.dataReady ?? false

  const [profile, setProfile] = useState<DbProfile | null>(null)
  const [profileLoading, setProfileLoading] = useState(false)
  const [profileFetched, setProfileFetched] = useState(false)
  const [showMintModal, setShowMintModal] = useState(false)
  const [appInitialized, setAppInitialized] = useState(false)
  const [minTimePassed, setMinTimePassed] = useState(false)
  const activeSessionAddrRef = useRef<string | null>(null)
  const prevMainAddressRef = useRef<string | undefined>(address)

  // Keep active session address ref synced (Base58 is case-sensitive on Solana)
  useEffect(() => {
    activeSessionAddrRef.current = sessionWallet?.address ?? null
  }, [sessionWallet])

  // Immediately clear profile on main wallet switch/disconnect before next render settles
  useEffect(() => {
    if (prevMainAddressRef.current !== address) {
      prevMainAddressRef.current = address
      setProfile(null)
      setShowMintModal(false)
      setProfileFetched(false)
    }
  }, [address])

  // Minimum loader duration (1300ms) to ensure smooth brand presentation and data hydration
  useEffect(() => {
    const t = setTimeout(() => setMinTimePassed(true), 1300)
    return () => clearTimeout(t)
  }, [])

  // navState: 1 = not connected, 2 = connected+session but no profile, 3 = fully onboarded
  let navState: 1 | 2 | 3 = 1
  if (isConnected && hasSessionWallet && profile) navState = 3
  else if (isConnected && hasSessionWallet) navState = 2
  else navState = 1

  const refreshProfile = useCallback(async (walletOverride?: SessionWallet): Promise<DbProfile | null> => {
    const targetWallet = walletOverride ?? sessionWallet
    if (!targetWallet?.address) {
      setProfile(null)
      setProfileFetched(true)
      return null
    }
    const walletAddr = targetWallet.address
    activeSessionAddrRef.current = walletAddr
    const cacheKey = PROFILE_CACHE_KEY + walletAddr

    setProfileLoading(true)

    // 1. Instant load from localStorage cache (< 5ms)
    let resolved: DbProfile | null = null
    try {
      const cached = localStorage.getItem(cacheKey)
      if (cached) {
        resolved = JSON.parse(cached) as DbProfile
        setProfile(resolved)
        setProfileFetched(true)
      }
    } catch { /* ignore */ }

    try {
      // Check on-chain Profile PDA first
      const onChainProfile = await getProfile(walletAddr).catch(() => null)

      if (activeSessionAddrRef.current !== walletAddr) return null

      if (!onChainProfile) {
        setProfile(null)
        try { localStorage.removeItem(cacheKey) } catch { /* ignore */ }
        return null
      }

      // Fetch from Supabase (if configured)
      const { data } = await supabase
        .from('profiles')
        .select('*')
        .eq('wallet_address', walletAddr)
        .maybeSingle()

      if (activeSessionAddrRef.current !== walletAddr) return null

      if (data) {
        const remoteRow = data as DbProfile
        resolved = {
          ...remoteRow,
          pfp_url: remoteRow.pfp_url || resolved?.pfp_url || '',
        }
        setProfile(resolved)
        try { localStorage.setItem(cacheKey, JSON.stringify(resolved)) } catch { /* ignore */ }
        setShowMintModal(false)

        // Quietly reconcile interrupted on-chain profile updates (name / bio / x_username)
        if (
          onChainProfile.name &&
          (onChainProfile.name !== resolved?.name ||
            (onChainProfile.bio ?? '') !== (resolved?.bio ?? '') ||
            (onChainProfile.xUsername ?? '') !== (resolved?.x_username ?? ''))
        ) {
          invokeSolSync<{ ok: boolean; profile?: DbProfile }>({
            action: 'sync_profile_from_chain',
            walletAddress: walletAddr,
          }).then((syncRes) => {
            if (activeSessionAddrRef.current !== walletAddr || !syncRes?.profile) return
            const merged = {
              ...syncRes.profile,
              pfp_url: syncRes.profile.pfp_url || resolved?.pfp_url || '',
            }
            setProfile(merged)
            try { localStorage.setItem(cacheKey, JSON.stringify(merged)) } catch { /* ignore */ }
          }).catch(() => {})
        }

        return resolved
      } else {
        // Fallback: profile exists on-chain — preserve any cached local PFP instead of wiping with empty on-chain pfpHash
        const row: DbProfile = {
          wallet_address: walletAddr,
          name: onChainProfile.name || '',
          bio: onChainProfile.bio || '',
          pfp_url: onChainProfile.pfpHash || resolved?.pfp_url || '',
          x_username: onChainProfile.xUsername || '',
          minted_at: new Date(Number(onChainProfile.mintedAt) * 1000).toISOString(),
        }
        invokeSolSync({ action: 'sync_profile_from_chain', walletAddress: walletAddr }).catch(() => {})

        if (activeSessionAddrRef.current !== walletAddr) return null
        resolved = row
        setProfile(row)
        try { localStorage.setItem(cacheKey, JSON.stringify(row)) } catch { /* ignore */ }
        setShowMintModal(false)
        return row
      }
    } catch {
      if (!localStorage.getItem(cacheKey)) {
        setProfile(null)
        return null
      }
      return resolved
    } finally {
      if (activeSessionAddrRef.current === walletAddr) {
        setProfileLoading(false)
        setProfileFetched(true)
      }
    }
  }, [sessionWallet])

  // Run profile check on session wallet ready
  useEffect(() => {
    const handler = () => { refreshProfile().catch(() => {}) }
    window.addEventListener(EVENT_SESSION_WALLET_READY, handler)
    return () => window.removeEventListener(EVENT_SESSION_WALLET_READY, handler)
  }, [refreshProfile])

  // Check if account has stored session in localStorage
  const hasStoredSession = address
    ? !!localStorage.getItem(`${SESSION_WALLET_PREFIX}${address}`)
    : false

  // Trigger profile loading when sessionWallet is ready or account changes
  useEffect(() => {
    if (sessionWallet) {
      refreshProfile().catch(() => {})
    } else if (isConnected && !hasStoredSession) {
      setProfile(null)
      setProfileFetched(true)
    } else if (!isConnected && !isConnecting && !isReconnecting) {
      setProfile(null)
      setProfileFetched(true)
    }
  }, [sessionWallet, isConnected, isConnecting, isReconnecting, hasStoredSession, refreshProfile])

  // Gate app initialization until min duration + data + wallet/profile state all resolved
  useEffect(() => {
    if (appInitialized) return
    if (!minTimePassed) return
    if (!dataReady) return

    if (status === 'reconnecting' || status === 'connecting' || status === 'pending') return

    if (!isConnected) {
      setAppInitialized(true)
      return
    }

    if (isConnected) {
      if (hasStoredSession && !sessionWallet) return
      if (profileLoading || !profileFetched) return
      setAppInitialized(true)
    }
  }, [appInitialized, minTimePassed, dataReady, status, isConnected, hasStoredSession, sessionWallet, profileLoading, profileFetched])

  // Safety net: after 8s unblock no matter what so app never gets stuck
  useEffect(() => {
    const t = setTimeout(() => setAppInitialized(true), 8000)
    return () => clearTimeout(t)
  }, [])

  // Reset on disconnect
  useEffect(() => {
    if (!address) {
      setProfile(null)
      setShowMintModal(false)
    }
  }, [address])

  const updateProfileData = useCallback((patch: Partial<DbProfile>) => {
    setProfile(prev => {
      const base: DbProfile | null = prev
        ? prev
        : patch.wallet_address
          ? {
              wallet_address: patch.wallet_address,
              name: patch.name ?? '',
              bio: patch.bio ?? '',
              pfp_url: patch.pfp_url ?? '',
              x_username: patch.x_username ?? '',
              minted_at: patch.minted_at ?? new Date().toISOString(),
            }
          : null
      if (!base) return prev
      const updated = { ...base, ...patch }
      const cacheAddr = updated.wallet_address || sessionWallet?.address
      if (cacheAddr) {
        try {
          localStorage.setItem(PROFILE_CACHE_KEY + cacheAddr, JSON.stringify(updated))
        } catch { /* ignore */ }
      }
      return updated
    })
  }, [sessionWallet])

  return (
    <ProfileContext.Provider value={{
      profile,
      profileLoading,
      showMintModal,
      navState,
      appInitialized,
      refreshProfile,
      updateProfileData,
      setShowMintModal,
    }}>
      {children}
    </ProfileContext.Provider>
  )
}

export function useProfile() {
  const ctx = useContext(ProfileContext)
  if (!ctx) throw new Error('useProfile must be used within ProfileProvider')
  return ctx
}
