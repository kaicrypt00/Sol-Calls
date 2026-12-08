import { useState, useEffect, useCallback, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { useMainWallet } from '../hooks/useMainWallet'
import { useSessionWallet } from '../contexts/SessionWalletContext'
import { useProfile } from '../contexts/ProfileContext'
import { useToast } from '../contexts/ToastContext'
import { useSound } from '../contexts/SoundContext'
import { IS_SUPABASE_CONFIGURED, supabase, type DbBet } from '../lib/supabase'
import { invokeSolSync, invalidateClientCaches } from '../lib/solSync'
import { seedCachedUserBetsFromRows } from '../lib/userBetCache'
import {
  EVENT_PROFILE_SNAPSHOT_UPDATED,
  pruneStaleChainStates,
  readProfileSnapshot,
  summaryToBetChainState,
  writeProfileSnapshot,
  type BetChainState,
} from '../lib/profileSnapshot'
import { useDataCache } from '../contexts/DataPrefetchContext'
import { EVENT_BET_PLACED } from '../constants'
import {
  ataExists,
  buildClaimRefundIxs,
  buildClaimWinningsIxs,
  formatSolanaError,
  getClaimable,
  getConfig,
  getSolBalance,
  getUserBet,
  sendAndConfirm,
} from '../solana'
import { PredictionStatus } from '../solana/generated/src/generated'
import Navbar from '../components/Navbar'
import Footer from '../components/Footer'
import BadgesTab from '../components/BadgesTab'
import EditProfileModal from '../components/EditProfileModal'
import WalletConnectButton from '../components/WalletConnectButton'
import { buildXShareUrl, shortAddress, formatMonthYear, safeImageUrl } from '../utils/format'
import { getExplorerTxUrl } from '../config'
import {
  IconArrowLeft,
  IconBolt,
  IconCheck,
  IconCopy,
  IconDollar,
  IconEdit,
  IconExternalLink,
  IconLock,
  IconShield,
  IconTarget,
} from '../components/Icons'

const PAGE_SIZE = 20
const STATS_CACHE_TTL = 5 * 60 * 1000

function GateConnect() {
  return (
    <div style={{ minHeight: '60vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 18, padding: '60px 24px', textAlign: 'center' }}>
      <div style={{ width: 64, height: 64, borderRadius: 16, background: 'rgba(153,69,255,0.16)', border: '1px solid rgba(153,69,255,0.35)', color: 'var(--accent-bright)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <IconLock size={28} />
      </div>
      <div style={{ fontSize: 22, fontWeight: 700, fontFamily: 'var(--font-display)' }}>Connect Your Wallet</div>
      <div style={{ fontSize: 14, color: 'var(--text-secondary)', maxWidth: 340, lineHeight: 1.7 }}>Connect your Solana wallet and set up a profile to view this page.</div>
      <WalletConnectButton label="Connect Wallet" />
    </div>
  )
}

function GateActivate({ isCreating, createSessionWallet, onDisconnect }: { isCreating: boolean; createSessionWallet: () => Promise<unknown>; onDisconnect: () => void }) {
  return (
    <div style={{ minHeight: '60vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 18, padding: '60px 24px', textAlign: 'center' }}>
      <div style={{ width: 64, height: 64, borderRadius: 16, background: 'rgba(153,69,255,0.16)', border: '1px solid rgba(153,69,255,0.35)', color: 'var(--accent-bright)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <IconBolt size={28} />
      </div>
      <div style={{ fontSize: 22, fontWeight: 700, fontFamily: 'var(--font-display)' }}>Activate Sol Calls Wallet</div>
      <div style={{ fontSize: 14, color: 'var(--text-secondary)', maxWidth: 380, lineHeight: 1.7 }}>Sign a one-time message to generate your seamless session wallet. No gas needed — just a signature.</div>
      <button onClick={() => { createSessionWallet().catch(() => {}) }} disabled={isCreating} className="btn-primary" style={{ padding: '12px 32px', minHeight: 48, fontSize: 15, fontWeight: 700 }}>
        {isCreating ? 'Waiting for signature…' : 'Activate Sol Calls Wallet'}
      </button>
      <button onClick={onDisconnect} style={{ background: 'none', border: 'none', color: 'var(--text-tertiary)', fontSize: 13, cursor: 'pointer', textDecoration: 'underline', minHeight: 36 }}>
        Disconnect Wallet
      </button>
    </div>
  )
}

function GateNoProfile({ onSetUp, onDisconnect }: { onSetUp: () => void; onDisconnect: () => void }) {
  return (
    <div style={{ minHeight: '60vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 18, padding: '60px 24px', textAlign: 'center' }}>
      <div style={{ width: 64, height: 64, borderRadius: 16, background: 'rgba(153,69,255,0.16)', border: '1px solid rgba(153,69,255,0.35)', color: 'var(--accent-bright)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <IconShield size={28} />
      </div>
      <div style={{ fontSize: 22, fontWeight: 700, fontFamily: 'var(--font-display)' }}>No Profile Yet</div>
      <div style={{ fontSize: 14, color: 'var(--text-secondary)', maxWidth: 360, lineHeight: 1.7 }}>Mint your Sol Calls profile on Solana to enter the arena and start tracking your calls.</div>
      <button onClick={onSetUp} className="btn-primary" style={{ padding: '12px 32px', minHeight: 48, fontSize: 15, fontWeight: 700 }}>
        Set Up Profile
      </button>
      <button onClick={onDisconnect} style={{ background: 'none', border: 'none', color: 'var(--text-tertiary)', fontSize: 13, cursor: 'pointer', textDecoration: 'underline', minHeight: 36 }}>
        Disconnect Wallet
      </button>
    </div>
  )
}

function StatusBadge({ result }: { result: string }) {
  type StatusStyle = { label: string; bg: string; color: string; border: string }
  const map: Record<string, StatusStyle> = {
    won:      { label: 'WON',      bg: 'rgba(20,241,149,0.1)',  color: '#14F195', border: 'rgba(20,241,149,0.28)' },
    lost:     { label: 'LOST',     bg: 'rgba(248,113,113,0.1)',  color: '#f87171', border: 'rgba(248,113,113,0.28)' },
    pending:  { label: 'PENDING',  bg: 'rgba(255,255,255,0.05)', color: 'var(--text-secondary)', border: 'var(--border-default)' },
    refunded: { label: 'REFUNDED', bg: 'rgba(245,158,11,0.1)',  color: '#fbbf24', border: 'rgba(245,158,11,0.25)' },
  }
  const s: StatusStyle = map[result] || { label: result?.toUpperCase() || '—', bg: 'transparent', color: 'var(--text-tertiary)', border: 'var(--border-subtle)' }
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '4px 10px', borderRadius: 6, background: s.bg, color: s.color, border: '1px solid ' + s.border, fontFamily: 'JetBrains Mono, monospace', fontSize: 10, fontWeight: 700, letterSpacing: '0.06em' }}>
      {s.label}
    </span>
  )
}

function getWinFeeBreakdown(betAmount: number, netPayout: number, state?: BetChainState): { gross: string; fee: string; feeSmall: boolean } | null {
  if (state?.grossAmount && state?.feeAmount) {
    const grossNum = parseFloat(state.grossAmount)
    const feeNum = parseFloat(state.feeAmount)
    if (grossNum > 0) {
      return {
        gross: grossNum.toFixed(2),
        fee: feeNum > 0 && feeNum < 0.01 ? '<0.01' : feeNum.toFixed(2),
        feeSmall: feeNum > 0,
      }
    }
  }
  if (netPayout > betAmount) {
    const grossNum = betAmount + (netPayout - betAmount) / 0.97
    const feeNum = Math.max(0, grossNum - netPayout)
    return {
      gross: grossNum.toFixed(2),
      fee: feeNum > 0 && feeNum < 0.01 ? '<0.01' : feeNum.toFixed(2),
      feeSmall: feeNum > 0,
    }
  }
  return null
}

function PayoutInfoTrigger({
  id,
  openKey,
  onToggle,
  onHover,
  displayText,
  callAmount,
  netPayout,
  breakdown,
  showCheck,
}: {
  id: string
  openKey: string | null
  onToggle: (k: string) => void
  onHover: (k: string | null) => void
  displayText: string
  callAmount: number
  netPayout: number
  breakdown: { gross: string; fee: string; feeSmall: boolean } | null
  showCheck?: boolean
}) {
  const isOpen = openKey === id
  const btnRef = useRef<HTMLButtonElement>(null)
  const [coords, setCoords] = useState<{ left: number; top?: number; bottom?: number } | null>(null)
  const profit = Math.max(0, netPayout - callAmount)

  useEffect(() => {
    if (!isOpen || !btnRef.current) return
    const updatePosition = () => {
      if (!btnRef.current) return
      const rect = btnRef.current.getBoundingClientRect()
      const width = 256
      const estHeight = 230
      const openAbove = rect.bottom + estHeight + 12 > window.innerHeight && rect.top > estHeight + 12
      const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.right - width))
      setCoords(
        openAbove
          ? { left, bottom: Math.max(12, window.innerHeight - rect.top + 8) }
          : { left, top: rect.bottom + 8 },
      )
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    return () => window.removeEventListener('resize', updatePosition)
  }, [isOpen])

  return (
    <div
      data-payout-info={id}
      style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}
      onMouseEnter={() => onHover(id)}
      onMouseLeave={() => onHover(null)}
    >
      <span className="font-mono tabular-nums" style={{ fontSize: 12.5, fontWeight: 700, color: '#14F195', display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}>
        {showCheck && <IconCheck size={12} />}
        <span>{displayText}</span>
      </span>
      <button
        ref={btnRef}
        type="button"
        onClick={(e) => { e.stopPropagation(); onToggle(id) }}
        aria-label="View payout and 3% fee breakdown"
        aria-expanded={isOpen}
        style={{
          width: 22,
          height: 22,
          padding: 0,
          borderRadius: '50%',
          background: isOpen
            ? 'radial-gradient(circle at 35% 30%, rgba(3, 225, 255, 0.28), rgba(153, 69, 255, 0.72))'
            : 'radial-gradient(circle at 35% 30%, rgba(153, 69, 255, 0.22), rgba(18, 18, 18, 0.92))',
          border: `1px solid ${isOpen ? 'rgba(3, 225, 255, 0.72)' : 'rgba(153, 69, 255, 0.5)'}`,
          boxShadow: isOpen
            ? '0 0 14px rgba(3, 225, 255, 0.38), inset 0 0 8px rgba(153, 69, 255, 0.2)'
            : '0 0 10px rgba(153, 69, 255, 0.22), inset 0 0 6px rgba(153, 69, 255, 0.12)',
          color: isOpen ? '#ffffff' : '#C4B5FD',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          transition: 'all 0.18s ease',
          flexShrink: 0,
        }}
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="7.25" r="1.65" fill="currentColor" />
          <path d="M12 11.25v6.5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        </svg>
      </button>

      {isOpen && coords && createPortal(
        <div
          role="dialog"
          aria-label="Payout breakdown"
          data-payout-info={id}
          onMouseEnter={() => onHover(id)}
          onMouseLeave={() => onHover(null)}
          style={{
            position: 'fixed',
            left: coords.left,
            ...(coords.top !== undefined ? { top: coords.top } : {}),
            ...(coords.bottom !== undefined ? { bottom: coords.bottom } : {}),
            width: 256,
            zIndex: 9999,
            background: 'rgba(10, 10, 10, 0.98)',
            backdropFilter: 'blur(20px)',
            WebkitBackdropFilter: 'blur(20px)',
            border: '1px solid rgba(153, 69, 255, 0.45)',
            borderRadius: 12,
            padding: '13px 15px',
            textAlign: 'left',
            boxShadow: '0 18px 44px rgba(0, 0, 0, 0.8)',
          }}
        >
          <div className="font-mono" style={{ fontSize: 10, fontWeight: 700, color: 'var(--accent-bright)', letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 9 }}>
            Winning Payout Details
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, marginBottom: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)' }}>
              <span>Your Call</span>
              <span className="font-mono tabular-nums" style={{ color: 'var(--text-primary)' }}>{callAmount.toFixed(2)} USDC</span>
            </div>
            {breakdown && (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)' }}>
                  <span>Gross Return</span>
                  <span className="font-mono tabular-nums" style={{ color: 'var(--text-primary)' }}>{breakdown.gross} USDC</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)' }}>
                  <span>Platform Fee (3%)</span>
                  <span className="font-mono tabular-nums" style={{ color: breakdown.feeSmall ? '#f472b6' : 'var(--text-tertiary)' }}>
                    {breakdown.feeSmall ? `−${breakdown.fee} USDC` : '0.00 USDC'}
                  </span>
                </div>
              </>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)' }}>
              <span>Net Profit</span>
              <span className="font-mono tabular-nums" style={{ color: '#14F195' }}>+{profit.toFixed(2)} USDC</span>
            </div>
            <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 6, marginTop: 2, display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
              <span style={{ color: 'var(--text-primary)' }}>Net Payout</span>
              <span className="font-mono tabular-nums" style={{ color: '#14F195' }}>+{netPayout.toFixed(2)} USDC</span>
            </div>
          </div>
          <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)', lineHeight: 1.45 }}>
            The 3% protocol fee applies strictly to your winning profit — never your original call.
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}

function MyCalls({
  bets,
  betsLoaded,
  betTitles,
  betsHasMore,
  chainStates,
  chainLoading,
  claimingId,
  onClaim,
  onLoadMore,
}: {
  bets: DbBet[]
  betsLoaded: boolean
  betTitles: Record<number, string>
  betsHasMore: boolean
  chainStates: Record<string, BetChainState>
  chainLoading: boolean
  claimingId: number | null
  onClaim: (predictionId: number, isRefund?: boolean) => void
  onLoadMore: () => void
}) {
  const [pinnedInfoKey, setPinnedInfoKey] = useState<string | null>(null)
  const [hoverInfoKey, setHoverInfoKey] = useState<string | null>(null)
  const hoverCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const activeInfoKey = pinnedInfoKey ?? hoverInfoKey

  const handleHover = useCallback((nextKey: string | null) => {
    if (hoverCloseTimer.current) {
      clearTimeout(hoverCloseTimer.current)
      hoverCloseTimer.current = null
    }
    if (nextKey) {
      setHoverInfoKey(nextKey)
    } else {
      hoverCloseTimer.current = setTimeout(() => setHoverInfoKey(null), 120)
    }
  }, [])

  useEffect(() => {
    if (!activeInfoKey) return
    const onOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement
      if (!target.closest(`[data-payout-info="${activeInfoKey}"]`)) {
        setPinnedInfoKey(null)
        setHoverInfoKey(null)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPinnedInfoKey(null)
        setHoverInfoKey(null)
      }
    }
    const onScroll = () => {
      setPinnedInfoKey(null)
      setHoverInfoKey(null)
    }
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [activeInfoKey])

  const unclaimedItems = chainLoading
    ? []
    : bets.filter(b => {
        const s = chainStates[String(b.prediction_id)]
        return s?.canClaimWinnings || s?.canClaimRefund
      })
  const totalUnclaimed = unclaimedItems.reduce((acc, b) => {
    const s = chainStates[String(b.prediction_id)]
    return acc + parseFloat(s?.claimableAmount || '0')
  }, 0)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {unclaimedItems.length > 0 && (
        <div style={{
          background: 'linear-gradient(135deg, rgba(153,69,255,0.14), rgba(18,18,18,0.96))',
          border: '1px solid rgba(20,241,149,0.4)',
          borderRadius: 14,
          padding: '16px 20px',
          display: 'flex',
          alignItems: 'center',
          gap: 14,
          flexWrap: 'wrap',
          boxShadow: '0 4px 20px rgba(153,69,255,0.2)',
        }}>
          <div style={{ width: 42, height: 42, borderRadius: 11, background: 'rgba(20,241,149,0.12)', border: '1px solid rgba(20,241,149,0.32)', color: 'var(--yes-color)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <IconDollar size={20} />
          </div>
          <div style={{ flex: 1, minWidth: 180 }}>
            <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 15.5, color: 'var(--text-primary)', marginBottom: 2 }}>
              You have unclaimed funds
            </div>
            <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
              {unclaimedItems.length} call{unclaimedItems.length > 1 ? 's' : ''} ready to claim
              {' '}· <span className="tabular-nums" style={{ color: '#14F195', fontFamily: 'var(--font-mono)', fontWeight: 700 }}>
                +{totalUnclaimed.toFixed(2)} USDC
              </span> available
            </div>
          </div>
        </div>
      )}

      <div className="profile-glass-panel" style={{ overflow: 'visible' }}>
        {!betsLoaded && bets.length === 0 ? (
          <div style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
            {[0, 1, 2].map(i => (
              <div key={i} className="skeleton" style={{ height: 48, borderRadius: 10 }} />
            ))}
          </div>
        ) : bets.length === 0 ? (
          <div style={{ padding: '56px 24px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
            <div style={{ width: 56, height: 56, borderRadius: 14, background: 'rgba(153,69,255,0.16)', border: '1px solid rgba(153,69,255,0.32)', color: 'var(--accent-bright)', display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 14 }}>
              <IconTarget size={26} />
            </div>
            <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 6 }}>No Calls Yet</div>
            <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Head to Markets to place your first call.</div>
          </div>
        ) : (
          <>
            {/* Desktop / Tablet Table */}
            <div className="desktop-table-wrap">
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 56px 100px 148px 104px', columnGap: 12, padding: '13px 20px', borderBottom: '1px solid var(--border-default)', background: 'rgba(255,255,255,0.03)', borderRadius: '15px 15px 0 0' }}>
                {['MARKET', 'SIDE', 'AMOUNT', 'PAYOUT', 'STATUS'].map((h) => (
                  <span key={h} style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--text-tertiary)', textTransform: 'uppercase', textAlign: ['AMOUNT', 'PAYOUT', 'STATUS'].includes(h) ? 'right' : 'left' }}>{h}</span>
                ))}
              </div>
              {bets.map((b, i) => {
                const title = betTitles[b.prediction_id] || ('Prediction #' + b.prediction_id)
                const state = chainStates[String(b.prediction_id)]
                const isRowLoading = chainLoading && !state
                const isClaiming = claimingId === b.prediction_id
                const canClaimWinnings = !!state?.canClaimWinnings
                const canClaimRefund = !!state?.canClaimRefund
                const canClaim = canClaimWinnings || canClaimRefund
                const isClaimed = !!state?.claimed
                const isRefund = canClaimRefund || b.result === 'refunded' || state?.onChainStatus === Number(PredictionStatus.Refunded)
                const netClaimable = parseFloat(state?.claimableAmount || '0')
                const effectiveNet = canClaimWinnings ? netClaimable : Number(b.payout)
                const feeBreakdown = getWinFeeBreakdown(Number(b.amount), effectiveNet, state)

                return (
                  <div key={b.id} style={{ display: 'grid', gridTemplateColumns: '1fr 56px 100px 148px 104px', columnGap: 12, padding: '16px 20px', borderBottom: '1px solid var(--border-subtle)', alignItems: 'center', transition: 'background 150ms', animation: 'fadeIn 250ms ease ' + Math.min(i * 20, 200) + 'ms both', background: canClaim ? 'rgba(153,69,255,0.08)' : 'transparent' }}
                    onMouseEnter={e => (e.currentTarget.style.background = canClaim ? 'rgba(153,69,255,0.14)' : 'rgba(255,255,255,0.04)')}
                    onMouseLeave={e => (e.currentTarget.style.background = canClaim ? 'rgba(153,69,255,0.08)' : 'transparent')}>
                    <div style={{ minWidth: 0, paddingRight: 8 }}>
                      <div style={{ fontSize: 13, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 }}>{title.slice(0, 70)}</div>
                      {b.tx_hash && (
                        <a href={getExplorerTxUrl(b.tx_hash)} target="_blank" rel="noopener noreferrer" style={{ fontSize: 10.5, color: 'var(--text-tertiary)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                          on-chain <IconExternalLink size={10} />
                        </a>
                      )}
                    </div>
                    <span className="font-mono" style={{ fontSize: 12, fontWeight: 700, color: String(b.side).toUpperCase() === 'YES' ? '#14F195' : '#f87171' }}>{String(b.side).toUpperCase()}</span>
                    <span className="font-mono tabular-nums" style={{ fontSize: 12, color: 'var(--text-secondary)', textAlign: 'right', display: 'block', whiteSpace: 'nowrap' }}>{Number(b.amount).toFixed(2)} USDC</span>
                    <div style={{ textAlign: 'right' }}>
                      {isRowLoading ? (
                        <div className="skeleton" style={{ width: 84, height: 15, borderRadius: 4, marginLeft: 'auto' }} />
                      ) : canClaimWinnings ? (
                        <PayoutInfoTrigger
                          id={`d-${b.id}`}
                          openKey={activeInfoKey}
                          onToggle={k => setPinnedInfoKey(prev => prev === k ? null : k)}
                          onHover={handleHover}
                          displayText={`+${netClaimable.toFixed(2)} USDC`}
                          callAmount={Number(b.amount)}
                          netPayout={netClaimable}
                          breakdown={feeBreakdown}
                        />
                      ) : canClaimRefund ? (
                        <div>
                          <span className="font-mono tabular-nums" style={{ fontSize: 12, fontWeight: 700, color: '#A1A1AA', whiteSpace: 'nowrap' }}>+{Number(b.amount).toFixed(2)} USDC</span>
                          <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginTop: 2 }}>0% fee refund</div>
                        </div>
                      ) : isClaimed ? (
                        <div>
                          {!isRefund && Number(b.payout) > 0 ? (
                            <PayoutInfoTrigger
                              id={`d-${b.id}`}
                              openKey={activeInfoKey}
                              onToggle={k => setPinnedInfoKey(prev => prev === k ? null : k)}
                              onHover={handleHover}
                              displayText={`+${Number(b.payout).toFixed(2)} USDC`}
                              callAmount={Number(b.amount)}
                              netPayout={Number(b.payout)}
                              breakdown={feeBreakdown}
                              showCheck
                            />
                          ) : (
                            <span style={{ fontSize: 12, color: isRefund ? '#A1A1AA' : '#14F195', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              <IconCheck size={12} /> {isRefund ? `+${Number(b.amount).toFixed(2)} Refunded` : 'Claimed'}
                            </span>
                          )}
                        </div>
                      ) : isRefund ? (
                        <div>
                          <span className="font-mono tabular-nums" style={{ fontSize: 12, fontWeight: 700, color: '#A1A1AA', whiteSpace: 'nowrap' }}>+{Number(b.amount).toFixed(2)} USDC</span>
                          <div style={{ fontSize: 10, color: 'var(--text-tertiary)', marginTop: 2 }}>0% fee refund</div>
                        </div>
                      ) : b.result === 'lost' ? (
                        <span className="font-mono tabular-nums" style={{ fontSize: 12, fontWeight: 700, color: '#f472b6', whiteSpace: 'nowrap' }}>-{Number(b.amount).toFixed(2)} USDC</span>
                      ) : Number(b.payout) > 0 ? (
                        <PayoutInfoTrigger
                          id={`d-${b.id}`}
                          openKey={activeInfoKey}
                          onToggle={k => setPinnedInfoKey(prev => prev === k ? null : k)}
                          onHover={handleHover}
                          displayText={`+${Number(b.payout).toFixed(2)} USDC`}
                          callAmount={Number(b.amount)}
                          netPayout={Number(b.payout)}
                          breakdown={feeBreakdown}
                        />
                      ) : b.result === 'pending' ? (
                        <span style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>Awaiting result</span>
                      ) : (
                        <span style={{ color: 'var(--text-tertiary)', fontSize: 13 }}>—</span>
                      )}
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      {isRowLoading ? (
                        <div className="skeleton" style={{ width: 72, height: 24, borderRadius: 6, marginLeft: 'auto' }} />
                      ) : canClaimWinnings ? (
                        <button
                          onClick={() => onClaim(b.prediction_id, false)}
                          disabled={isClaiming}
                          className="btn-primary"
                          style={{ fontFamily: 'var(--font-mono)', fontSize: 11, fontWeight: 700, padding: '6px 12px', minHeight: 36 }}
                        >
                          {isClaiming ? 'Claiming…' : 'CLAIM'}
                        </button>
                      ) : canClaimRefund ? (
                        <button
                          onClick={() => onClaim(b.prediction_id, true)}
                          disabled={isClaiming}
                          className="btn-secondary"
                          style={{ fontFamily: 'var(--font-mono)', fontSize: 11, fontWeight: 700, padding: '6px 12px', minHeight: 36 }}
                        >
                          {isClaiming ? 'Claiming…' : 'REFUND'}
                        </button>
                      ) : (
                        <StatusBadge result={isRefund ? 'refunded' : b.result} />
                      )}
                    </div>
                  </div>
                )
              })}
            </div>

            {/* Mobile Stacked Cards (zero horizontal overflow on 375px) */}
            <div className="mobile-cards-list" style={{ padding: 12 }}>
              {bets.map(b => {
                const title = betTitles[b.prediction_id] || ('Prediction #' + b.prediction_id)
                const state = chainStates[String(b.prediction_id)]
                const isRowLoading = chainLoading && !state
                const isClaiming = claimingId === b.prediction_id
                const canClaimWinnings = !!state?.canClaimWinnings
                const canClaimRefund = !!state?.canClaimRefund
                const isClaimed = !!state?.claimed
                const isRefund = canClaimRefund || b.result === 'refunded' || state?.onChainStatus === Number(PredictionStatus.Refunded)
                const netClaimable = parseFloat(state?.claimableAmount || '0')
                const effectiveNet = canClaimWinnings ? netClaimable : Number(b.payout)
                const feeBreakdown = getWinFeeBreakdown(Number(b.amount), effectiveNet, state)

                return (
                  <div
                    key={`m-${b.id}`}
                    style={{
                      background: 'rgba(255, 255, 255, 0.045)',
                      backdropFilter: 'blur(12px)',
                      WebkitBackdropFilter: 'blur(12px)',
                      border: '1px solid rgba(255, 255, 255, 0.1)',
                      borderRadius: 12,
                      padding: '14px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--text-primary)', lineHeight: 1.35, marginBottom: 4 }}>
                          {title.slice(0, 70)}
                        </div>
                        {b.tx_hash && (
                          <a href={getExplorerTxUrl(b.tx_hash)} target="_blank" rel="noopener noreferrer" style={{ fontSize: 11, color: 'var(--text-tertiary)', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                            on-chain <IconExternalLink size={10} />
                          </a>
                        )}
                      </div>
                      {isRowLoading ? (
                        <div className="skeleton" style={{ width: 64, height: 22, borderRadius: 6 }} />
                      ) : (
                        <StatusBadge result={isRefund ? 'refunded' : b.result} />
                      )}
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, paddingTop: 8, borderTop: '1px solid var(--border-subtle)', fontSize: 12 }}>
                      <div>
                        <div style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>SIDE</div>
                        <div className="font-mono" style={{ fontWeight: 700, color: String(b.side).toUpperCase() === 'YES' ? '#14F195' : '#f87171' }}>
                          {String(b.side).toUpperCase()}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>AMOUNT</div>
                        <div className="font-mono tabular-nums" style={{ color: 'var(--text-secondary)' }}>{Number(b.amount).toFixed(2)}</div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>PAYOUT</div>
                        {isRowLoading ? (
                          <div className="skeleton" style={{ width: 56, height: 14, borderRadius: 4, marginLeft: 'auto', marginTop: 2 }} />
                        ) : (canClaimWinnings || (!isRefund && Number(b.payout) > 0)) ? (
                          <PayoutInfoTrigger
                            id={`m-${b.id}`}
                            openKey={activeInfoKey}
                            onToggle={k => setPinnedInfoKey(prev => prev === k ? null : k)}
                            onHover={handleHover}
                            displayText={`+${effectiveNet.toFixed(2)}`}
                            callAmount={Number(b.amount)}
                            netPayout={effectiveNet}
                            breakdown={feeBreakdown}
                          />
                        ) : (
                          <div className="font-mono tabular-nums" style={{ fontWeight: 700, color: isRefund ? '#A1A1AA' : isClaimed ? '#14F195' : b.result === 'lost' ? '#f472b6' : 'var(--text-secondary)' }}>
                            {isRefund ? `+${Number(b.amount).toFixed(2)}` : b.result === 'lost' ? `-${Number(b.amount).toFixed(2)}` : '—'}
                          </div>
                        )}
                      </div>
                    </div>

                    {!isRowLoading && (canClaimWinnings || canClaimRefund) && (
                      <button
                        onClick={() => onClaim(b.prediction_id, canClaimRefund)}
                        disabled={isClaiming}
                        className={canClaimWinnings ? 'btn-primary' : 'btn-secondary'}
                        style={{ width: '100%', minHeight: 44, fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: 700 }}
                      >
                        {isClaiming ? 'Claiming…' : canClaimRefund ? 'CLAIM REFUND' : 'CLAIM WINNINGS'}
                      </button>
                    )}
                  </div>
                )
              })}
            </div>

            {betsHasMore && (
              <div style={{ textAlign: 'center', padding: '16px', borderTop: '1px solid var(--border-subtle)' }}>
                <button onClick={onLoadMore} className="btn-secondary" style={{ fontSize: 13, minHeight: 44, padding: '8px 24px' }}>
                  Load More
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

export default function ProfilePage() {
  const navigate = useNavigate()
  const { address, isConnected, disconnect } = useMainWallet()
  const { sessionWallet, hasSessionWallet, createSessionWallet, isCreating, loadBalances, clearSessionWallet } = useSessionWallet()
  const { profile, setShowMintModal, refreshProfile } = useProfile()
  const dataCache = useDataCache()
  const cachedPredictions = dataCache?.allPredictions ?? null

  const [tab, setTab] = useState<'calls' | 'badges'>('calls')
  const [bets, setBets] = useState<DbBet[]>([])
  const [betTitles, setBetTitles] = useState<Record<number, string>>(() => {
    const map: Record<number, string> = {}
    if (cachedPredictions) {
      for (const pr of cachedPredictions) map[pr.id] = pr.title
    }
    return map
  })
  const [betCount, setBetCount] = useState(0)
  const [wins, setWins] = useState(0)
  const [winRatePct, setWinRatePct] = useState(0)
  const [pnl, setPnl] = useState(0)
  const [betsPage, setBetsPage] = useState(0)
  const [betsHasMore, setBetsHasMore] = useState(false)
  const [betsLoaded, setBetsLoaded] = useState(false)
  const [knownBetIds, setKnownBetIds] = useState<Set<number>>(new Set())
  const [knownIdsLoaded, setKnownIdsLoaded] = useState(false)
  const [chainStates, setChainStates] = useState<Record<string, BetChainState>>({})
  const [chainLoading, setChainLoading] = useState(false)
  const [copied, setCopied] = useState(false)
  const [showEdit, setShowEdit] = useState(false)

  const { showPending, showConfirmed, showFailed } = useToast()
  const { playClaimSound } = useSound()
  const [claimingId, setClaimingId] = useState<number | null>(null)

  const wallet = sessionWallet?.address ?? address
  const activeWalletRef = useRef<string | undefined>(wallet)
  const healedIdsRef = useRef<Set<number>>(new Set())
  const cachedPredictionsRef = useRef(cachedPredictions)
  const betTitlesRef = useRef(betTitles)
  const chainStatesRef = useRef(chainStates)
  const lastCheckSigRef = useRef<string>('')

  useEffect(() => {
    chainStatesRef.current = chainStates
  }, [chainStates])

  useEffect(() => {
    cachedPredictionsRef.current = cachedPredictions
    if (cachedPredictions?.length) {
      setBetTitles(prev => {
        const next = { ...prev }
        let changed = false
        for (const pr of cachedPredictions) {
          if (next[pr.id] !== pr.title) {
            next[pr.id] = pr.title
            changed = true
          }
        }
        return changed ? next : prev
      })
    }
  }, [cachedPredictions])

  useEffect(() => {
    betTitlesRef.current = betTitles
  }, [betTitles])

  useEffect(() => {
    activeWalletRef.current = wallet
  }, [wallet])

  useEffect(() => {
    healedIdsRef.current.clear()
  }, [wallet])

  const loadBets = useCallback(async (page: number) => {
    if (!wallet) return
    const walletAddr = wallet
    const from = page * PAGE_SIZE
    const to = from + PAGE_SIZE - 1
    const cacheKey = 'sol_profile_stats_' + walletAddr
    if (page === 0) {
      try {
        const cached = localStorage.getItem(cacheKey)
        if (cached) {
          const { betCount: bc, wins: w, winRate: wr, pnl: p, ts } = JSON.parse(cached) as {
            betCount: number; wins: number; winRate?: number; pnl: number; ts: number
          }
          if (Date.now() - ts < STATS_CACHE_TTL) {
            setBetCount(bc)
            setWins(w)
            if (typeof wr === 'number') setWinRatePct(wr)
            setPnl(p)
          }
        }
      } catch { /* ignore */ }
    }

    const { data } = await supabase
      .from('bets')
      .select('*')
      .eq('wallet_address', walletAddr)
      .order('created_at', { ascending: false })
      .range(from, to)
    if (activeWalletRef.current !== walletAddr) return
    if (!data) {
      if (page === 0) setBetsLoaded(true)
      return
    }

    const betRows = data as DbBet[]
    seedCachedUserBetsFromRows(walletAddr, betRows)

    const knownTitleMap: Record<number, string> = { ...betTitlesRef.current }
    if (cachedPredictionsRef.current) {
      for (const pr of cachedPredictionsRef.current) {
        knownTitleMap[pr.id] = pr.title
      }
    }

    const ids = [...new Set(betRows.map(b => b.prediction_id))]
    const missingTitleIds = ids.filter(id => !knownTitleMap[id])

    const [allIdsRes, lbRes, missingPredsRes] = await Promise.all([
      page === 0
        ? supabase.from('bets').select('prediction_id').eq('wallet_address', walletAddr)
        : Promise.resolve(null),
      page === 0
        ? supabase.from('leaderboard')
            .select('total_calls, wins, total_volume, total_pnl, win_rate')
            .eq('wallet_address', walletAddr)
            .maybeSingle()
        : Promise.resolve(null),
      missingTitleIds.length > 0
        ? supabase.from('predictions_display').select('id,title').in('id', missingTitleIds)
        : Promise.resolve(null),
    ])
    if (activeWalletRef.current !== walletAddr) return

    const fetchedTitleMap: Record<number, string> = {}
    if (missingPredsRes?.data) {
      ;(missingPredsRes.data as { id: number; title: string }[]).forEach(p => {
        fetchedTitleMap[p.id] = p.title
      })
    }
    const mergedTitleMap = { ...knownTitleMap, ...fetchedTitleMap }
    if (Object.keys(mergedTitleMap).length > 0) {
      setBetTitles(prev => ({ ...prev, ...mergedTitleMap }))
    }

    if (page === 0) {
      const { cleanStates, hasUnverified } = pruneStaleChainStates(
        betRows,
        chainStatesRef.current,
        cachedPredictionsRef.current,
      )
      setChainStates(cleanStates)
      if (betRows.length > 0 && hasUnverified) {
        setChainLoading(true)
      }
      setBets(betRows)
      setBetsLoaded(true)
      writeProfileSnapshot(walletAddr, { bets: betRows, titles: mergedTitleMap, chainStates: cleanStates })

      const allIdsData = allIdsRes?.data
      if (allIdsData) {
        setKnownBetIds(new Set(allIdsData.map(r => Number(r.prediction_id))))
        setKnownIdsLoaded(true)
      }
      const allBets = allIdsData ? allIdsData.length : betRows.length

      const lb = lbRes?.data as { total_calls?: number; wins?: number; total_pnl?: number; win_rate?: number } | null | undefined
      if (lb) {
        const nextWr = Number(lb.win_rate ?? 0)
        setBetCount(lb.total_calls ?? allBets)
        setWins(lb.wins ?? 0)
        setWinRatePct(nextWr)
        setPnl(Number(lb.total_pnl ?? 0))
        try { localStorage.setItem(cacheKey, JSON.stringify({ betCount: lb.total_calls ?? allBets, wins: lb.wins ?? 0, winRate: nextWr, pnl: Number(lb.total_pnl ?? 0), ts: Date.now() })) } catch { /* ignore */ }
      } else {
        const { data: allData } = await supabase.from('bets').select('result,amount,payout').eq('wallet_address', walletAddr)
        if (activeWalletRef.current !== walletAddr) return
        if (allData) {
          const rows = allData as { result: string; amount: string; payout: string }[]
          const w = rows.filter(b => b.result === 'won').length
          const l = rows.filter(b => b.result === 'lost').length
          const settled = w + l
          const nextWr = settled > 0 ? Number(((w / settled) * 100).toFixed(2)) : 0
          const p = rows.reduce((s, b) => {
            if (b.result === 'won' && Number(b.payout) > 0) return s + (Number(b.payout) - Number(b.amount))
            if (b.result === 'lost') return s - Number(b.amount)
            return s
          }, 0)
          setBetCount(allBets)
          setWins(w)
          setWinRatePct(nextWr)
          setPnl(p)
          try { localStorage.setItem(cacheKey, JSON.stringify({ betCount: allBets, wins: w, winRate: nextWr, pnl: p, ts: Date.now() })) } catch { /* ignore */ }
        }
      }
    } else {
      setBets(prev => [...prev, ...betRows])
    }
    setBetsHasMore(betRows.length === PAGE_SIZE)
  }, [wallet])

  useEffect(() => {
    const snap = readProfileSnapshot(wallet)
    const cachedStatsKey = wallet ? 'sol_profile_stats_' + wallet : null
    if (cachedStatsKey) {
      try {
        const raw = localStorage.getItem(cachedStatsKey)
        if (raw) {
          const { betCount: bc, wins: w, winRate: wr, pnl: p } = JSON.parse(raw) as {
            betCount: number; wins: number; winRate?: number; pnl: number
          }
          setBetCount(bc ?? 0)
          setWins(w ?? 0)
          if (typeof wr === 'number') setWinRatePct(wr)
          setPnl(p ?? 0)
        } else {
          setBetCount(0); setWins(0); setWinRatePct(0); setPnl(0)
        }
      } catch {
        setBetCount(0); setWins(0); setWinRatePct(0); setPnl(0)
      }
    } else {
      setBetCount(0); setWins(0); setWinRatePct(0); setPnl(0)
    }

    if (snap) {
      const { cleanStates, hasUnverified } = pruneStaleChainStates(
        snap.bets,
        snap.chainStates,
        cachedPredictionsRef.current,
      )
      setBets(snap.bets)
      setBetTitles(prev => ({ ...snap.titles, ...prev }))
      setChainStates(cleanStates)
      setBetsLoaded(true)
      setChainLoading(snap.bets.length > 0 && hasUnverified)
      // If background pre-sync already verified every row, avoid redundant checkClaimable flicker
      lastCheckSigRef.current = hasUnverified
        ? ''
        : snap.bets.map(b => `${b.id}:${b.result}`).join('|')
    } else {
      setBets([])
      setChainStates({})
      setBetsLoaded(false)
      setChainLoading(false)
      lastCheckSigRef.current = ''
    }
    setBetsPage(0)
    setBetsHasMore(false)
    setKnownBetIds(new Set())
    setKnownIdsLoaded(false)
    loadBets(0)
  }, [wallet, loadBets])

  useEffect(() => {
    const onSnapshotUpdated = (e: Event) => {
      const detail = (e as CustomEvent<{ wallet?: string }>).detail
      if (!wallet || (detail?.wallet && detail.wallet !== wallet)) return
      const fresh = readProfileSnapshot(wallet)
      if (!fresh) return
      lastCheckSigRef.current = fresh.bets.map(b => `${b.id}:${b.result}`).join('|')
      setBetTitles(prev => ({ ...prev, ...fresh.titles }))
      setChainStates(fresh.chainStates)
      setBets(fresh.bets)
      setBetsLoaded(true)
      setChainLoading(false)
    }
    window.addEventListener(EVENT_PROFILE_SNAPSHOT_UPDATED, onSnapshotUpdated)
    return () => window.removeEventListener(EVENT_PROFILE_SNAPSHOT_UPDATED, onSnapshotUpdated)
  }, [wallet])

  useEffect(() => {
    const onBetPlaced = () => { void loadBets(0) }
    window.addEventListener(EVENT_BET_PLACED, onBetPlaced)
    return () => window.removeEventListener(EVENT_BET_PLACED, onBetPlaced)
  }, [loadBets])

  useEffect(() => {
    if (!IS_SUPABASE_CONFIGURED || !wallet) return
    let timer: ReturnType<typeof setTimeout> | null = null
    let lastFocus = Date.now()
    const scheduleReload = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { void loadBets(0) }, 300)
    }
    const ch = supabase
      .channel(`profile-bets-${wallet}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'bets', filter: `wallet_address=eq.${wallet}` }, scheduleReload)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'predictions_display' }, scheduleReload)
      .subscribe()

    const onFocus = () => {
      if (Date.now() - lastFocus < 15_000) return
      lastFocus = Date.now()
      void loadBets(0)
    }
    window.addEventListener('focus', onFocus)

    return () => {
      if (timer) clearTimeout(timer)
      window.removeEventListener('focus', onFocus)
      supabase.removeChannel(ch)
    }
  }, [wallet, loadBets])

  const checkClaimable = useCallback(async (betsToCheck: DbBet[]) => {
    if (!wallet) return
    const targetWallet = wallet
    const { hasUnverified } = pruneStaleChainStates(
      betsToCheck,
      chainStatesRef.current,
      cachedPredictionsRef.current,
    )
    if (hasUnverified) {
      setChainLoading(true)
    }
    const map: Record<string, BetChainState> = {}
    const healedUpdates: Record<number, { result: DbBet['result']; payout: number }> = {}
    let healedAny = false
    try {
      await Promise.all(betsToCheck.map(async b => {
        try {
          const summary = await getClaimable(BigInt(b.prediction_id), targetWallet)
          const predStatus = summary.onChainStatus

          if (b.result === 'pending' && summary.hasBet && (summary.claimed || predStatus >= Number(PredictionStatus.YesWins)) && !healedIdsRef.current.has(b.prediction_id)) {
            healedIdsRef.current.add(b.prediction_id)
            if (summary.canClaimRefund || predStatus === Number(PredictionStatus.Refunded)) {
              healedUpdates[b.prediction_id] = { result: 'refunded', payout: Number(b.amount) }
            } else if (summary.canClaimWinnings) {
              healedUpdates[b.prediction_id] = { result: 'won', payout: parseFloat(summary.claimableDisplay || '0') }
            } else if (!summary.claimed) {
              healedUpdates[b.prediction_id] = { result: 'lost', payout: 0 }
            }
            try {
              await invokeSolSync({
                action: 'heal_bet',
                predictionId: b.prediction_id,
                walletAddress: targetWallet,
              })
              healedAny = true
            } catch { /* skip retry loop on transient error */ }
          }

          map[String(b.prediction_id)] = summaryToBetChainState(b, summary)
        } catch { /* ignore */ }
      }))
      if (activeWalletRef.current !== targetWallet) return
      setChainStates(map)
      if (Object.keys(healedUpdates).length > 0) {
        setBets(prev => {
          const next = prev.map(row => {
            const u = healedUpdates[row.prediction_id]
            return u ? { ...row, result: u.result, payout: u.payout } : row
          })
          lastCheckSigRef.current = next.map(r => `${r.id}:${r.result}`).join('|')
          writeProfileSnapshot(targetWallet, { bets: next, chainStates: map })
          return next
        })
      } else {
        writeProfileSnapshot(targetWallet, { chainStates: map })
      }
      if (healedAny) {
        void loadBets(0)
      }
    } finally {
      if (activeWalletRef.current === targetWallet) setChainLoading(false)
    }
  }, [wallet, loadBets])

  useEffect(() => {
    if (bets.length > 0) {
      const sig = bets.map(b => `${b.id}:${b.result}`).join('|')
      if (sig === lastCheckSigRef.current) return
      lastCheckSigRef.current = sig
      checkClaimable(bets)
    } else {
      lastCheckSigRef.current = ''
      setChainStates({})
    }
  }, [bets, checkClaimable])

  // Recover bets placed on-chain whose DB sync was interrupted by network drop / tab close
  useEffect(() => {
    if (!wallet || !betsLoaded || !knownIdsLoaded || !cachedPredictions?.length) return
    let cancelled = false
    const missing = cachedPredictions.filter(p => !knownBetIds.has(p.id) && !healedIdsRef.current.has(p.id))
    if (missing.length === 0) return

    ;(async () => {
      let healedAny = false
      for (const m of missing) {
        if (cancelled) return
        try {
          const betAcc = await getUserBet(BigInt(m.id), wallet)
          if (betAcc && betAcc.amount > 0n) {
            healedIdsRef.current.add(m.id)
            await invokeSolSync({
              action: 'heal_bet',
              predictionId: m.id,
              walletAddress: wallet,
            })
            healedAny = true
          }
        } catch { /* ignore */ }
      }
      if (healedAny && !cancelled) loadBets(0)
    })()
    return () => { cancelled = true }
  }, [wallet, betsLoaded, knownIdsLoaded, knownBetIds, cachedPredictions, loadBets])

  const handleClaim = useCallback(async (predictionId: number, isRefund: boolean = false) => {
    if (!sessionWallet || claimingId !== null) return
    setClaimingId(predictionId)
    showPending(isRefund ? 'Claiming refund...' : 'Claiming winnings...')
    let confirmedOnChain = false
    try {
      const [solBal, hasAta] = await Promise.all([
        getSolBalance(sessionWallet.address),
        ataExists(sessionWallet.address),
      ])
      if (solBal < 50_000n) {
        showFailed('Low SOL balance for network fee. Click "+ Fund" in your Sol Calls Wallet.')
        setClaimingId(null)
        return
      }

      let ixs
      if (isRefund) {
        ixs = await buildClaimRefundIxs({
          bettorSigner: sessionWallet.signer,
          predictionId: BigInt(predictionId),
          includeCreateAta: !hasAta.exists,
        })
      } else {
        const cfg = await getConfig()
        if (!cfg?.treasury) throw new Error('Protocol configuration unavailable on-chain')
        ixs = await buildClaimWinningsIxs({
          bettorSigner: sessionWallet.signer,
          predictionId: BigInt(predictionId),
          treasuryAddress: cfg.treasury,
          includeCreateAta: !hasAta.exists,
        })
      }

      const sig = await sendAndConfirm(sessionWallet.signer, ixs)

      confirmedOnChain = true
      playClaimSound()
      showConfirmed(sig, isRefund ? 'Refund claimed!' : 'Winnings claimed!')

      const walletAddr = sessionWallet.address
      setChainStates(prev => {
        const next = {
          ...prev,
          [String(predictionId)]: {
            claimed: true,
            canClaimWinnings: false,
            canClaimRefund: false,
            claimableAmount: '0',
            onChainStatus: prev[String(predictionId)]?.onChainStatus ?? 0,
          },
        }
        writeProfileSnapshot(walletAddr, { chainStates: next })
        return next
      })
      await invokeSolSync({ action: 'claim', txHash: sig }).catch(() => {})
      invalidateClientCaches(walletAddr)
      await loadBalances()
      await loadBets(0)
    } catch (e: unknown) {
      if (confirmedOnChain) {
        showFailed('Claimed on-chain ✓ — DB sync delayed, will update shortly.')
      } else {
        showFailed(formatSolanaError(e))
      }
    }
    setClaimingId(null)
  }, [sessionWallet, claimingId, loadBalances, loadBets, playClaimSound, showPending, showConfirmed, showFailed])

  const handleDisconnect = async () => {
    await disconnect().catch(() => {})
    clearSessionWallet()
    navigate('/')
  }
  const handleCopy = async () => {
    if (wallet) { await navigator.clipboard.writeText(wallet); setCopied(true); setTimeout(() => setCopied(false), 2000) }
  }
  const winRate = winRatePct.toFixed(0)
  const handleShareStats = () => {
    const text = "I've made " + betCount + " calls on Sol Calls with a " + winRate + "% win rate ⚡\nJoin me: https://sol-calls.vercel.app"
    window.open(buildXShareUrl(text), '_blank')
  }

  const mintedAtDisplay = profile?.minted_at ? formatMonthYear(profile.minted_at) : ''
  const safePfp = safeImageUrl(profile?.pfp_url)

  if (!isConnected) return (<div className="page" style={{ position: 'relative', zIndex: 1, minHeight: '100dvh', display: 'flex', flexDirection: 'column' }}><Navbar /><main style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', width: '100%', padding: '40px 20px' }}><GateConnect /></main><Footer /></div>)
  if (!hasSessionWallet) return (<div className="page" style={{ position: 'relative', zIndex: 1, minHeight: '100dvh', display: 'flex', flexDirection: 'column' }}><Navbar /><main style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', width: '100%', padding: '40px 20px' }}><GateActivate isCreating={isCreating} createSessionWallet={createSessionWallet} onDisconnect={handleDisconnect} /></main><Footer /></div>)
  if (!profile) return (<div className="page" style={{ position: 'relative', zIndex: 1, minHeight: '100dvh', display: 'flex', flexDirection: 'column' }}><Navbar /><main style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', width: '100%', padding: '40px 20px' }}><GateNoProfile onSetUp={() => setShowMintModal(true)} onDisconnect={handleDisconnect} /></main><Footer /></div>)

  const statCards = [
    { label: 'TOTAL CALLS', value: betCount, color: 'var(--text-primary)' },
    { label: 'WINS', value: wins, color: 'var(--yes-color)' },
    { label: 'WIN RATE', value: winRate + '%', color: 'var(--accent-bright)' },
    { label: 'P&L', value: (pnl >= 0 ? '+' : '') + pnl.toFixed(2) + ' USDC', color: pnl >= 0 ? 'var(--yes-color)' : 'var(--no-color)' },
  ]

  return (
    <div className="page" style={{ position: 'relative', zIndex: 1, minHeight: '100dvh', display: 'flex', flexDirection: 'column' }}>
      <div style={{ position: 'fixed', inset: 0, zIndex: 0, pointerEvents: 'none', background: 'radial-gradient(ellipse at 30% 20%, rgba(153,69,255,0.09) 0%, transparent 60%), radial-gradient(ellipse at 70% 80%, rgba(20,241,149,0.05) 0%, transparent 50%)', filter: 'blur(40px)' }} />
      <Navbar />
      <main style={{ maxWidth: 960, margin: '0 auto', padding: '32px 20px 80px', position: 'relative', zIndex: 10, flex: 1, width: '100%' }}>

        <button className="back-btn" style={{ marginBottom: 24 }} onClick={() => navigate('/calls')}>
          <IconArrowLeft size={14} /> Back to Calls
        </button>

        {/* Profile Hero Card */}
        <div className="profile-hero-section profile-glass-panel" style={{ padding: '26px 26px', marginBottom: 22, display: 'flex', alignItems: 'center', gap: 24, flexWrap: 'wrap' }}>
          <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(132deg, rgba(255,255,255,0.06) 0%, rgba(153,69,255,0.06) 35%, transparent 65%)', pointerEvents: 'none', borderRadius: 'inherit' }} />

          {/* Avatar */}
          <div style={{ position: 'relative', flexShrink: 0 }}>
            <div className="profile-avatar-ring" style={{ width: 108, height: 108, borderRadius: '50%', padding: 3, background: 'linear-gradient(135deg, #9945FF, #14F195, transparent)', display: 'inline-block' }}>
              <div style={{ width: '100%', height: '100%', borderRadius: '50%', overflow: 'hidden', background: 'rgba(10,10,10,0.9)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {safePfp
                  ? <img key={safePfp} src={safePfp} alt={profile.name} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} onError={e => { e.currentTarget.style.display = 'none'; const sib = e.currentTarget.nextSibling as HTMLElement; if (sib) sib.style.display = 'flex' }} />
                  : null
                }
                <div style={{ width: '100%', height: '100%', borderRadius: '50%', background: 'linear-gradient(135deg, #9945FF, #0A0A0A)', display: safePfp ? 'none' : 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 38, fontFamily: 'var(--font-display)', fontWeight: 700, color: 'var(--text-primary)' }}>
                  {profile.name?.[0]?.toUpperCase() || '?'}
                </div>
              </div>
            </div>
            <div style={{ position: 'absolute', bottom: 4, right: 4, width: 20, height: 20, borderRadius: '50%', background: '#0A0A0A', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '2px solid #0A0A0A' }}>
              <div style={{ width: 10, height: 10, borderRadius: '50%', background: '#14F195', boxShadow: '0 0 8px rgba(20,241,149,0.8)' }} />
            </div>
          </div>

          {/* Info */}
          <div style={{ flex: 1, minWidth: 200, position: 'relative', zIndex: 1 }}>
            <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(22px, 3vw, 26px)', fontWeight: 700, marginBottom: 2, letterSpacing: '-0.3px' }}>{profile.name}</h1>
            {profile.x_username && (<p style={{ color: 'var(--text-secondary)', fontSize: 13.5, marginBottom: 8 }}>@{profile.x_username}</p>)}
            {profile.bio && (<p style={{ color: 'var(--text-secondary)', fontSize: 13, lineHeight: 1.55, maxWidth: 420, marginBottom: 12 }}>{profile.bio}</p>)}
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, background: 'rgba(255,255,255,0.045)', backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)', padding: '7px 12px', borderRadius: 10, border: '1px solid rgba(255,255,255,0.12)', marginBottom: 8 }}>
              <span className="font-mono" style={{ fontSize: 12, letterSpacing: '0.04em' }}>{shortAddress(wallet ?? '')}</span>
              <button style={{ background: 'none', border: 'none', cursor: 'pointer', color: copied ? '#14F195' : 'var(--text-tertiary)', display: 'inline-flex', alignItems: 'center', padding: 6, minWidth: 38, minHeight: 38, justifyContent: 'center' }} onClick={handleCopy} title="Copy address" aria-label="Copy wallet address">
                {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
              </button>
            </div>
            {mintedAtDisplay && (<div style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>Member since {mintedAtDisplay}</div>)}
          </div>

          {/* Action buttons */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, flexShrink: 0, position: 'relative', zIndex: 1 }}>
            <button onClick={handleShareStats} className="btn-secondary" style={{ fontSize: 13, padding: '8px 14px', minHeight: 42 }}>
              <IconExternalLink size={13} /> Share Stats
            </button>
            <button onClick={() => setShowEdit(true)} className="btn-secondary" style={{ fontSize: 13, padding: '8px 14px', minHeight: 42 }}>
              <IconEdit size={13} /> Edit
            </button>
            <button onClick={handleDisconnect} className="btn-danger" style={{ fontSize: 13, padding: '8px 14px', minHeight: 42 }}>
              Disconnect
            </button>
          </div>
        </div>

        {/* 4 Stat Boxes */}
        <div className="profile-stats-grid" style={{ marginBottom: 26 }}>
          {statCards.map((s, i) => (
            <div
              key={s.label}
              className="profile-stat-card"
              style={{
                background: 'linear-gradient(155deg, rgba(28, 25, 42, 0.52) 0%, rgba(14, 14, 22, 0.64) 100%)',
                backdropFilter: 'blur(18px) saturate(145%)',
                WebkitBackdropFilter: 'blur(18px) saturate(145%)',
                border: '1px solid rgba(255,255,255,0.12)',
                boxShadow: '0 10px 28px rgba(0,0,0,0.42), inset 0 1px 0 rgba(255,255,255,0.12)',
                borderRadius: 14,
                padding: '20px 18px',
                cursor: 'default',
                animation: 'fadeInUp 400ms ease ' + (i * 50) + 'ms backwards',
              }}
            >
              <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.12em', marginBottom: 10, position: 'relative', zIndex: 1 }}>{s.label}</div>
              <div className="font-mono tabular-nums" style={{ fontSize: 'clamp(15px, 2vw, 22px)', fontWeight: 700, color: s.color, lineHeight: 1.1, whiteSpace: 'nowrap', position: 'relative', zIndex: 1 }}>{s.value}</div>
            </div>
          ))}
        </div>

        {/* Tabs */}
        <div style={{ marginBottom: 24 }}>
          <div className="profile-tab-nav">
            {(['calls', 'badges'] as const).map(t => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                className={`profile-tab-btn${tab === t ? ' active' : ''}`}
              >
                {t === 'calls' ? 'My Calls' : 'Badges'}
              </button>
            ))}
          </div>
        </div>

        {tab === 'calls' && (
          <MyCalls
            bets={bets}
            betsLoaded={betsLoaded}
            betTitles={betTitles}
            betsHasMore={betsHasMore}
            chainStates={chainStates}
            chainLoading={chainLoading}
            claimingId={claimingId}
            onClaim={handleClaim}
            onLoadMore={() => { const next = betsPage + 1; setBetsPage(next); loadBets(next) }}
          />
        )}
        {tab === 'badges' && <BadgesTab address={wallet ?? ''} sessionWallet={sessionWallet} betCount={betCount} />}
      </main>

      <Footer />

      <EditProfileModal isOpen={showEdit} onClose={() => { setShowEdit(false); refreshProfile() }} initialName={profile.name} initialBio={profile.bio ?? ''} initialX={profile.x_username ?? ''} initialPfpUrl={profile.pfp_url ?? ''} />

      <style>{`
        @keyframes fadeInUp { from { opacity: 0; transform: translateY(16px); } to { opacity: 1; transform: none; } }
        @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
        @keyframes pulse-dot { 0%, 100% { box-shadow: 0 0 0 0 rgba(20,241,149,0.6); } 50% { box-shadow: 0 0 0 5px rgba(20,241,149,0); } }
      `}</style>
    </div>
  )
}
