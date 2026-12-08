import { useState, useEffect, useCallback, useRef } from 'react'
import { type SessionWallet } from '../contexts/SessionWalletContext'
import { useToast } from '../contexts/ToastContext'
import {
  buildMintBadgeIx,
  formatSolanaError,
  getBadges,
  getSolBalance,
  sendAndConfirm,
} from '../solana'
import { invokeSolSync } from '../lib/solSync'
import { EVENT_BET_PLACED } from '../constants'
import { buildXShareUrl } from '../utils/format'
import { IconAward, IconCrown, IconRadar, IconSparkle } from './Icons'

interface Props {
  address: string
  sessionWallet: SessionWallet | null
  betCount: number
}

// Sol Calls theme badge metadata:
// Starter: Solana Cyan (#03E1FF)
// Caller: Solana Purple (#9945FF)
// Oracle: Soft Violet (#C4B5FD)
// OG: Solana Green (#14F195)
const BADGES = [
  { id: 0, name: 'Starter', threshold: 1,   desc: 'Made your first call on Sol Calls.',               color: '#03E1FF', colorRgb: '3, 225, 255'  },
  { id: 1, name: 'Caller',  threshold: 10,  desc: 'Placed 10 calls. You know the game.',              color: '#9945FF', colorRgb: '153, 69, 255' },
  { id: 2, name: 'Oracle',  threshold: 100, desc: 'Placed 100 calls. The arena trusts your conviction.', color: '#C4B5FD', colorRgb: '196, 181, 253' },
  { id: 3, name: 'OG',      threshold: 500, desc: 'Placed 500 calls. A legend of Sol Calls.',         color: '#14F195', colorRgb: '20, 241, 149' },
]

function BadgeGlyph({ id, size = 30 }: { id: number; size?: number }) {
  switch (id) {
    case 0:
      return <IconSparkle size={size} />
    case 1:
      return <IconRadar size={size} />
    case 2:
      return <IconAward size={size} />
    default:
      return <IconCrown size={size} />
  }
}

const BADGES_CACHE_PREFIX = 'sol_badges_'

function readBadgesSnapshot(wallet: string | null): { mintedIds: number[]; betCount: number } | null {
  if (!wallet) return null
  try {
    const raw = localStorage.getItem(BADGES_CACHE_PREFIX + wallet)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { mintedIds?: number[]; betCount?: number }
    if (!Array.isArray(parsed.mintedIds) || typeof parsed.betCount !== 'number') return null
    return { mintedIds: parsed.mintedIds, betCount: parsed.betCount }
  } catch {
    return null
  }
}

function writeBadgesSnapshot(wallet: string | null, mintedIds: Set<number>, betCount: number): void {
  if (!wallet) return
  try {
    localStorage.setItem(
      BADGES_CACHE_PREFIX + wallet,
      JSON.stringify({ mintedIds: [...mintedIds], betCount, ts: Date.now() }),
    )
  } catch { /* storage full */ }
}

