import { useState, useRef, useEffect, useCallback } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import { isAddress } from '@solana/kit'
import { useMainWallet } from '../hooks/useMainWallet'
import { useSessionWallet } from '../contexts/SessionWalletContext'
import { useProfile } from '../contexts/ProfileContext'
import { useToast } from '../contexts/ToastContext'
import { supabase, type DbWalletTransaction } from '../lib/supabase'
import { invokeSolSync, signSessionSync } from '../lib/solSync'
import { formatSolanaError, parseUsdcToRaw } from '../solana'
import { EVENT_BET_PLACED } from '../constants'
import { getClusterLabel } from '../config'
import { timeAgo, validatePositiveUSDCAmount, safeImageUrl } from '../utils/format'
import SolLogo from './SolLogo'
import WalletConnectButton from './WalletConnectButton'
import {
  IconAlertTriangle,
  IconArrowRight,
  IconBolt,
  IconCheck,
  IconCopy,
  IconMenu,
  IconRefund,
  IconShield,
  IconTarget,
  IconTrophy,
  IconWallet,
  IconXMark,
} from './Icons'

function TxTypeBadge({ type }: { type: string }) {
  switch (type) {
    case 'bet':
      return <IconTarget size={12} color="var(--accent-bright)" />
    case 'claim':
      return <IconTrophy size={12} color="var(--yes-color)" />
    case 'refund':
      return <IconRefund size={12} color="var(--text-secondary)" />
    case 'deposit':
    case 'withdrawal':
      return <IconArrowRight size={12} color="var(--accent-bright)" />
    case 'profile_creation':
      return <IconShield size={12} color="var(--accent-bright)" />
    case 'faucet':
      return <IconBolt size={12} color="var(--yes-color)" />
    default:
      return <IconWallet size={12} color="var(--text-secondary)" />
  }
}

function truncateAddress(addr: string) {
  if (!addr) return ''
  return addr.slice(0, 6) + '...' + addr.slice(-4)
}

