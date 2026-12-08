import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMainWallet } from '../hooks/useMainWallet'
import { useSessionWallet } from '../contexts/SessionWalletContext'
import { useProfile } from '../contexts/ProfileContext'
import { useToast } from '../contexts/ToastContext'
import { supabase, type DbPrediction } from '../lib/supabase'
import { invokeSolSync, invalidateClientCaches } from '../lib/solSync'
import { getCachedUserBet, setCachedUserBet, type CachedUserBet } from '../lib/userBetCache'
import {
  ataExists,
  buildPlaceBetIxs,
  formatBaseUnits,
  formatSolanaError,
  getPrediction,
  getSolBalance,
  getUsdcBalance,
  getUserBet,
  parseUsdcToRaw,
  sendAndConfirm,
} from '../solana'
import { PredictionStatus } from '../solana/generated/src/generated'
import { EVENT_BET_PLACED, MIN_BET_DISPLAY, USDC_DECIMALS } from '../constants'
import { getExplorerAddressUrl, getExplorerTxUrl } from '../config'
import { calcOdds, validateBetAmount, safeImageUrl } from '../utils/format'
import { IconArrowRight, IconCheck, IconExternalLink, IconLock, IconRefund, IconSparkle, IconTrophy, IconXMark } from './Icons'

interface Props {
  prediction: DbPrediction
  onUpdate?: () => void
}

// -- DescriptionText -----------------------------------------------------------
function DescriptionText({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false)
  if (!text) return null
  const isLong = text.length > 150 || text.split('\n').length > 3
  const display = !isLong || expanded ? text : text.slice(0, 150).trim() + '... '
  return (
    <div style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
      <span>{display}</span>
      {isLong && (
        <button
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); setExpanded(v => !v) }}
          style={{ background: 'none', border: 'none', color: 'var(--accent-bright)', fontSize: 12, fontWeight: 600, cursor: 'pointer', marginLeft: 4, padding: 0 }}
        >
          {expanded ? 'Show less' : 'Read more'}
        </button>
      )}
    </div>
  )
}

// -- Helpers -------------------------------------------------------------------
function formatDeadlinePill(d: Date): string {
  const day = d.getDate()
  const mod100 = day % 100
  const suffix = mod100 >= 11 && mod100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][day % 10] ?? 'th')
  const month = d.toLocaleDateString('en-US', { month: 'short' })
  const yr = String(d.getFullYear()).slice(-2)
  return `Deadline By ${day}${suffix} ${month}, ${yr}`
}

// -- RealTimeLabel ------------------------------------------------------------
function RealTimeLabel() {
  const [hovered, setHovered] = useState(false)

  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        position: 'relative',
        cursor: 'help',
      }}
      onClick={() => setHovered(h => !h)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {/* ? badge on the left side of Real-time */}
      <span
        style={{
          width: 15,
          height: 15,
          borderRadius: '50%',
          background: hovered ? 'rgba(255, 255, 255, 0.14)' : 'rgba(255, 255, 255, 0.06)',
          border: `1px solid ${hovered ? 'rgba(255, 255, 255, 0.42)' : 'rgba(255, 255, 255, 0.22)'}`,
          color: hovered ? '#FFFFFF' : 'var(--text-secondary)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          userSelect: 'none',
          cursor: 'help',
          transition: 'all 150ms ease',
        }}
      >
        <svg
          width="10"
          height="10"
          viewBox="0 0 16 16"
          fill="currentColor"
          style={{ display: 'block' }}
        >
          <path
            fillRule="evenodd"
            d="M4.475 5.458c-.284 0-.514-.237-.47-.517C4.28 3.24 5.576 2 7.825 2c2.25 0 3.767 1.36 3.767 3.215 0 1.344-.665 2.288-1.79 2.973-1.1.659-1.414 1.118-1.414 2.01v.03a.5.5 0 0 1-.5.5h-.77a.5.5 0 0 1-.5-.495l-.003-.205c0-1.282.59-2.072 1.76-2.776 1.055-.63 1.488-1.272 1.488-2.037 0-1.258-.946-2.03-2.336-2.03-1.402 0-2.222.846-2.42 2.03a.502.502 0 0 1-.497.438H4.475zM7.5 12.5a1 1 0 1 1 0 2 1 1 0 0 1 0-2z"
          />
        </svg>
      </span>

      {/* Real-time label */}
      <span className="font-mono" style={{ fontSize: 14, color: 'var(--text-primary)', fontWeight: 600 }}>
        Real-time
      </span>

      {/* Frosted glass popover */}
      {hovered && (
        <div className="realtime-popover">
          {/* Caret */}
          <div
            style={{
              position: 'absolute',
              bottom: -5,
              right: 86,
              width: 9,
              height: 9,
              background: 'rgba(18, 19, 28, 0.85)',
              borderRight: '1px solid rgba(255, 255, 255, 0.18)',
              borderBottom: '1px solid rgba(255, 255, 255, 0.18)',
              transform: 'rotate(45deg)',
            }}
          />
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              marginBottom: 8,
              paddingBottom: 8,
              borderBottom: '1px solid rgba(255, 255, 255, 0.12)',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: 'var(--sol-green)',
                  boxShadow: '0 0 8px rgba(20, 241, 149, 0.72)',
                  display: 'inline-block',
                  flexShrink: 0,
                }}
              />
              <span style={{ fontFamily: 'var(--font-card-title)', fontSize: 12.5, fontWeight: 700, color: '#FFFFFF', letterSpacing: '-0.01em' }}>
                Real-time monitoring
              </span>
            </span>
            <span
              className="font-mono"
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                letterSpacing: '0.08em',
                padding: '2px 6px',
                borderRadius: 999,
                background: 'rgba(20, 241, 149, 0.12)',
                border: '1px solid rgba(20, 241, 149, 0.3)',
                color: '#14F195',
              }}
            >
              LIVE
            </span>
          </div>
          <p style={{ margin: 0, fontFamily: 'var(--font-card-desc)', fontSize: 12, color: 'rgba(228, 228, 236, 0.88)', lineHeight: 1.55 }}>
            Continuously monitored and resolves the instant the triggering condition occurs.
          </p>
        </div>
      )}
    </div>
  )
}