export default function BadgesTab({ address, sessionWallet }: Props) {
  const { showPending, showConfirmed, showFailed } = useToast()
  const activeWallet = sessionWallet?.address ?? (address || null)
  const initialSnap = readBadgesSnapshot(activeWallet)
  const [mintedIds, setMintedIds] = useState<Set<number>>(() => new Set(initialSnap?.mintedIds ?? []))
  const [onChainBets, setOnChainBets] = useState<number>(() => initialSnap?.betCount ?? 0)
  const [minting, setMinting] = useState<number | null>(null)
  const [loading, setLoading] = useState(() => !initialSnap)

  const activeWalletRef = useRef<string | null>(activeWallet)

  useEffect(() => {
    activeWalletRef.current = activeWallet
  }, [activeWallet])

  const loadData = useCallback(async (silent = false) => {
    const targetWallet = activeWallet
    if (!targetWallet) {
      setMintedIds(new Set())
      setOnChainBets(0)
      setLoading(false)
      return
    }
    if (!silent) setLoading(true)
    try {
      const summary = await getBadges(targetWallet)
      if (activeWalletRef.current !== targetWallet) return
      setMintedIds(summary.mintedIds)
      setOnChainBets(summary.betCount)
      writeBadgesSnapshot(targetWallet, summary.mintedIds, summary.betCount)
    } catch {
      /* ignore */
    } finally {
      if (!silent && activeWalletRef.current === targetWallet) setLoading(false)
    }
  }, [activeWallet])

  useEffect(() => {
    const snap = readBadgesSnapshot(activeWallet)
    if (snap) {
      setMintedIds(new Set(snap.mintedIds))
      setOnChainBets(snap.betCount)
      setLoading(false)
      void loadData(true)
    } else {
      setMintedIds(new Set())
      setOnChainBets(0)
      void loadData(false)
    }
  }, [activeWallet, loadData])

  useEffect(() => {
    const onBetPlaced = () => { void loadData(true) }
    window.addEventListener(EVENT_BET_PLACED, onBetPlaced)
    return () => window.removeEventListener(EVENT_BET_PLACED, onBetPlaced)
  }, [loadData])

  const handleMint = async (badgeId: number) => {
    if (!sessionWallet || minting !== null) return
    const badge = BADGES[badgeId]
    setMinting(badgeId)
    showPending(`Minting ${badge.name} badge...`)
    try {
      const solBal = await getSolBalance(sessionWallet.address)
      if (solBal < 1_500_000n) {
        showFailed('Low SOL balance for network fees. Click "+ Fund" in your Sol Calls Wallet.')
        setMinting(null)
        return
      }

      const ix = await buildMintBadgeIx({
        userSigner: sessionWallet.signer,
        badgeId,
      })
      const sig = await sendAndConfirm(sessionWallet.signer, [ix])

      // Optimistic update + snapshot
      setMintedIds(prev => {
        const next = new Set([...prev, badgeId])
        writeBadgesSnapshot(sessionWallet.address, next, onChainBets)
        return next
      })
      showConfirmed(sig, `${badge.name} badge minted!`)

      // Record transaction into session wallet history via verified sol-sync
      invokeSolSync({ action: 'badge', txHash: sig }).catch(() => {})

      loadData(true)
    } catch (e: unknown) {
      showFailed(formatSolanaError(e))
    } finally {
      setMinting(null)
    }
  }

  const effectiveBetCount = onChainBets
  const mintedCount = mintedIds.size
  const eligibleBadges = BADGES.filter(b => !mintedIds.has(b.id) && effectiveBetCount >= b.threshold)
  const nextBadge = BADGES.find(b => !mintedIds.has(b.id) && effectiveBetCount < b.threshold)

  const statsRow = [
    { label: 'TOTAL CALLS',   value: String(effectiveBetCount) },
    { label: 'BADGES EARNED', value: `${mintedCount} / 4` },
    { label: 'NEXT UNLOCK',   value: nextBadge ? `${nextBadge.threshold - effectiveBetCount} more` : mintedCount === 4 ? 'All earned' : 'Ready to mint' },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>

      {/* Stats header */}
      <div className="badges-stats-grid" style={{
        background: 'linear-gradient(155deg, rgba(28, 25, 42, 0.52) 0%, rgba(14, 14, 22, 0.64) 100%)',
        backdropFilter: 'blur(18px) saturate(145%)',
        WebkitBackdropFilter: 'blur(18px) saturate(145%)',
        border: '1px solid rgba(255, 255, 255, 0.12)',
        boxShadow: '0 12px 32px rgba(0, 0, 0, 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.12)',
        borderRadius: 14,
        overflow: 'hidden',
      }}>
        <div className="badges-stats-inner">
          {statsRow.map((s) => (
            <div key={s.label} className="badges-stat-cell">
              <div style={{
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: '0.12em',
                textTransform: 'uppercase' as const,
                color: 'var(--text-tertiary)',
                marginBottom: 6,
              }}>
                {s.label}
              </div>
              <div className="font-mono tabular-nums" style={{
                fontSize: 21,
                fontWeight: 700,
                color: '#FFFFFF',
              }}>
                {s.value}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Eligible alert banner */}
      {eligibleBadges.length > 0 && (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          background: 'linear-gradient(135deg, rgba(153, 69, 255, 0.14) 0%, rgba(18, 18, 18, 0.96) 100%)',
          border: '1px solid rgba(20, 241, 149, 0.4)',
          borderRadius: 12,
          padding: '14px 18px',
          boxShadow: '0 4px 20px rgba(153, 69, 255, 0.16)',
        }}>
          <IconSparkle size={18} color="#14F195" />
          <span style={{ color: '#FFFFFF', fontSize: 13, fontWeight: 600 }}>
            <strong style={{ color: '#14F195' }}>{eligibleBadges.map(b => b.name).join(' & ')}</strong> badge{eligibleBadges.length > 1 ? 's' : ''} ready to mint!
          </span>
        </div>
      )}

      {/* Badge cards grid */}
      {loading ? (
        <div style={{ textAlign: 'center', padding: '60px 20px', color: 'var(--text-tertiary)', fontSize: 13 }}>
          Loading badges from chain...
        </div>
      ) : (
        <div className="badges-cards-grid">
          {BADGES.map(badge => {
            const isMinted = mintedIds.has(badge.id)
            const isEligible = !isMinted && effectiveBetCount >= badge.threshold
            const progress = Math.min(effectiveBetCount, badge.threshold)
            const pct = Math.round((progress / badge.threshold) * 100)
            const isMintingThis = minting === badge.id
            return (
              <BadgeCard
                key={badge.id}
                badge={badge}
                isMinted={isMinted}
                isEligible={isEligible}
                progress={progress}
                pct={pct}
                isMintingThis={isMintingThis}
                onMint={() => handleMint(badge.id)}
              />
            )
          })}
        </div>
      )}

      <style>{`
        @keyframes badge-float {
          0%, 100% { transform: translateY(0); }
          50% { transform: translateY(-4px); }
        }
        @keyframes badge-edge-spin {
          to { transform: rotate(360deg); }
        }
        @keyframes badge-spin {
          to { transform: rotate(360deg); }
        }
        @keyframes badge-unlocked-glow {
          0%, 100% {
            box-shadow: 0 0 0 1px rgba(153, 69, 255, 0.38), 0 4px 20px rgba(10, 10, 10, 0.7);
          }
          50% {
            box-shadow: 0 0 22px rgba(153, 69, 255, 0.32), 0 0 0 1.5px rgba(20, 241, 149, 0.65);
          }
        }
        @keyframes badge-shine-sweep {
          0% {
            transform: translateX(-150%) rotate(25deg);
          }
          30%, 100% {
            transform: translateX(350%) rotate(25deg);
          }
        }

        /* Spinning conic border for earned badges in Sol Calls theme */
        .badge-earned-shell {
          position: relative;
          border-radius: 18px;
          overflow: hidden;
        }
        .badge-earned-shell::before {
          content: '';
          position: absolute;
          width: 200%;
          height: 200%;
          top: -50%;
          left: -50%;
          background: conic-gradient(
            transparent 0deg,
            transparent 140deg,
            rgba(153, 69, 255, 0.95) 165deg,
            rgba(3, 225, 255, 0.9) 180deg,
            rgba(20, 241, 149, 0.95) 195deg,
            transparent 220deg,
            transparent 360deg
          );
          animation: badge-edge-spin 1.8s linear infinite;
          z-index: 0;
        }

        /* Light shine sweep effect across minted badges */
        .badge-shine-effect {
          position: absolute;
          inset: 0;
          pointer-events: none;
          overflow: hidden;
          border-radius: 16px;
          z-index: 2;
        }
        .badge-shine-effect::after {
          content: '';
          position: absolute;
          top: -60%;
          left: 0;
          width: 45%;
          height: 220%;
          background: linear-gradient(
            90deg,
            transparent 0%,
            rgba(153, 69, 255, 0.12) 25%,
            rgba(255, 255, 255, 0.32) 50%,
            rgba(20, 241, 149, 0.12) 75%,
            transparent 100%
          );
          animation: badge-shine-sweep 4.2s ease-in-out infinite;
        }
      `}</style>
    </div>
  )
}