/* ─── Session Wallet Dropdown ──────────────────────────────────────────── */
function SessionWalletDropdown() {
  const {
    sessionWallet,
    usdcBalance,
    rawUsdcBalance,
    solBalance,
    rawSolBalance,
    needsSol,
    loadBalances,
    fundSessionWallet,
    sendUSDC,
    sendSOL,
  } = useSessionWallet()
  const { isConnected } = useMainWallet()
  const { showPending, showConfirmed, showFailed } = useToast()

  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [activePanel, setActivePanel] = useState<'none' | 'send' | 'deposit'>('none')

  // Send panel state
  const [sendAsset, setSendAsset] = useState<'USDC' | 'SOL'>('USDC')
  const [sendTo, setSendTo] = useState('')
  const [sendAmount, setSendAmount] = useState('')
  const [sendError, setSendError] = useState('')
  const [sending, setSending] = useState(false)

  // Deposit panel state (1-tx SOL + USDC from connected main wallet)
  const [depSolAmount, setDepSolAmount] = useState('0.02')
  const [depUsdcAmount, setDepUsdcAmount] = useState('10')
  const [depError, setDepError] = useState('')
  const [depositing, setDepositing] = useState(false)

  const [refreshing, setRefreshing] = useState(false)
  const [txHistory, setTxHistory] = useState<DbWalletTransaction[]>([])

  const dropRef = useRef<HTMLDivElement>(null)

  const loadRecentTxs = useCallback(async () => {
    if (!sessionWallet) return
    const { data } = await supabase
      .from('wallet_transactions')
      .select('*')
      .eq('wallet_address', sessionWallet.address)
      .order('created_at', { ascending: false })
      .limit(30)
    if (data) setTxHistory(data as DbWalletTransaction[])
  }, [sessionWallet])

  // Click outside to close
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (dropRef.current && !dropRef.current.contains(e.target as Node)) {
        setOpen(false)
        setActivePanel('none')
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [])

  // Load balances and recent txs on open
  useEffect(() => {
    if (open && sessionWallet) {
      loadBalances()
      loadRecentTxs()
    }
  }, [open, sessionWallet, loadBalances, loadRecentTxs])

  // Auto-refresh: load on mount/connect, on bets placed, and background interval every 15s
  useEffect(() => {
    if (!sessionWallet) return
    loadBalances()
    const onBet = () => { loadBalances(); loadRecentTxs() }
    window.addEventListener(EVENT_BET_PLACED, onBet)
    const interval = setInterval(() => {
      loadBalances()
    }, 15000)
    return () => {
      window.removeEventListener(EVENT_BET_PLACED, onBet)
      clearInterval(interval)
    }
  }, [sessionWallet, loadBalances, loadRecentTxs])

  const handleRefresh = async () => {
    if (refreshing || !sessionWallet) return
    setRefreshing(true)
    try {
      await Promise.all([loadBalances(), loadRecentTxs()])
    } finally {
      setRefreshing(false)
    }
  }

  const copyAddress = () => {
    if (!sessionWallet) return
    navigator.clipboard.writeText(sessionWallet.address)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const handleDeposit = async (e: React.FormEvent) => {
    e.preventDefault()
    setDepError('')
    if (!isConnected) {
      setDepError('Connect your Solana wallet first.')
      return
    }
    const solNum = Number(depSolAmount.trim() || '0')
    const usdcNum = Number(depUsdcAmount.trim() || '0')
    if (Number.isNaN(solNum) || solNum < 0 || Number.isNaN(usdcNum) || usdcNum < 0) {
      setDepError('Enter valid positive amounts.')
      return
    }
    if (solNum === 0 && usdcNum === 0) {
      setDepError('Enter SOL or USDC amount to deposit.')
      return
    }

    setDepositing(true)
    showPending(`Funding Sol Calls wallet...`)
    try {
      const sig = await fundSessionWallet({
        solAmount: depSolAmount.trim() || '0',
        usdcAmount: depUsdcAmount.trim() || '0',
      })
      showConfirmed(sig, 'Sol Calls Wallet funded ✓')
      if (sessionWallet && usdcNum > 0) {
        signSessionSync(sessionWallet.signer, sessionWallet.address, 'deposit', sig)
          .then((signature) => invokeSolSync({ action: 'deposit', txHash: sig, signature }))
          .then(() => loadRecentTxs())
          .catch(() => {})
      }
      setActivePanel('none')
      await loadBalances()
    } catch (err) {
      const msg = formatSolanaError(err)
      showFailed(msg)
      setDepError(msg)
    } finally {
      setDepositing(false)
    }
  }

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault()
    setSendError('')
    const trimmedTo = sendTo.trim()
    if (!trimmedTo || !isAddress(trimmedTo)) {
      setSendError('Invalid Solana address')
      return
    }

    if (sendAsset === 'USDC') {
      const amtErr = validatePositiveUSDCAmount(sendAmount)
      if (amtErr) {
        setSendError(amtErr)
        return
      }
      const trimmedAmt = sendAmount.trim()
      if (parseUsdcToRaw(trimmedAmt) > rawUsdcBalance) {
        setSendError('Amount exceeds your USDC balance')
        return
      }
      setSending(true)
      showPending(`Sending ${trimmedAmt} USDC...`)
      try {
        const txSig = await sendUSDC(trimmedTo, trimmedAmt)
        showConfirmed(txSig, `Sent ${trimmedAmt} USDC ✓`)

        if (sessionWallet) {
          signSessionSync(sessionWallet.signer, sessionWallet.address, 'withdraw', txSig)
            .then((signature) => invokeSolSync({ action: 'withdraw', txHash: txSig, signature }))
            .then(() => loadRecentTxs())
            .catch(() => {})
        }

        setSendTo('')
        setSendAmount('')
        setActivePanel('none')
        await loadBalances()
      } catch (err) {
        const msg = formatSolanaError(err)
        showFailed(msg)
        setSendError(msg)
      } finally {
        setSending(false)
      }
    } else {
      const trimmedSol = sendAmount.trim()
      const solVal = Number(trimmedSol)
      if (!trimmedSol || !Number.isFinite(solVal) || solVal <= 0) {
        setSendError('Enter a valid SOL amount')
        return
      }
      if (rawSolBalance === 0n) {
        setSendError('No SOL balance to withdraw')
        return
      }
      setSending(true)
      showPending(`Sending ${trimmedSol} SOL...`)
      try {
        const txSig = await sendSOL(trimmedTo, trimmedSol)
        showConfirmed(txSig, `Sent ${trimmedSol} SOL ✓`)
        setSendTo('')
        setSendAmount('')
        setActivePanel('none')
        await loadBalances()
      } catch (err) {
        const msg = formatSolanaError(err)
        showFailed(msg)
        setSendError(msg)
      } finally {
        setSending(false)
      }
    }
  }

  if (!sessionWallet) return null

  return (
    <div style={{ position: 'relative' }} ref={dropRef}>
      {/* ── Navbar trigger pill ── */}
      <button
        onClick={() => { setOpen(v => !v); if (open) setActivePanel('none') }}
        style={{
          display: 'flex', alignItems: 'center', gap: 6,
          background: open ? 'rgba(153,69,255,0.16)' : 'rgba(18,18,18,0.92)',
          border: `1px solid ${open ? 'rgba(153,69,255,0.75)' : 'rgba(153,69,255,0.45)'}`,
          borderRadius: 10, padding: '6px 11px', minHeight: 40, cursor: 'pointer',
          color: 'var(--text-primary)', fontSize: 13,
          fontWeight: 500, transition: 'all 0.2s ease',
          backdropFilter: 'blur(12px)',
          boxShadow: open
            ? '0 0 22px rgba(153,69,255,0.46), 0 0 8px rgba(3,225,255,0.2)'
            : '0 0 14px rgba(153,69,255,0.24)',
          whiteSpace: 'nowrap',
        }}
        onMouseEnter={e => {
          if (!open) {
            e.currentTarget.style.borderColor = 'rgba(153,69,255,0.72)'
            e.currentTarget.style.background = 'rgba(153,69,255,0.14)'
            e.currentTarget.style.boxShadow = '0 0 20px rgba(153,69,255,0.38)'
          }
        }}
        onMouseLeave={e => {
          if (!open) {
            e.currentTarget.style.borderColor = 'rgba(153,69,255,0.45)'
            e.currentTarget.style.background = 'rgba(18,18,18,0.92)'
            e.currentTarget.style.boxShadow = '0 0 14px rgba(153,69,255,0.24)'
          }
        }}
      >
        <span style={{
          width: 7, height: 7, borderRadius: '50%',
          background: needsSol ? 'var(--accent-purple)' : 'var(--yes-color)',
          boxShadow: needsSol ? '0 0 8px rgba(153,69,255,0.85)' : '0 0 6px rgba(20,241,149,0.72)',
          flexShrink: 0, display: 'inline-block',
        }} />
        <span className="mono" style={{ fontSize: 13, color: 'var(--text-primary)' }}>
          {usdcBalance}
        </span>
        <span style={{ color: 'var(--text-secondary)', fontSize: 11, fontWeight: 600, letterSpacing: '0.06em' }}>
          USDC
        </span>
        <svg
          width="10" height="10" viewBox="0 0 10 10" fill="none"
          style={{ transform: open ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 0.2s ease', marginLeft: 2, opacity: 0.6 }}
        >
          <path d="M2 3.5L5 6.5L8 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {/* ── Dropdown panel ── */}
      {open && (
        <div style={{
          position: 'absolute', top: 'calc(100% + 10px)', right: 0,
          width: 'min(310px, calc(100vw - 24px))',
          background: 'rgba(18,18,18,0.98)',
          backdropFilter: 'blur(32px)', WebkitBackdropFilter: 'blur(32px)',
          border: '1px solid var(--sol-border)', borderRadius: 16, zIndex: 1000,
          boxShadow: '0 24px 64px rgba(0,0,0,0.85), 0 0 26px rgba(153, 69, 255, 0.22)',
          overflow: 'hidden', animation: 'rcw-drop-in 0.18s ease',
        }}>

          {/* Top accent line */}
          <div style={{
            height: 2,
            background: 'linear-gradient(90deg, transparent, rgba(153,69,255,0.7) 35%, rgba(20,241,149,0.75) 70%, transparent)',
          }} />

          <div style={{ padding: '18px 18px 16px' }}>

            {/* ── 1. Header Row ── */}
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              marginBottom: 10,
            }}>
              <div style={{
                fontSize: 10, fontWeight: 600, letterSpacing: '0.14em',
                textTransform: 'uppercase', color: 'var(--text-secondary)',
                fontFamily: 'inherit',
              }}>
                SOL CALLS WALLET
              </div>
              <button
                onClick={handleRefresh}
                disabled={refreshing}
                title="Refresh balances"
                style={{
                  background: 'none', border: 'none', padding: 4,
                  cursor: refreshing ? 'default' : 'pointer',
                  color: 'var(--text-secondary)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  borderRadius: 5, transition: 'color 0.2s',
                }}
                onMouseEnter={e => { if (!refreshing) e.currentTarget.style.color = 'var(--text-primary)' }}
                onMouseLeave={e => { e.currentTarget.style.color = 'var(--text-secondary)' }}
              >
                <svg
                  width="11" height="11" viewBox="0 0 24 24" fill="none"
                  style={{
                    animation: refreshing ? 'rcw-spin 0.8s linear infinite' : 'none',
                    transition: 'opacity 0.2s',
                  }}
                >
                  <path d="M21 12a9 9 0 01-9 9c-2.76 0-5.23-1.24-6.92-3.2" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
                  <path d="M3 12a9 9 0 019-9c2.76 0 5.23 1.24 6.92 3.2" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
                  <path d="M21 3v4h-4M3 21v-4h4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
              </button>
            </div>

            {/* ── 2. Address Row: address + copy + deposit + send ── */}
            <div style={{
              display: 'flex', alignItems: 'center', gap: 5,
              background: 'rgba(255, 255, 255, 0.04)',
              border: '1px solid var(--border-default)',
              borderRadius: 9, padding: '8px 9px',
              marginBottom: 12,
            }}>
              <span style={{
                width: 6, height: 6, borderRadius: '50%',
                background: needsSol ? 'var(--accent-purple)' : 'var(--yes-color)',
                boxShadow: needsSol ? '0 0 6px rgba(153,69,255,0.75)' : '0 0 5px rgba(74,222,128,0.55)',
                display: 'inline-block', flexShrink: 0,
              }} />
              <span style={{
                fontFamily: 'JetBrains Mono, monospace', fontSize: 11.5,
                color: 'var(--text-primary)', flex: 1, minWidth: 0,
                overflow: 'hidden', textOverflow: 'ellipsis',
              }}>
                {truncateAddress(sessionWallet.address)}
              </span>
              <button
                onClick={copyAddress}
                aria-label="Copy session wallet address"
                style={{
                  background: copied ? 'rgba(20,241,149,0.12)' : 'rgba(255, 255, 255, 0.06)',
                  border: `1px solid ${copied ? 'rgba(20,241,149,0.35)' : 'var(--border-subtle)'}`,
                  borderRadius: 6, padding: '4px 7px', minHeight: 26,
                  color: copied ? 'var(--yes-color)' : 'var(--text-secondary)',
                  cursor: 'pointer', fontSize: 10, fontWeight: 600,
                  fontFamily: 'inherit', transition: 'all 0.2s ease',
                  display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0,
                }}
              >
                {copied ? <><IconCheck size={10} /> Copied</> : <><IconCopy size={10} /> Copy</>}
              </button>
              <button
                onClick={() => { setActivePanel(p => p === 'deposit' ? 'none' : 'deposit'); setDepError('') }}
                style={{
                  background: activePanel === 'deposit' ? 'rgba(153, 69, 255, 0.25)' : 'rgba(255, 255, 255, 0.06)',
                  border: `1px solid ${activePanel === 'deposit' ? 'var(--accent-bright)' : 'var(--border-subtle)'}`,
                  borderRadius: 6, padding: '4px 7px', minHeight: 26,
                  color: activePanel === 'deposit' ? 'var(--accent-bright)' : 'var(--text-secondary)',
                  cursor: 'pointer', fontSize: 10, fontWeight: 600,
                  fontFamily: 'inherit', transition: 'all 0.2s ease',
                  display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0,
                }}
              >
                + Fund
              </button>
              <button
                onClick={() => { setActivePanel(p => p === 'send' ? 'none' : 'send'); setSendError('') }}
                style={{
                  background: activePanel === 'send' ? 'rgba(153, 69, 255, 0.25)' : 'rgba(255, 255, 255, 0.06)',
                  border: `1px solid ${activePanel === 'send' ? 'var(--accent-bright)' : 'var(--border-subtle)'}`,
                  borderRadius: 6, padding: '4px 7px', minHeight: 26,
                  color: activePanel === 'send' ? 'var(--accent-bright)' : 'var(--text-secondary)',
                  cursor: 'pointer', fontSize: 10, fontWeight: 600,
                  fontFamily: 'inherit', transition: 'all 0.2s ease',
                  display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0,
                }}
              >
                Send
              </button>
            </div>

            {/* ── Deposit Panel (1-tx SOL + USDC from connected main wallet) ── */}
            {activePanel === 'deposit' && (
              <form onSubmit={handleDeposit} style={{ marginBottom: 12 }}>
                <div style={{
                  background: 'rgba(255, 255, 255, 0.04)',
                  border: '1px solid var(--border-default)',
                  borderRadius: 10, padding: 12,
                }}>
                  <div style={{
                    fontSize: 10, fontWeight: 600, letterSpacing: '0.12em',
                    textTransform: 'uppercase', color: 'var(--accent-bright)',
                    marginBottom: 8,
                  }}>
                    FUND SOL + USDC · {getClusterLabel().toUpperCase()}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginBottom: 8 }}>
                    <div>
                      <div style={{ fontSize: 9.5, color: 'var(--text-tertiary)', marginBottom: 3 }}>SOL (network fees)</div>
                      <input
                        type="number"
                        value={depSolAmount}
                        onChange={e => { setDepSolAmount(e.target.value); setDepError('') }}
                        placeholder="0.02"
                        step="0.005" min="0"
                        style={{
                          width: '100%', background: 'rgba(0, 0, 0, 0.65)',
                          border: '1px solid var(--border-default)', borderRadius: 7,
                          padding: '7px 9px', color: 'var(--text-primary)', fontSize: 11,
                          outline: 'none', boxSizing: 'border-box',
                          fontFamily: 'JetBrains Mono, monospace',
                        }}
                      />
                    </div>
                    <div>
                      <div style={{ fontSize: 9.5, color: 'var(--text-tertiary)', marginBottom: 3 }}>USDC (predictions)</div>
                      <input
                        type="number"
                        value={depUsdcAmount}
                        onChange={e => { setDepUsdcAmount(e.target.value); setDepError('') }}
                        placeholder="10"
                        step="0.1" min="0"
                        style={{
                          width: '100%', background: 'rgba(0, 0, 0, 0.65)',
                          border: '1px solid var(--border-default)', borderRadius: 7,
                          padding: '7px 9px', color: 'var(--text-primary)', fontSize: 11,
                          outline: 'none', boxSizing: 'border-box',
                          fontFamily: 'JetBrains Mono, monospace',
                        }}
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={depositing}
                    className="btn-primary"
                    style={{ width: '100%', padding: '8px 12px', fontSize: 11 }}
                  >
                    {depositing ? 'Confirm in Wallet…' : 'Deposit in 1 Transaction'}
                  </button>
                  {depError && (
                    <div style={{
                      color: '#f87171',
                      background: 'rgba(239, 68, 68, 0.1)',
                      border: '1px solid rgba(239, 68, 68, 0.25)',
                      borderRadius: 6, padding: '6px 8px',
                      fontSize: 10.5, marginTop: 7, lineHeight: 1.4,
                      display: 'flex', alignItems: 'center', gap: 6,
                    }}>
                      <IconAlertTriangle size={12} color="#f87171" />
                      <span>{depError}</span>
                    </div>
                  )}
                </div>
              </form>
            )}

            {/* ── Expandable Send Panel (USDC or SOL) ── */}
            {activePanel === 'send' && (
              <form onSubmit={handleSend} style={{ marginBottom: 12 }}>
                <div style={{
                  background: 'rgba(255, 255, 255, 0.04)',
                  border: '1px solid var(--border-default)',
                  borderRadius: 10, padding: 12,
                }}>
                  <div style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    marginBottom: 10,
                  }}>
                    <div style={{
                      fontSize: 10, fontWeight: 600, letterSpacing: '0.12em',
                      textTransform: 'uppercase', color: 'var(--accent-bright)',
                    }}>
                      SEND {sendAsset} · {getClusterLabel().toUpperCase()}
                    </div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {(['USDC', 'SOL'] as const).map(asset => (
                        <button
                          key={asset}
                          type="button"
                          onClick={() => { setSendAsset(asset); setSendError('') }}
                          style={{
                            padding: '2px 7px', borderRadius: 5, fontSize: 9.5, fontWeight: 700,
                            cursor: 'pointer', fontFamily: 'inherit',
                            background: sendAsset === asset ? 'rgba(153,69,255,0.28)' : 'rgba(255,255,255,0.05)',
                            border: `1px solid ${sendAsset === asset ? 'var(--accent-bright)' : 'var(--border-subtle)'}`,
                            color: sendAsset === asset ? '#fff' : 'var(--text-tertiary)',
                          }}
                        >
                          {asset}
                        </button>
                      ))}
                    </div>
                  </div>
                  <input
                    type="text"
                    value={sendTo}
                    onChange={e => { setSendTo(e.target.value); setSendError('') }}
                    placeholder="Solana recipient address..."
                    style={{
                      width: '100%', background: 'rgba(0, 0, 0, 0.65)',
                      border: '1px solid var(--border-default)', borderRadius: 7,
                      padding: '8px 10px', color: 'var(--text-primary)', fontSize: 11,
                      outline: 'none', boxSizing: 'border-box',
                      fontFamily: 'JetBrains Mono, monospace', marginBottom: 6,
                    }}
                  />
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <div style={{ position: 'relative', flex: 1, display: 'flex', alignItems: 'center' }}>
                      <input
                        type="number"
                        value={sendAmount}
                        onChange={e => { setSendAmount(e.target.value); setSendError('') }}
                        placeholder={`Amount ${sendAsset}`}
                        step={sendAsset === 'USDC' ? '0.0001' : '0.001'}
                        min="0.0001"
                        style={{
                          width: '100%', background: 'rgba(0, 0, 0, 0.65)',
                          border: '1px solid var(--border-default)', borderRadius: 7,
                          padding: '8px 10px', color: 'var(--text-primary)', fontSize: 11,
                          outline: 'none', boxSizing: 'border-box',
                          fontFamily: 'JetBrains Mono, monospace',
                        }}
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={sending}
                      style={{
                        background: 'var(--sol-purple)',
                        border: '1px solid rgba(255,255,255,0.16)',
                        borderRadius: 7, padding: '8px 14px',
                        color: sending ? 'var(--text-tertiary)' : '#fff',
                        cursor: sending ? 'not-allowed' : 'pointer',
                        fontSize: 11, fontWeight: 700,
                        fontFamily: 'inherit',
                        transition: 'all 0.2s ease', flexShrink: 0,
                      }}
                    >
                      {sending ? '...' : 'Send →'}
                    </button>
                  </div>
                  {sendError && (
                    <div style={{
                      color: '#f87171',
                      background: 'rgba(239, 68, 68, 0.1)',
                      border: '1px solid rgba(239, 68, 68, 0.25)',
                      borderRadius: 6, padding: '6px 8px',
                      fontSize: 10.5, marginTop: 7, lineHeight: 1.4,
                      display: 'flex', alignItems: 'center', gap: 6,
                    }}>
                      <IconAlertTriangle size={12} color="#f87171" />
                      <span>{sendError}</span>
                    </div>
                  )}

                  <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginTop: 6, lineHeight: 1.35 }}>
                    Keep a tiny SOL balance for Solana network fees.
                  </div>
                </div>
              </form>
            )}

            {/* ── 3. Balances Card (SOL on top, USDC below) ── */}
            <div style={{
              background: 'rgba(255, 255, 255, 0.04)',
              border: '1px solid var(--border-default)',
              borderRadius: 12, overflow: 'hidden', marginBottom: 12,
            }}>
              {/* Asset 1 (Top): SOL */}
              <div style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                padding: '12px 14px',
              }}>
                <div>
                  <div style={{
                    fontSize: 10, fontWeight: 500, letterSpacing: '0.1em',
                    textTransform: 'uppercase', color: 'var(--text-secondary)', marginBottom: 3,
                  }}>
                    SOL
                  </div>
                  <div style={{
                    fontFamily: 'JetBrains Mono, monospace', fontSize: 17, fontWeight: 700,
                    color: 'var(--text-primary)', letterSpacing: '-0.02em',
                  }}>
                    {solBalance}
                    <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-secondary)', marginLeft: 5 }}>
                      SOL
                    </span>
                  </div>
                </div>
                <div
                  title="SOL"
                  style={{
                    width: 32, height: 32, borderRadius: '50%',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    flexShrink: 0,
                    overflow: 'hidden',
                    border: '1px solid rgba(153, 69, 255, 0.35)',
                    boxShadow: '0 2px 10px rgba(153, 69, 255, 0.28)',
                  }}
                >
                  <img
                    src="/sol-coin-logo.png"
                    alt="SOL"
                    style={{ width: 32, height: 32, objectFit: 'cover', borderRadius: '50%', display: 'block' }}
                  />
                </div>
              </div>

              {/* Asset 2 (Below): USDC */}
              <div style={{
                borderTop: '1px solid var(--border-subtle)',
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                padding: '12px 14px',
              }}>
                <div>
                  <div style={{
                    fontSize: 10, fontWeight: 500, letterSpacing: '0.1em',
                    textTransform: 'uppercase', color: 'var(--text-secondary)', marginBottom: 3,
                  }}>
                    USDC
                  </div>
                  <div style={{
                    fontFamily: 'JetBrains Mono, monospace', fontSize: 17, fontWeight: 700,
                    color: 'var(--text-primary)', letterSpacing: '-0.02em',
                  }}>
                    {usdcBalance}
                    <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-secondary)', marginLeft: 5 }}>
                      USDC
                    </span>
                  </div>
                </div>
                <div
                  className="usdc-icon"
                  data-slot="usdc-icon"
                  title="USDC"
                  style={{
                    width: 32, height: 32, borderRadius: '50%',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    flexShrink: 0,
                    boxShadow: '0 2px 10px rgba(153, 69, 255, 0.35)',
                  }}
                >
                  <img
                    src="/usdc-logo.png"
                    alt="USDC"
                    style={{ width: 32, height: 32, objectFit: 'contain', borderRadius: '50%', display: 'block' }}
                  />
                </div>
              </div>
            </div>

            {/* ── Divider ── */}
            <div style={{ borderTop: '1px solid var(--border-subtle)', marginBottom: 10 }} />

            {/* ── 4. Recent Activity (Vertical Slider) ── */}
            <div>
              <div style={{
                fontSize: 10, fontWeight: 600, letterSpacing: '0.14em',
                textTransform: 'uppercase', color: 'var(--text-tertiary)',
                fontFamily: 'inherit', marginBottom: 8,
              }}>
                RECENT ACTIVITY
              </div>

              {txHistory.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '14px 0', color: 'var(--text-tertiary)', fontSize: 11, fontStyle: 'italic' }}>
                  No activity yet
                </div>
              ) : (
                <div
                  className="session-wallet-tx-scroll"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    maxHeight: 185,
                    overflowY: 'auto',
                    overflowX: 'hidden',
                    paddingRight: 4,
                  }}
                >
                  {txHistory.map((tx) => (
                    <div
                      key={tx.id}
                      style={{
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                        padding: '6px 8px', borderRadius: 7,
                        background: 'rgba(255, 255, 255, 0.03)',
                        border: '1px solid var(--border-subtle)',
                        transition: 'background 0.15s', cursor: 'default',
                        flexShrink: 0,
                      }}
                      onMouseEnter={e => e.currentTarget.style.background = 'rgba(255, 255, 255, 0.07)'}
                      onMouseLeave={e => e.currentTarget.style.background = 'rgba(255, 255, 255, 0.03)'}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <TxTypeBadge type={tx.type} />
                          <span style={{
                            color: 'var(--text-primary)', fontSize: 11, fontWeight: 500,
                            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                          }}>
                            {tx.label}
                          </span>
                        </div>
                        <span style={{ color: 'var(--text-tertiary)', fontSize: 10, marginLeft: 18 }}>
                          {timeAgo(tx.created_at)}
                        </span>
                      </div>
                      {tx.amount != null && (
                        <span style={{ fontFamily: 'JetBrains Mono, monospace', fontSize: 11, fontWeight: 700, color: 'var(--text-primary)', flexShrink: 0, marginLeft: 8 }}>
                          {Number(tx.amount).toFixed(2)}{' '}
                          <span style={{ color: 'var(--accent-bright)', fontSize: 9 }}>USDC</span>
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

          </div>
        </div>
      )}

      <style>{`
        .session-wallet-tx-scroll {
          scrollbar-width: thin;
          scrollbar-color: rgba(153, 69, 255, 0.45) rgba(255, 255, 255, 0.04);
        }
        .session-wallet-tx-scroll::-webkit-scrollbar {
          width: 5px;
        }
        .session-wallet-tx-scroll::-webkit-scrollbar-track {
          background: rgba(255, 255, 255, 0.04);
          border-radius: 6px;
        }
        .session-wallet-tx-scroll::-webkit-scrollbar-thumb {
          background: rgba(153, 69, 255, 0.45);
          border-radius: 6px;
          box-shadow: 0 0 6px rgba(153, 69, 255, 0.3);
          transition: background 0.2s ease;
        }
        .session-wallet-tx-scroll::-webkit-scrollbar-thumb:hover {
          background: rgba(153, 69, 255, 0.78);
          box-shadow: 0 0 10px rgba(153, 69, 255, 0.45);
        }
        @keyframes rcw-drop-in {
          from { opacity: 0; transform: translateY(-6px) scale(0.98); }
          to   { opacity: 1; transform: translateY(0)   scale(1); }
        }
        @keyframes rcw-spin {
          to { transform: rotate(360deg); }
        }
      `}</style>
    </div>
  )
}

/* ─── Navbar ───────────────────────────────────────────────────────────── */
export default function Navbar() {
  const { isConnected, isAdmin, clusterMismatch } = useMainWallet()
  const { hasSessionWallet, isCreating, createSessionWallet } = useSessionWallet()
  const { profile, navState, appInitialized, setShowMintModal } = useProfile()
  const navigate = useNavigate()
  const [mobileOpen, setMobileOpen] = useState(false)

  useEffect(() => {
    if (!mobileOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mobileOpen])

  const navLinks = [
    { to: '/calls', label: 'Markets' },
    { to: '/leaderboard', label: 'Leaderboard' },
    { to: '/profile', label: 'Profile' },
    ...(isAdmin ? [{ to: '/admin', label: 'Admin' }] : []),
  ]
  const safePfp = safeImageUrl(profile?.pfp_url)

  return (
    <>
      <nav className="navbar">
        <div className="navbar-inner">
        {/* Logo */}
        <div onClick={() => navigate('/')} className="navbar-logo" style={{ cursor: 'pointer', userSelect: 'none', display: 'flex', alignItems: 'center' }}>
          <SolLogo variant="full" size={28} />
        </div>

        {/* Center nav links — absolutely centered */}
          <div className="navbar-center">
          {!appInitialized ? (
            <>
              <div className="skeleton" style={{ width: 60, height: 20, borderRadius: 10 }} />
              <div className="skeleton" style={{ width: 80, height: 20, borderRadius: 10 }} />
              <div className="skeleton" style={{ width: 70, height: 20, borderRadius: 10 }} />
            </>
          ) : (
            <>
              {navLinks.map(link => (
                <NavLink key={link.to} to={link.to}
                  className={({ isActive }) => `nav-link-item${isActive ? ' active-link' : ''}`}
                >
                  {link.label}
                </NavLink>
              ))}
            </>
          )}
          </div>

          {/* Right controls */}
          <div className="navbar-right">

          {/* Not connected at all — show Solana Wallet Connect */}
          {navState === 1 && !isConnected && (
            <WalletConnectButton listenOpenModal />
          )}

          {/* Connected but no session wallet yet */}
          {navState === 1 && isConnected && (
            <button
              onClick={() => { createSessionWallet().catch(() => {}) }}
              disabled={isCreating}
              className="btn-activate"
            >
              {isCreating ? 'Activating…' : 'Activate Sol Calls Wallet'}
            </button>
          )}

          {/* Session wallet dropdown — shown once activated */}
          {hasSessionWallet && <SessionWalletDropdown />}

          {/* State 2: no profile — mint modal */}
          {navState === 2 && hasSessionWallet && (
            <button onClick={() => setShowMintModal(true)} className="btn-primary" style={{ padding: '7px 14px', minHeight: 40, fontSize: 12.5, whiteSpace: 'nowrap' }}>
              Set Up Profile
            </button>
          )}

          {/* State 3: fully onboarded — profile pill */}
          {navState === 3 && profile && (
            <button onClick={() => navigate('/profile')} className="profile-pill" aria-label={`Profile: ${profile.name}`}>
              <div className="profile-pill-avatar">
                {safePfp
                  ? <img src={safePfp} alt={profile.name} style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%' }} onError={e => { e.currentTarget.style.display = 'none'; const sib = e.currentTarget.nextSibling as HTMLElement; if (sib) sib.style.display = 'flex' }} />
                  : null
                }
                <span style={{ display: safePfp ? 'none' : 'flex' }}>
                  {profile.name?.[0]?.toUpperCase() || '?'}
                </span>
              </div>
              <span className="profile-pill-name">{profile.name}</span>
            </button>
          )}

          {/* Mobile menu toggle (visible on <= 768px via CSS) */}
          <button
            type="button"
            className="navbar-mobile-toggle"
            onClick={() => setMobileOpen(v => !v)}
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileOpen}
          >
            {mobileOpen ? <IconXMark size={18} /> : <IconMenu size={18} />}
          </button>

          </div>
        </div>
      </nav>

      {/* Mobile navigation drawer — fixed directly under sticky navbar */}
      {mobileOpen && (
        <div
          role="dialog"
          aria-label="Mobile navigation"
          style={{
            position: 'fixed',
            top: 'var(--nav-height)',
            left: 0,
            right: 0,
            zIndex: 99,
            borderBottom: '1px solid var(--border-default)',
            background: 'rgba(10, 10, 10, 0.98)',
            backdropFilter: 'blur(20px)',
            WebkitBackdropFilter: 'blur(20px)',
            padding: '12px 16px 18px',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            boxShadow: '0 20px 48px rgba(0, 0, 0, 0.75)',
          }}
        >
          {navLinks.map(link => (
            <NavLink
              key={link.to}
              to={link.to}
              onClick={() => setMobileOpen(false)}
              className={({ isActive }) => `nav-link-item${isActive ? ' active-link' : ''}`}
              style={{ padding: '10px 14px', minHeight: 44, fontSize: 15, width: '100%' }}
            >
              {link.label}
            </NavLink>
          ))}
        </div>
      )}

      {/* Wrong cluster notice */}
      {clusterMismatch && (
        <div className="network-banner">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <IconAlertTriangle size={14} color="#fca5a5" />
            Switch your wallet network to {getClusterLabel()} to sign transactions
          </span>
        </div>
      )}
    </>
  )
}
