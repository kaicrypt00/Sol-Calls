import { useState, useRef, useEffect, useCallback } from 'react'
import { type Signature } from '@solana/kit'
import { useMainWallet } from '../hooks/useMainWallet'
import { useSessionWallet } from '../contexts/SessionWalletContext'
import { useProfile } from '../contexts/ProfileContext'
import { useToast } from '../contexts/ToastContext'
import {
  buildMintProfileIx,
  formatSolanaError,
  getProfile,
  sendAndConfirm,
} from '../solana'
import { getClusterLabel, getExplorerTxUrl } from '../config'
import { invokeSolSync, signSessionSync, invalidateClientCaches } from '../lib/solSync'
import { imageToDataUrl } from '../utils/format'
import SolLogo from './SolLogo'
import {
  IconBolt,
  IconCheck,
  IconCopy,
  IconExternalLink,
  IconRefund,
  IconSparkle,
  IconWallet,
  IconXMark,
} from './Icons'

// Profile PDA (~300 bytes rent ~0.003 SOL) + tx fee buffer
const MIN_MINT_SOL_LAMPORTS = 3_500_000n

export default function MintProfileModal() {
  const { address, isConnected } = useMainWallet()
  const { sessionWallet, rawSolBalance, solBalance, loadBalances, fundSessionWallet } = useSessionWallet()
  const { showMintModal, refreshProfile, updateProfileData, setShowMintModal } = useProfile()
  const { showPending, showConfirmed, showFailed } = useToast()

  const [name, setName] = useState('')
  const [bio, setBio] = useState('')
  const [xUsername, setXUsername] = useState('')
  const [pfpFile, setPfpFile] = useState<File | null>(null)
  const [pfpPreview, setPfpPreview] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [fundingSol, setFundingSol] = useState(false)
  const [refreshingBal, setRefreshingBal] = useState(false)
  const [copiedAddr, setCopiedAddr] = useState(false)
  const [step, setStep] = useState<'form' | 'success'>('form')
  const [txSig, setTxSig] = useState('')
  const [confirmedMintSig, setConfirmedMintSig] = useState<Signature | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const needsSolForMint = rawSolBalance < MIN_MINT_SOL_LAMPORTS

  // Reset form & success state when modal closes or session wallet changes
  useEffect(() => {
    if (!showMintModal) {
      setName('')
      setBio('')
      setXUsername('')
      setPfpFile(null)
      setPfpPreview(prev => { if (prev) URL.revokeObjectURL(prev); return null })
      setTxSig('')
      setConfirmedMintSig(null)
      setStep('form')
      setSubmitting(false)
      setFundingSol(false)
      setRefreshingBal(false)
      setCopiedAddr(false)
    }
  }, [showMintModal, sessionWallet?.address])

  // Auto-close after 2.4 seconds on success and sync profile from DB cleanly
  useEffect(() => {
    if (step === 'success') {
      const t = setTimeout(() => {
        setShowMintModal(false)
        refreshProfile(sessionWallet ?? undefined).catch(() => {})
      }, 2400)
      return () => clearTimeout(t)
    }
  }, [step, setShowMintModal, refreshProfile, sessionWallet])

  // Poll session wallet balance every 4s while modal is open so SOL funding reflects immediately
  const refreshBalance = useCallback(async () => {
    if (!sessionWallet) return
    await loadBalances().catch(() => {})
  }, [sessionWallet, loadBalances])

  useEffect(() => {
    if (!sessionWallet || !showMintModal) return
    refreshBalance()
    const interval = setInterval(refreshBalance, 4_000)
    return () => clearInterval(interval)
  }, [sessionWallet, showMintModal, refreshBalance])

  if (!showMintModal) return null

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    if (!f) return
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(f.type)) {
      showFailed('Only JPEG, PNG, or WebP images allowed')
      e.target.value = ''
      return
    }
    if (f.size > 1.5 * 1024 * 1024) {
      showFailed('Image must be under 1.5MB')
      e.target.value = ''
      return
    }
    setPfpFile(f)
    setPfpPreview(prev => {
      if (prev) URL.revokeObjectURL(prev)
      return URL.createObjectURL(f)
    })
  }

  const handleQuickFundSol = async () => {
    if (!sessionWallet || !isConnected || fundingSol) return
    setFundingSol(true)
    showPending('Depositing 0.02 SOL to Sol Calls wallet...')
    try {
      const sig = await fundSessionWallet({ solAmount: '0.02', usdcAmount: '0' })
      showConfirmed(sig, 'Funded 0.02 SOL ✓')
      await loadBalances()
    } catch (e) {
      showFailed(formatSolanaError(e))
    } finally {
      setFundingSol(false)
    }
  }

  const handleCopyAddress = async () => {
    if (!sessionWallet?.address) return
    try {
      await navigator.clipboard?.writeText(sessionWallet.address)
      setCopiedAddr(true)
      setTimeout(() => setCopiedAddr(false), 1800)
    } catch {
      showFailed('Could not copy wallet address')
    }
  }

  const handleManualRefresh = async () => {
    if (refreshingBal) return
    setRefreshingBal(true)
    try {
      await refreshBalance()
    } finally {
      setRefreshingBal(false)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!sessionWallet || !address) return
    if (!name.trim()) { showFailed('Display name is required'); return }
    if (new TextEncoder().encode(name.trim()).length > 32) {
      showFailed('Display name must be 32 bytes or less')
      return
    }
    if (new TextEncoder().encode(bio.trim()).length > 160) {
      showFailed('Bio must be 160 bytes or less')
      return
    }
    const cleanX = xUsername.replace(/^@+/, '').replace(/[^a-zA-Z0-9_]/g, '').trim().slice(0, 15)
    if (!cleanX) { showFailed('X username is required'); return }

    if (rawSolBalance < MIN_MINT_SOL_LAMPORTS) {
      showFailed(`Your Sol Calls wallet needs at least 0.0035 SOL for network fees. Fund: ${sessionWallet.address.slice(0, 10)}...`)
      return
    }

    setSubmitting(true)
    showPending('Minting profile on Solana...')

    try {
      const walletAddr = sessionWallet.address

      // Check if profile already exists on-chain (e.g. TX succeeded but sync was interrupted)
      const existing = await getProfile(walletAddr).catch(() => null)
      if (existing) {
        showPending('Profile already on-chain — syncing…')
        if (confirmedMintSig) {
          let retryPfpUrl = ''
          if (pfpFile) {
            retryPfpUrl = await imageToDataUrl(pfpFile).catch(() => '')
          }
          const signature = await signSessionSync(sessionWallet.signer, walletAddr, 'mint_profile', confirmedMintSig)
          await invokeSolSync({
            action: 'mint_profile',
            txHash: confirmedMintSig,
            walletAddress: walletAddr,
            pfpUrl: retryPfpUrl,
            signature,
          }).catch(() => {})
        } else {
          await invokeSolSync({
            action: 'sync_profile_from_chain',
            walletAddress: walletAddr,
          }).catch(() => {})
        }
        invalidateClientCaches(walletAddr)
        setStep('success')
        await refreshProfile(sessionWallet)
        return
      }

      // Process avatar if provided (client-side data URL)
      let pfpUrl = ''
      if (pfpFile) {
        try {
          pfpUrl = await imageToDataUrl(pfpFile)
        } catch {
          showFailed('Could not process selected image. Try JPEG, PNG, or WebP.')
          setSubmitting(false)
          return
        }
      }

      const ix = await buildMintProfileIx({
        authoritySigner: sessionWallet.signer,
        name: name.trim().slice(0, 32),
        bio: bio.trim().slice(0, 160),
        xUsername: cleanX,
      })

      const sig = await sendAndConfirm(sessionWallet.signer, [ix])
      setTxSig(sig)
      setConfirmedMintSig(sig)
      showConfirmed(sig, 'Profile minted!')

      const cleanName = name.trim().slice(0, 32)
      const cleanBio = bio.trim().slice(0, 160)
      updateProfileData({
        wallet_address: walletAddr,
        name: cleanName,
        bio: cleanBio,
        pfp_url: pfpUrl,
        x_username: cleanX,
        minted_at: new Date().toISOString(),
      })

      const signature = await signSessionSync(sessionWallet.signer, walletAddr, 'mint_profile', sig)
      const [syncResult] = await Promise.allSettled([
        invokeSolSync({
          action: 'mint_profile',
          txHash: sig,
          walletAddress: walletAddr,
          pfpUrl,
          signature,
        }),
        loadBalances(),
      ])
      if (syncResult.status === 'rejected') {
        console.warn('mint_profile sol-sync failed:', syncResult.reason)
      }
      invalidateClientCaches(walletAddr)

      setStep('success')
      setSubmitting(false)
    } catch (err) {
      showFailed(formatSolanaError(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 9998,
      background: 'rgba(0,0,0,0.92)', backdropFilter: 'blur(20px)',
      overflowY: 'auto', padding: '72px 20px 40px',
    }}>
      <div className="card" style={{ width: '100%', maxWidth: 440, padding: 28, position: 'relative', zIndex: 1, margin: '0 auto' }}>
        {/* Close button */}
        <button
          onClick={() => { if (!submitting) setShowMintModal(false) }}
          disabled={submitting}
          style={{
            position: 'absolute', top: 14, right: 14,
            background: 'none', border: 'none', cursor: submitting ? 'not-allowed' : 'pointer',
            opacity: submitting ? 0.4 : 1,
            color: 'var(--text-secondary)', fontSize: 20, lineHeight: 1,
            width: 32, height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center',
            borderRadius: 8, transition: 'color 150ms ease',
          }}
          onMouseEnter={e => { e.currentTarget.style.color = 'var(--text-primary)' }}
          onMouseLeave={e => { e.currentTarget.style.color = 'var(--text-secondary)' }}
          aria-label="Close"
        >
          <IconXMark size={18} />
        </button>

        {step === 'success' ? (
          <div style={{ textAlign: 'center', padding: '20px 0', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
            <div style={{ width: 56, height: 56, borderRadius: '50%', background: 'rgba(20,241,149,0.14)', border: '1px solid rgba(20,241,149,0.35)', color: 'var(--yes-color)', display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 14 }}>
              <IconCheck size={26} />
            </div>
            <div style={{ fontSize: 20, fontWeight: 700, marginBottom: 8 }}>Profile Created!</div>
            <div style={{ color: 'var(--text-secondary)', fontSize: 14 }}>Welcome to Sol Calls, {name}. Enter the arena.</div>
            {txSig && (
              <a href={getExplorerTxUrl(txSig)} target="_blank" rel="noopener noreferrer"
                style={{ fontSize: 12, color: 'var(--accent-bright)', display: 'inline-flex', alignItems: 'center', gap: 4, marginTop: 10, textDecoration: 'none' }}>
                View on Solana Explorer <IconExternalLink size={12} />
              </a>
            )}
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 12 }}>Auto-closing in 3 seconds…</div>
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, marginBottom: 16 }}>
              <SolLogo size={36} />
              <h2 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>Create Your Profile</h2>
              <p style={{ fontSize: 13, color: 'var(--text-secondary)', textAlign: 'center', margin: 0 }}>
                One on-chain profile per wallet. Network fee only.
              </p>
            </div>

            <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {/* Avatar */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                <button type="button" onClick={() => fileRef.current?.click()}
                  style={{
                    width: 64, height: 64, borderRadius: '50%', background: 'var(--bg-glass)',
                    border: '2px dashed var(--border-default)', overflow: 'hidden', flexShrink: 0,
                    display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent-bright)',
                  }}>
                  {pfpPreview
                    ? <img src={pfpPreview} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    : <IconSparkle size={22} />
                  }
                </button>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 2 }}>Profile Picture</div>
                  <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Optional · JPEG or PNG</div>
                </div>
                <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={handleFile} style={{ display: 'none' }} />
              </div>

              <div>
                <label style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6, display: 'block' }}>
                  Display Name * <span style={{ color: 'var(--text-tertiary)' }}>({name.length}/32)</span>
                </label>
                <input
                  value={name} onChange={e => setName(e.target.value.slice(0, 32))}
                  placeholder="Your name" maxLength={32} required
                />
              </div>

              <div>
                <label style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6, display: 'block' }}>
                  Bio <span style={{ color: 'var(--text-tertiary)' }}>({bio.length}/160)</span>
                </label>
                <textarea
                  value={bio} onChange={e => setBio(e.target.value.slice(0, 160))}
                  placeholder="Short bio (optional)" maxLength={160} rows={2}
                  style={{ resize: 'none' }}
                />
              </div>

              <div>
                <label style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6, display: 'block' }}>X Username *</label>
                <div style={{ position: 'relative' }}>
                  <span style={{ position: 'absolute', left: 14, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-secondary)', fontSize: 14 }}>@</span>
                  <input
                    value={xUsername} onChange={e => setXUsername(e.target.value.replace(/^@+/, '').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 15))}
                    placeholder="username" maxLength={15} required
                    style={{ paddingLeft: 28 }}
                  />
                </div>
              </div>

              {/* Session wallet SOL balance / funding notice */}
              {sessionWallet && (
                <div className={needsSolForMint ? 'mint-fund-card' : 'mint-fund-card mint-fund-card-ready'}>
                  {needsSolForMint ? (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{
                          width: 26, height: 26, borderRadius: 7,
                          background: 'rgba(153, 69, 255, 0.2)',
                          border: '1px solid rgba(153, 69, 255, 0.38)',
                          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                          flexShrink: 0,
                        }}>
                          <IconWallet size={13} color="#C4B5FD" />
                        </span>
                        <span style={{ fontSize: 13, fontWeight: 700, color: '#FFFFFF', letterSpacing: '-0.01em' }}>
                          Fund your Sol Calls wallet with SOL
                        </span>
                      </div>

                      <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                        Send ~0.02 SOL to your Sol Calls wallet on {getClusterLabel()} to cover minting and network fees:
                      </div>

                      <div className="mint-fund-addr-row">
                        <span
                          className="font-mono"
                          style={{
                            flex: 1, minWidth: 0, fontSize: 11.5, wordBreak: 'break-all',
                            color: 'var(--text-primary)', userSelect: 'all', lineHeight: 1.4,
                          }}
                        >
                          {sessionWallet.address}
                        </span>
                        <button
                          type="button"
                          onClick={handleCopyAddress}
                          className="mint-copy-btn"
                          title="Copy Sol Calls wallet address"
                          aria-label="Copy wallet address"
                        >
                          {copiedAddr ? <IconCheck size={13} color="#14F195" /> : <IconCopy size={13} />}
                          <span>{copiedAddr ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>

                      <div style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                        paddingTop: 8, borderTop: '1px solid rgba(255, 255, 255, 0.06)', fontSize: 12,
                      }}>
                        <span style={{ color: 'var(--text-tertiary)' }}>Current SOL balance</span>
                        <span className="font-mono tabular-nums" style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                          {solBalance} SOL
                        </span>
                      </div>

                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        {isConnected && (
                          <button
                            type="button"
                            onClick={handleQuickFundSol}
                            disabled={fundingSol}
                            className="mint-deposit-btn"
                          >
                            <IconBolt size={13} />
                            <span>{fundingSol ? 'Funding...' : 'Deposit 0.02 SOL'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={handleManualRefresh}
                          disabled={refreshingBal}
                          className="mint-refresh-btn"
                        >
                          <IconRefund size={13} />
                          <span>{refreshingBal ? 'Refreshing...' : 'Refresh Balance'}</span>
                        </button>
                      </div>
                    </>
                  ) : (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5 }}>
                      <span style={{ color: 'var(--text-secondary)', display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                        <IconCheck size={14} color="#14F195" />
                        Sol Calls wallet balance
                      </span>
                      <span className="font-mono tabular-nums" style={{ fontWeight: 700, color: 'var(--sol-green)' }}>
                        {solBalance} SOL
                      </span>
                    </div>
                  )}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || !name.trim() || !xUsername.trim() || needsSolForMint}
                className="mint-profile-btn"
              >
                <IconSparkle size={16} style={{ position: 'relative', zIndex: 1 }} />
                <span style={{ position: 'relative', zIndex: 1 }}>
                  {submitting ? 'Minting Profile…' : 'Mint Profile'}
                </span>
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  )
}