// ─── Badge Card ───────────────────────────────────────────────────────────────
function BadgeCard({
  badge,
  isMinted,
  isEligible,
  progress,
  pct,
  isMintingThis,
  onMint,
}: {
  badge: typeof BADGES[0]
  isMinted: boolean
  isEligible: boolean
  progress: number
  pct: number
  isMintingThis: boolean
  onMint: () => void
}) {
  const [hovered, setHovered] = useState(false)

  const handleShareX = () => {
    const text = `Just earned the ${badge.name} badge on Sol Calls ⚡\n${badge.desc}\nhttps://sol-calls.vercel.app`
    window.open(buildXShareUrl(text), '_blank', 'noopener,noreferrer')
  }

  // 1. EARNED / MINTED STATE
  if (isMinted) {
    return (
      <div
        className="badge-earned-shell"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        <div
          style={{
            position: 'relative',
            zIndex: 1,
            margin: '1.5px',
            borderRadius: '16px',
            background: `linear-gradient(155deg, rgba(${badge.colorRgb}, 0.16) 0%, rgba(16, 12, 24, 0.96) 45%, #050505 100%)`,
            padding: '24px 20px 20px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 12,
            transform: hovered ? 'translateY(-2px)' : 'translateY(0)',
            transition: 'transform 0.2s ease',
            cursor: 'default',
            overflow: 'hidden',
          }}
        >
          <div className="badge-shine-effect" />

          <div
            style={{
              position: 'absolute',
              top: 0,
              right: 0,
              width: 120,
              height: 120,
              background: `radial-gradient(circle at top right, rgba(${badge.colorRgb}, 0.28), transparent 65%)`,
              pointerEvents: 'none',
            }}
          />

          <div
            style={{
              position: 'absolute',
              top: 12,
              right: 12,
              fontSize: 9,
              fontWeight: 800,
              letterSpacing: '0.12em',
              textTransform: 'uppercase' as const,
              padding: '3px 8px',
              borderRadius: 5,
              background: `rgba(${badge.colorRgb}, 0.2)`,
              border: `1px solid rgba(${badge.colorRgb}, 0.55)`,
              color: badge.color,
              boxShadow: `0 0 10px rgba(${badge.colorRgb}, 0.25)`,
            }}
          >
            ✓ EARNED
          </div>

          <div
            style={{
              width: 78,
              height: 78,
              borderRadius: '50%',
              background: `radial-gradient(circle, rgba(${badge.colorRgb}, 0.3) 0%, rgba(${badge.colorRgb}, 0.08) 70%)`,
              border: `1.5px solid rgba(${badge.colorRgb}, 0.6)`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: badge.color,
              boxShadow: `0 0 28px rgba(${badge.colorRgb}, 0.36), 0 0 10px rgba(${badge.colorRgb}, 0.18)`,
              animation: 'badge-float 3s ease-in-out infinite',
            }}
          >
            <BadgeGlyph id={badge.id} size={32} />
          </div>

          <div
            style={{
              fontSize: 16,
              fontWeight: 800,
              color: badge.color,
              letterSpacing: '0.02em',
              textAlign: 'center',
            }}
          >
            {badge.name}
          </div>

          <div
            style={{
              fontSize: 11.5,
              color: 'rgba(255, 255, 255, 0.78)',
              textAlign: 'center',
              lineHeight: 1.5,
              padding: '0 4px',
            }}
          >
            {badge.desc}
          </div>

          <div
            style={{
              fontSize: 10,
              color: 'var(--text-tertiary)',
              textAlign: 'center',
              marginTop: -4,
              letterSpacing: '0.04em',
            }}
          >
            Requires {badge.threshold} call{badge.threshold !== 1 ? 's' : ''}
          </div>

          <button
            onClick={handleShareX}
            style={{
              width: '100%',
              minHeight: 44,
              marginTop: 4,
              background: 'rgba(153, 69, 255, 0.08)',
              border: '1px solid rgba(153, 69, 255, 0.28)',
              borderRadius: 10,
              padding: '10px 0',
              color: 'rgba(255, 255, 255, 0.9)',
              fontSize: 12.5,
              fontWeight: 600,
              cursor: 'pointer',
              transition: 'all 0.2s',
              fontFamily: 'inherit',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              letterSpacing: '0.02em',
            }}
            onMouseEnter={e => {
              const el = e.currentTarget as HTMLElement
              el.style.background = 'rgba(153, 69, 255, 0.22)'
              el.style.color = '#ffffff'
              el.style.borderColor = 'rgba(20, 241, 149, 0.55)'
              el.style.boxShadow = '0 0 14px rgba(153, 69, 255, 0.3)'
            }}
            onMouseLeave={e => {
              const el = e.currentTarget as HTMLElement
              el.style.background = 'rgba(153, 69, 255, 0.08)'
              el.style.color = 'rgba(255, 255, 255, 0.9)'
              el.style.borderColor = 'rgba(153, 69, 255, 0.28)'
              el.style.boxShadow = 'none'
            }}
          >
            <span style={{ fontSize: 13, fontWeight: 700 }}>𝕏</span> Share on X
          </button>
        </div>
      </div>
    )
  }

  // 2. UNLOCKED / READY STATE
  if (isEligible) {
    return (
      <div
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        style={{
          background: `linear-gradient(160deg, rgba(${badge.colorRgb}, 0.14) 0%, rgba(16, 12, 24, 0.96) 45%, #050505 100%)`,
          border: `1px solid rgba(${badge.colorRgb}, 0.55)`,
          borderRadius: 16,
          padding: '24px 20px 20px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 12,
          position: 'relative',
          overflow: 'hidden',
          transition: 'all 0.25s ease',
          transform: hovered ? 'translateY(-3px)' : 'translateY(0)',
          animation: 'badge-unlocked-glow 2.4s ease-in-out infinite',
        }}
      >
        <div
          style={{
            position: 'absolute',
            top: 0,
            right: 0,
            width: 130,
            height: 130,
            background: `radial-gradient(circle at top right, rgba(${badge.colorRgb}, 0.3), transparent 70%)`,
            pointerEvents: 'none',
          }}
        />

        <div
          style={{
            position: 'absolute',
            top: 12,
            right: 12,
            fontSize: 9,
            fontWeight: 800,
            letterSpacing: '0.12em',
            textTransform: 'uppercase' as const,
            padding: '3px 8px',
            borderRadius: 5,
            background: `rgba(${badge.colorRgb}, 0.22)`,
            border: `1px solid rgba(${badge.colorRgb}, 0.65)`,
            color: '#ffffff',
            boxShadow: `0 0 12px rgba(${badge.colorRgb}, 0.35)`,
          }}
        >
          READY
        </div>

        <div
          style={{
            width: 74,
            height: 74,
            borderRadius: '50%',
            background: `radial-gradient(circle, rgba(${badge.colorRgb}, 0.25) 0%, rgba(${badge.colorRgb}, 0.08) 70%)`,
            border: `1.5px solid rgba(${badge.colorRgb}, 0.55)`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: badge.color,
            boxShadow: `0 0 24px rgba(${badge.colorRgb}, 0.35), 0 0 8px rgba(${badge.colorRgb}, 0.2)`,
            transition: 'transform 0.2s ease',
            transform: hovered ? 'scale(1.06)' : 'scale(1)',
          }}
        >
          <BadgeGlyph id={badge.id} size={30} />
        </div>

        <div
          style={{
            fontSize: 16,
            fontWeight: 800,
            color: '#FFFFFF',
            letterSpacing: '0.02em',
            textAlign: 'center',
          }}
        >
          {badge.name}
        </div>

        <div
          style={{
            fontSize: 11.5,
            color: '#A1A1AA',
            textAlign: 'center',
            lineHeight: 1.5,
            padding: '0 4px',
          }}
        >
          {badge.desc}
        </div>

        <div
          style={{
            fontSize: 10.5,
            fontWeight: 700,
            color: badge.color,
            textTransform: 'uppercase' as const,
            letterSpacing: '0.08em',
          }}
        >
          ✓ {badge.threshold} call{badge.threshold !== 1 ? 's' : ''} completed
        </div>

        <button
          onClick={onMint}
          disabled={isMintingThis}
          style={{
            width: '100%',
            minHeight: 44,
            marginTop: 4,
            background: isMintingThis
              ? `rgba(${badge.colorRgb}, 0.15)`
              : `linear-gradient(135deg, rgba(${badge.colorRgb}, 0.38) 0%, rgba(${badge.colorRgb}, 0.18) 100%)`,
            border: `1px solid rgba(${badge.colorRgb}, 0.7)`,
            borderRadius: 10,
            padding: '10px 0',
            color: '#ffffff',
            fontSize: 12.5,
            fontWeight: 700,
            cursor: isMintingThis ? 'not-allowed' : 'pointer',
            transition: 'all 0.2s',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            fontFamily: 'inherit',
            letterSpacing: '0.03em',
            boxShadow: `0 0 16px rgba(${badge.colorRgb}, 0.28)`,
          }}
          onMouseEnter={e => {
            if (!isMintingThis) {
              const el = e.currentTarget as HTMLElement
              el.style.background = `linear-gradient(135deg, rgba(${badge.colorRgb}, 0.52) 0%, rgba(${badge.colorRgb}, 0.28) 100%)`
              el.style.boxShadow = `0 0 24px rgba(${badge.colorRgb}, 0.55)`
            }
          }}
          onMouseLeave={e => {
            const el = e.currentTarget as HTMLElement
            el.style.background = `linear-gradient(135deg, rgba(${badge.colorRgb}, 0.38) 0%, rgba(${badge.colorRgb}, 0.18) 100%)`
            el.style.boxShadow = `0 0 16px rgba(${badge.colorRgb}, 0.28)`
          }}
        >
          {isMintingThis ? (
            <>
              <span
                style={{
                  width: 12,
                  height: 12,
                  border: '2px solid rgba(255,255,255,0.3)',
                  borderTopColor: '#ffffff',
                  borderRadius: '50%',
                  display: 'inline-block',
                  animation: 'badge-spin 0.7s linear infinite',
                }}
              />
              Minting...
            </>
          ) : (
            <><IconSparkle size={14} /> Mint Badge</>
          )}
        </button>
      </div>
    )
  }

  // 3. LOCKED STATE
  return (
    <div
      className="badge-locked-card"
      style={{
        background: '#0A0A0A',
        border: '1px solid rgba(255, 255, 255, 0.08)',
        borderRadius: 16,
        padding: '24px 20px 20px',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 12,
        cursor: 'default',
      }}
    >
      <div
        style={{
          position: 'absolute',
          top: 12,
          right: 12,
          fontSize: 9,
          fontWeight: 700,
          letterSpacing: '0.1em',
          textTransform: 'uppercase' as const,
          padding: '3px 7px',
          borderRadius: 5,
          background: 'rgba(255, 255, 255, 0.03)',
          border: '1px solid rgba(255, 255, 255, 0.08)',
          color: 'var(--text-tertiary)',
        }}
      >
        LOCKED
      </div>

      <div
        style={{
          width: 72,
          height: 72,
          borderRadius: '50%',
          background: 'rgba(255, 255, 255, 0.03)',
          border: '1px solid rgba(255, 255, 255, 0.08)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--text-tertiary)',
          opacity: 0.42,
        }}
      >
        <BadgeGlyph id={badge.id} size={28} />
      </div>

      <div
        style={{
          fontSize: 15,
          fontWeight: 700,
          color: 'var(--text-secondary)',
          letterSpacing: '0.01em',
        }}
      >
        {badge.name}
      </div>

      <div
        style={{
          fontSize: 11.5,
          color: 'var(--text-tertiary)',
          textAlign: 'center',
          lineHeight: 1.5,
          padding: '0 4px',
        }}
      >
        {badge.desc}
      </div>

      <div
        style={{
          fontSize: 10.5,
          color: 'var(--text-tertiary)',
          textTransform: 'uppercase' as const,
          letterSpacing: '0.08em',
        }}
      >
        {badge.threshold} call{badge.threshold !== 1 ? 's' : ''}
      </div>

      <div style={{ width: '100%', marginTop: 4 }}>
        <div
          style={{
            height: 4,
            background: 'rgba(255, 255, 255, 0.06)',
            borderRadius: 3,
            overflow: 'hidden',
            marginBottom: 6,
          }}
        >
          <div
            style={{
              height: '100%',
              borderRadius: 3,
              width: `${pct}%`,
              background: pct > 50
                ? 'var(--sol-gradient)'
                : 'rgba(153, 69, 255, 0.45)',
              transition: 'width 0.6s ease',
            }}
          />
        </div>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            fontSize: 10.5,
            color: 'var(--text-tertiary)',
          }}
        >
          <span className="font-mono tabular-nums">{progress} / {badge.threshold}</span>
          <span className="tabular-nums">{pct}%</span>
        </div>
        <div
          style={{
            fontSize: 11,
            color: 'var(--text-tertiary)',
            marginTop: 4,
            textAlign: 'center',
          }}
        >
          {badge.threshold - progress} more call{badge.threshold - progress !== 1 ? 's' : ''} needed
        </div>
      </div>
    </div>
  )
}