export default function PredictionCard({ prediction: p, onUpdate }: Props) {
  const navigate = useNavigate()
  const { address, isConnected } = useMainWallet()
  const { setShowMintModal, profile, profileLoading, refreshProfile } = useProfile()
  const { sessionWallet, hasSessionWallet, minBetSolLamports, createSessionWallet, loadBalances } = useSessionWallet()
  const { showPending, showConfirmed, showFailed } = useToast()

  const [betSide, setBetSide] = useState<'YES' | 'NO' | null>(null)
  const [betAmount, setBetAmount] = useState('')
  const [placing, setPlacing] = useState(false)

  const activeWalletAddr = sessionWallet?.address ?? address
  const [bettingLocked, setBettingLocked] = useState(false)
  const [onChainStatus, setOnChainStatus] = useState<number | null>(null)
  const [userBet, setUserBet] = useState<CachedUserBet | null>(() => getCachedUserBet(activeWalletAddr, p.id))
  const [livePool, setLivePool] = useState<{ yes: number; no: number } | null>(null)
  const [imgError, setImgError] = useState(false)
  const [imgLoaded, setImgLoaded] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  const betInsertedRef = useRef(false)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const safeBanner = safeImageUrl(p.banner_url)

  useEffect(() => {
    setImgError(false)
    if (imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth > 0) {
      setImgLoaded(true)
    } else {
      setImgLoaded(false)
    }
  }, [safeBanner])
  useEffect(() => { setLivePool(null) }, [p.id])

  const yes = livePool ? Math.max(livePool.yes, Number(p.yes_pool ?? 0)) : Number(p.yes_pool ?? 0)
  const no = livePool ? Math.max(livePool.no, Number(p.no_pool ?? 0)) : Number(p.no_pool ?? 0)
  const { yesPct, noPct, yesMulti, noMulti } = calcOdds(yes, no)
  const totalPool = (yes + no).toFixed(1)

  const effectiveYesWins = p.status === 'yes_wins' || onChainStatus === PredictionStatus.YesWins
  const effectiveNoWins  = p.status === 'no_wins'  || onChainStatus === PredictionStatus.NoWins
  const isSettled        = effectiveYesWins || effectiveNoWins
  const isRefunded       = p.status === 'refunded' || onChainStatus === PredictionStatus.Refunded
  const isFinished       = isSettled || isRefunded
  const isOpen           = !isFinished && p.status === 'open' && onChainStatus !== PredictionStatus.Locked
  const isLocked         = !isFinished && (p.status === 'locked' || onChainStatus === PredictionStatus.Locked)

  const deadlineDate = p.deadline ? new Date(p.deadline) : null
  const hasRealDeadline = Boolean(
    !p.no_deadline && deadlineDate && !Number.isNaN(deadlineDate.getTime()) && deadlineDate.getFullYear() < 2090
  )
  const deadlineMs = deadlineDate && !Number.isNaN(deadlineDate.getTime()) ? deadlineDate.getTime() : Infinity

  // Live clock tick so open cards lock cleanly when deadline arrives
  useEffect(() => {
    if (!isOpen || !p.deadline) return
    const t = setInterval(() => setNow(Date.now()), 10_000)
    return () => clearInterval(t)
  }, [isOpen, p.deadline])

  useEffect(() => {
    if (!p.id) return
    let cancelled = false
    const wallet = activeWalletAddr

    // Seed synchronously from cache so navigating back never flashes Bet YES/NO buttons
    betInsertedRef.current = false
    setBetSide(null)
    setBetAmount('')
    setOnChainStatus(null)
    setUserBet(getCachedUserBet(wallet, p.id))

    const loadChainData = async () => {
      const predPromise = getPrediction(BigInt(p.id)).catch(() => null)
      const betPromise = wallet
        ? getUserBet(BigInt(p.id), wallet)
            .then(res => ({ ok: true as const, res }))
            .catch(() => ({ ok: false as const, res: null }))
        : Promise.resolve({ ok: true as const, res: null })

      const [predData, betOutcome] = await Promise.all([predPromise, betPromise])
      if (cancelled) return

      if (predData) {
        const statusNum = Number(predData.status)
        setOnChainStatus(statusNum)
        const nowSec = BigInt(Math.floor(Date.now() / 1000))
        setBettingLocked(predData.status !== PredictionStatus.Open || nowSec >= predData.deadline)
      }

      if (wallet && !betInsertedRef.current) {
        if (betOutcome.ok) {
          const betRes = betOutcome.res
          if (betRes && Number(betRes.side) > 0 && betRes.amount > 0n) {
            const cached = getCachedUserBet(wallet, p.id)
            const nextBet: CachedUserBet = {
              side: Number(betRes.side) === 1 ? 'YES' : 'NO',
              amount: Number(formatBaseUnits(betRes.amount, USDC_DECIMALS, 6)),
              ...(cached?.txHash ? { txHash: cached.txHash } : {}),
            }
            setUserBet(nextBet)
            setCachedUserBet(wallet, p.id, nextBet)
          } else {
            setUserBet(null)
            setCachedUserBet(wallet, p.id, null)
          }
        } else {
          // Fall back to DB row only when on-chain read fails
          supabase.from('bets').select('side,amount,tx_hash').eq('prediction_id', p.id)
            .eq('wallet_address', wallet).maybeSingle()
            .then(({ data }) => {
              if (cancelled || !data || betInsertedRef.current) return
              const sideUpper = String(data.side || '').toUpperCase() === 'YES' ? 'YES' : 'NO'
              const nextBet: CachedUserBet = {
                side: sideUpper,
                amount: Number(data.amount),
                ...(data.tx_hash ? { txHash: String(data.tx_hash) } : {}),
              }
              setUserBet(nextBet)
              setCachedUserBet(wallet, p.id, nextBet)
            })
        }
      }
    }
    loadChainData()

    return () => { cancelled = true }
  }, [p.id, p.status, activeWalletAddr])

  const nearDeadline = isOpen && now >= deadlineMs
  const locked = isLocked || bettingLocked || nearDeadline
  const isLive = isOpen && !locked
  const showBetButtons = isOpen && !locked && !userBet
  const byDeadlineLabel = hasRealDeadline && deadlineDate ? formatDeadlinePill(deadlineDate) : null

  const calcPayout = () => {
    const amt = parseFloat(betAmount)
    if (!amt || !betSide) return null
    const mySide = betSide === 'YES' ? yes : no
    const total = yes + no
    if (mySide + amt === 0) return null
    const gross = (amt * (total + amt)) / (mySide + amt)
    const profit = Math.max(0, gross - amt)
    const net = gross - profit * 0.03 // 3% protocol fee on profit only
    return net.toFixed(2)
  }

  const handleSelectSide = async (s: 'YES' | 'NO') => {
    if (!isConnected) {
      window.dispatchEvent(new Event('sol_open_connect_modal'))
      return
    }
    let activeSession = sessionWallet
    if (!hasSessionWallet || !activeSession) {
      try {
        activeSession = await createSessionWallet()
      } catch {
        return
      }
    }
    if (!activeSession) return

    let resolvedProfile = profile
    if (!resolvedProfile && (profileLoading || !sessionWallet)) {
      resolvedProfile = await refreshProfile(activeSession).catch(() => null)
    }
    if (!resolvedProfile) {
      setShowMintModal(true)
      return
    }
    setBetSide(s)
  }

  const handleCancelBet = () => {
    setBetSide(null)
    setBetAmount('')
  }

  const handleConfirmBet = async () => {
    if (!isConnected) {
      window.dispatchEvent(new Event('sol_open_connect_modal'))
      return
    }
    let activeWallet = sessionWallet
    if (!activeWallet) {
      try {
        activeWallet = await createSessionWallet()
      } catch {
        return
      }
    }
    if (!activeWallet || !betSide || !betAmount) return
    const err = validateBetAmount(betAmount)
    if (err) { showFailed(err); return }
    if (betInsertedRef.current) return
    setPlacing(true)
    showPending('Placing call...')
    try {
      const rawAmount = parseUsdcToRaw(betAmount.trim())

      // Pre-flight checks: live USDC balance + SOL balance (network fees & Bet PDA rent)
      const [liveUsdc, liveSol, hasAta] = await Promise.all([
        getUsdcBalance(activeWallet.address),
        getSolBalance(activeWallet.address),
        ataExists(activeWallet.address),
      ])

      if (liveUsdc < rawAmount) {
        const balFmt = formatBaseUnits(liveUsdc, USDC_DECIMALS, 2)
        const needFmt = formatBaseUnits(rawAmount, USDC_DECIMALS, 2)
        showFailed(`Insufficient USDC. Need ${needFmt} USDC, you have ${balFmt} USDC.`)
        setPlacing(false)
        return
      }

      if (liveSol < minBetSolLamports) {
        showFailed('Low SOL balance for network fees. Click "+ Fund" in your Sol Calls Wallet.')
        setPlacing(false)
        return
      }

      const sideNum: 1 | 2 = betSide === 'YES' ? 1 : 2
      const ixs = await buildPlaceBetIxs({
        bettorSigner: activeWallet.signer,
        predictionId: BigInt(p.id),
        side: sideNum,
        amountRaw: rawAmount,
        includeCreateAta: !hasAta,
      })

      const sig = await sendAndConfirm(activeWallet.signer, ixs)

      // TX confirmed on-chain — update UI instantaneously without blocking on DB/RPC sync
      betInsertedRef.current = true
      const placedAmount = betAmount
      const placedSide = betSide
      const amtFloat = parseFloat(placedAmount)
      const wallet = activeWallet.address

      const optimisticPool = {
        yes: placedSide === 'YES' ? yes + amtFloat : yes,
        no: placedSide === 'NO' ? no + amtFloat : no,
      }
      const nextBet: CachedUserBet = { side: placedSide, amount: amtFloat, txHash: sig }

      setLivePool(optimisticPool)
      setUserBet(nextBet)
      setCachedUserBet(wallet, p.id, nextBet)
      setBetAmount('')
      setBetSide(null)
      setPlacing(false)
      showConfirmed(sig, `Call placed! ${placedAmount} USDC on ${placedSide}`)
      window.dispatchEvent(new Event(EVENT_BET_PLACED))

      // Reconcile on-chain pool, wallet balance, and Supabase DB in the background
      void (async () => {
        const balancePromise = loadBalances().catch(() => {})
        const predPromise = getPrediction(BigInt(p.id)).then(freshPred => {
          if (freshPred) {
            setLivePool({
              yes: Math.max(optimisticPool.yes, Number(formatBaseUnits(freshPred.yesPool, USDC_DECIMALS, 6))),
              no: Math.max(optimisticPool.no, Number(formatBaseUnits(freshPred.noPool, USDC_DECIMALS, 6))),
            })
          }
        }).catch(() => {})

        const syncPromise = (async () => {
          try {
            await invokeSolSync({ action: 'bet', txHash: sig })
          } catch {
            await new Promise(r => setTimeout(r, 900))
            await invokeSolSync({ action: 'bet', txHash: sig }).catch(() => {})
          }
        })()

        await Promise.all([balancePromise, predPromise, syncPromise])
        invalidateClientCaches(wallet)
        window.dispatchEvent(new Event(EVENT_BET_PLACED))
        await Promise.resolve(onUpdate?.()).catch(() => {})
      })()
      return
    } catch (e: unknown) {
      if (!betInsertedRef.current) {
        showFailed(formatSolanaError(e))
      }
    }
    setPlacing(false)
  }

  const payout = calcPayout()

  return (
    <div className={`prediction-card ${isLive ? 'prediction-card-live' : ''}`}>
      {/* -- Banner image -- */}
      <div
        className="prediction-card-banner"
        style={safeBanner && !imgError && !imgLoaded ? { minHeight: 176 } : undefined}
      >
        {safeBanner && !imgError ? (
          <img
            ref={imgRef}
            src={safeBanner}
            alt={p.title}
            loading="eager"
            decoding="async"
            onLoad={() => setImgLoaded(true)}
            onError={() => { setImgError(true); setImgLoaded(true) }}
          />
        ) : (
          <div
            className="prediction-card-banner-fallback"
            style={{
              background: 'radial-gradient(circle at 22% 28%, rgba(153,69,255,0.24), transparent 56%), radial-gradient(circle at 82% 72%, rgba(20,241,149,0.14), transparent 56%), #09090d',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              color: 'rgba(192, 132, 252, 0.55)',
            }}
          >
            <IconSparkle size={38} />
          </div>
        )}
        <div className="prediction-card-banner-scrim" />

        {/* Status badge top-left */}
        <div style={{ position: 'absolute', top: 14, left: 14, zIndex: 2 }}>
          {isSettled ? (
            <span className={`status-pill ${effectiveYesWins ? 'status-settled-yes' : 'status-settled-no'}`}>
              {effectiveYesWins ? <><IconCheck size={11} /> YES WINS</> : <><IconXMark size={11} /> NO WINS</>}
            </span>
          ) : isRefunded ? (
            <span className="status-pill status-refunded">REFUNDED</span>
          ) : locked ? (
            <span className="status-pill status-locked"><IconLock size={11} /> Locked</span>
          ) : (
            <span className="status-pill status-live">
              <span className="live-dot" />
              LIVE
            </span>
          )}
        </div>

        {/* Cutoff deadline pill top-right ("By <Date>" = before that date starts) */}
        {byDeadlineLabel && (
          <div
            className="font-mono"
            title="Resolves before this date starts"
            style={{
              position: 'absolute', top: 14, right: 14, zIndex: 2,
              padding: '4px 10px', borderRadius: 999,
              background: 'rgba(8, 8, 12, 0.72)',
              border: '1px solid rgba(255, 255, 255, 0.14)',
              backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)',
              color: 'rgba(255, 255, 255, 0.9)',
              fontSize: 11, fontWeight: 600, letterSpacing: '0.03em',
              maxWidth: 'calc(100% - 120px)', overflow: 'hidden', textOverflow: 'ellipsis',
              whiteSpace: 'nowrap', pointerEvents: 'none',
            }}
          >
            {byDeadlineLabel}
          </div>
        )}
      </div>

      {/* -- Card body -- */}
      <div className="prediction-card-body">
        {/* Title & Description */}
        <div>
          <div className="prediction-card-title" style={{ marginBottom: 6 }}>{p.title}</div>
          {p.description && (
            <div className="prediction-card-desc">
              <DescriptionText text={p.description} />
            </div>
          )}
        </div>

        {/* Minimalist Pool Total + Resolution Strip */}
        <div className="prediction-meta-strip">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-tertiary)', letterSpacing: '0.09em', textTransform: 'uppercase' }}>
              Pool Total
            </span>
            <span className="font-mono tabular-nums" style={{ fontSize: 20, fontWeight: 700, color: 'var(--text-primary)', lineHeight: 1.15 }}>
              {totalPool} <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-secondary)' }}>USDC</span>
            </span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, textAlign: 'right', alignItems: 'flex-end' }}>
            {isFinished ? (
              <>
                <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-tertiary)', letterSpacing: '0.09em', textTransform: 'uppercase' }}>Settled</span>
                <span className="font-mono tabular-nums" style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                  {p.settled_at ? new Date(p.settled_at).toLocaleDateString() : '—'}
                </span>
              </>
            ) : locked ? (
              <>
                <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-tertiary)', letterSpacing: '0.09em', textTransform: 'uppercase' }}>Status</span>
                <span className="font-mono" style={{ fontSize: 12.5, color: 'var(--no-color)', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <IconLock size={12} /> BETS CLOSED
                </span>
              </>
            ) : (
              <>
                <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-tertiary)', letterSpacing: '0.09em', textTransform: 'uppercase' }}>Resolves</span>
                <RealTimeLabel />
              </>
            )}
          </div>
        </div>

        {/* Your Bet Indicator (if bet already placed) */}
        {userBet && (() => {
          const isYesBet = String(userBet.side).toUpperCase() === 'YES'
          return (
            <div style={{
              background: isYesBet ? 'rgba(20, 241, 149, 0.07)' : 'rgba(248, 113, 113, 0.07)',
              border: `1px solid ${isYesBet ? 'rgba(20, 241, 149, 0.28)' : 'rgba(248, 113, 113, 0.28)'}`,
              borderRadius: 10, padding: '10px 14px', fontSize: 13,
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
            }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, color: 'var(--text-secondary)' }}>
                <IconCheck size={13} color={isYesBet ? '#14F195' : '#f87171'} />
                <span>You called</span>
                <strong style={{ color: isYesBet ? '#14F195' : '#f87171' }}>
                  {String(userBet.side).toUpperCase()}
                </strong>
              </span>
              <span className="font-mono tabular-nums" style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-primary)' }}>
                {Number(userBet.amount).toFixed(2)} USDC
              </span>
            </div>
          )
        })()}

        {/* ── YES / NO section ── */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
          {/* Minimalist Probability Split Bar */}
          <div className="prediction-split-bar" aria-label={`Market odds: YES ${yesPct}%, NO ${noPct}%`}>
            <div className="prediction-split-yes" style={{ width: `${yesPct}%` }} />
            <div className="prediction-split-no" style={{ width: `${noPct}%` }} />
          </div>

          {/* Odds row — clickable when live */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <button
              type="button"
              disabled={!showBetButtons}
              onClick={() => showBetButtons && handleSelectSide('YES')}
              className={`prediction-side-tile prediction-side-tile-yes ${showBetButtons ? 'interactive' : ''} ${betSide === 'YES' ? 'selected' : ''}`}
              style={{ width: '100%', cursor: showBetButtons ? 'pointer' : 'default' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: '#14F195', letterSpacing: '0.1em' }}>YES</span>
                <span className="font-mono tabular-nums" style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-tertiary)' }}>{yesMulti}</span>
              </div>
              <div className="font-mono tabular-nums" style={{ fontSize: 26, fontWeight: 700, color: 'var(--text-primary)', lineHeight: 1.1 }}>{yesPct}%</div>
              <div className="font-mono tabular-nums" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 5 }}>{yes.toFixed(1)} USDC</div>
            </button>

            <button
              type="button"
              disabled={!showBetButtons}
              onClick={() => showBetButtons && handleSelectSide('NO')}
              className={`prediction-side-tile prediction-side-tile-no ${showBetButtons ? 'interactive' : ''} ${betSide === 'NO' ? 'selected' : ''}`}
              style={{ width: '100%', cursor: showBetButtons ? 'pointer' : 'default' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: '#f87171', letterSpacing: '0.1em' }}>NO</span>
                <span className="font-mono tabular-nums" style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-tertiary)' }}>{noMulti}</span>
              </div>
              <div className="font-mono tabular-nums" style={{ fontSize: 26, fontWeight: 700, color: 'var(--text-primary)', lineHeight: 1.1 }}>{noPct}%</div>
              <div className="font-mono tabular-nums" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 5 }}>{no.toFixed(1)} USDC</div>
            </button>
          </div>

          {/* Bet buttons row — always visible when open & no side selected yet */}
          {!betSide && showBetButtons && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <button className="btn-stitch-yes" onClick={() => handleSelectSide('YES')}>
                Bet YES
              </button>
              <button className="btn-stitch-no" onClick={() => handleSelectSide('NO')}>
                Bet NO
              </button>
            </div>
          )}

          {/* Amount input — full width below both columns when a side is picked */}
          {betSide && (
            <div style={{
              background: 'rgba(20, 18, 28, 0.62)',
              backdropFilter: 'blur(16px)',
              WebkitBackdropFilter: 'blur(16px)',
              border: `1.5px solid ${betSide === 'YES' ? 'rgba(20,241,149,0.58)' : 'rgba(248,113,113,0.58)'}`,
              boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.1)',
              borderRadius: 12, padding: '16px', display: 'flex', flexDirection: 'column', gap: 10,
            }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: betSide === 'YES' ? '#14F195' : '#f87171', letterSpacing: '0.05em' }}>
                Calling {betSide} — enter amount
              </div>
              <input
                className="bet-input-field" type="number" value={betAmount}
                onChange={e => setBetAmount(e.target.value)}
                placeholder={`Amount in USDC (min ${MIN_BET_DISPLAY})`} min={MIN_BET_DISPLAY} step="0.1" autoFocus
              />
              <div style={{ display: 'flex', gap: 6 }}>
                {['0.5', '1', '5', '10'].map(v => (
                  <button
                    key={v}
                    type="button"
                    className={`bet-quick-chip ${betSide === 'YES' ? 'bet-quick-chip-yes' : 'bet-quick-chip-no'}`}
                    onClick={() => setBetAmount(a => String((parseFloat(a || '0') + parseFloat(v)).toFixed(1)))}
                  >
                    +{v}
                  </button>
                ))}
              </div>
              {payout && (
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', padding: '8px 10px', background: 'rgba(0,0,0,0.45)', borderRadius: 8, border: '1px solid var(--sol-border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4 }}>
                  <span>Est. payout</span>
                  <span className="tabular-nums" style={{ color: betSide === 'YES' ? '#14F195' : '#f87171', fontFamily: 'var(--font-mono)', fontWeight: 700 }}>{payout} USDC</span>
                </div>
              )}
              <div style={{ display: 'flex', gap: 8 }}>
                <button onClick={handleCancelBet} className="btn-secondary" style={{ flex: 1, minHeight: 44 }} disabled={placing}>Cancel</button>
                <button
                  onClick={handleConfirmBet}
                  disabled={placing || !betAmount || parseFloat(betAmount) <= 0}
                  className="btn-primary"
                  style={{
                    flex: 2, fontWeight: 700, minHeight: 44,
                    background: betSide === 'YES' ? 'var(--sol-green)' : '#ef4444',
                    color: betSide === 'YES' ? '#000000' : '#FFFFFF',
                    border: 'none',
                  }}
                >
                  {placing ? 'Placing…' : `Confirm ${betSide}`}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Settled / Refunded banner */}
        {isFinished && (
          <div style={{
            marginTop: 4, padding: '16px 18px', borderRadius: 14, textAlign: 'center',
            background: isRefunded ? 'rgba(161,161,170,0.08)' : effectiveYesWins ? 'rgba(20,241,149,0.1)' : 'rgba(248,113,113,0.1)',
            border: `1px solid ${isRefunded ? 'var(--sol-border)' : effectiveYesWins ? 'rgba(20,241,149,0.36)' : 'rgba(248,113,113,0.36)'}`,
            display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'center',
          }}>
            <div style={{
              fontFamily: 'var(--font-display)', fontSize: 15, fontWeight: 700,
              color: isRefunded ? '#A1A1AA' : effectiveYesWins ? '#14F195' : '#f87171',
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 7,
            }}>
              {isRefunded ? <><IconRefund size={15} /> MARKET REFUNDED</> : effectiveYesWins ? <><IconTrophy size={15} /> YES SIDE WINS</> : <><IconXMark size={15} /> NO SIDE WINS</>}
            </div>
            <button
              type="button"
              onClick={() => navigate('/profile')}
              style={{
                background: 'transparent',
                border: 'none',
                padding: '4px 10px',
                minHeight: 34,
                color: isRefunded ? '#d4d4d8' : effectiveYesWins ? '#e9d5ff' : '#fbcfe8',
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
              }}
            >
              <span>Go to your Profile</span>
              <IconArrowRight size={14} />
            </button>
          </div>
        )}

        {userBet && (userBet.txHash || activeWalletAddr) && (
          <a
            href={userBet.txHash ? getExplorerTxUrl(userBet.txHash) : getExplorerAddressUrl(activeWalletAddr ?? '')}
            target="_blank"
            rel="noopener noreferrer"
            className="explorer-link-pill"
          >
            <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--sol-gradient)', flexShrink: 0 }} />
            <span>View on Solana Explorer</span>
            <IconExternalLink size={12} />
          </a>
        )}
      </div>
    </div>
  )
}
