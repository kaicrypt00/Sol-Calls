import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { IS_SUPABASE_CONFIGURED, supabase } from '../lib/supabase'
import SolLogo from '../components/SolLogo'
import SoundToggleButton from '../components/SoundToggleButton'
import WalletConnectButton from '../components/WalletConnectButton'
import Footer from '../components/Footer'
import { useArenaTransition } from '../components/ArenaTransition'
import { IconArrowRight, IconMenu, IconXMark } from '../components/Icons'

export default function LandingPage() {
  const navigate = useNavigate()
  const { enterArena } = useArenaTransition()
  const [activeMarkets, setActiveMarkets] = useState<number>(0)
  const [totalCallers, setTotalCallers] = useState<number>(0)
  const [mobileOpen, setMobileOpen] = useState(false)

  useEffect(() => {
    if (!IS_SUPABASE_CONFIGURED) return
    async function fetchStats() {
      try {
        const [{ count: markets }, { count: callers }] = await Promise.all([
          supabase
            .from('predictions_display')
            .select('*', { count: 'exact', head: true })
            .in('status', ['open', 'locked']),
          supabase
            .from('leaderboard')
            .select('*', { count: 'exact', head: true })
            .gt('total_calls', 0),
        ])
        setActiveMarkets(markets ?? 0)
        setTotalCallers(callers ?? 0)
      } catch {
        // silent
      }
    }
    fetchStats()
  }, [])

  useEffect(() => {
    if (!mobileOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mobileOpen])

  return (
    <div
      style={{
        minHeight: '100dvh',
        background:
          'radial-gradient(ellipse at 50% 18%, rgba(153,69,255,0.13) 0%, rgba(20,241,149,0.035) 40%, transparent 66%), #000000',
        display: 'flex',
        flexDirection: 'column',
        position: 'relative',
        overflowX: 'clip',
      }}
    >
      {/* Navbar */}
      <nav className="navbar">
        <div className="navbar-inner">
          {/* Brand */}
          <div onClick={() => navigate('/')} className="navbar-logo">
            <SolLogo variant="full" size={28} />
          </div>

          {/* Right controls */}
          <div className="navbar-right">
            <SoundToggleButton />
            <WalletConnectButton label="Connect Wallet" />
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

      {/* Mobile menu drawer */}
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
            boxShadow: '0 20px 48px rgba(0, 0, 0, 0.78)',
          }}
        >
          <button
            type="button"
            onClick={() => { setMobileOpen(false); navigate('/calls') }}
            className="nav-link-item"
            style={{ background: 'transparent', border: 'none', textAlign: 'left', minHeight: 44, padding: '10px 14px', width: '100%' }}
          >
            Markets
          </button>
          <button
            type="button"
            onClick={() => { setMobileOpen(false); navigate('/leaderboard') }}
            className="nav-link-item"
            style={{ background: 'transparent', border: 'none', textAlign: 'left', minHeight: 44, padding: '10px 14px', width: '100%' }}
          >
            Leaderboard
          </button>
        </div>
      )}

      {/* Hero section — centered, fills full initial viewport above footer */}
      <main
        className="landing-main"
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          textAlign: 'center',
          padding: '56px 20px 64px',
          position: 'relative',
          zIndex: 2,
          width: '100%',
        }}
      >
        {/* Main heading — gradient clip */}
        <h1
          style={{
            fontFamily: 'var(--font-display)',
            fontSize: 'clamp(50px, 9.5vw, 96px)',
            fontWeight: 700,
            lineHeight: 1.03,
            letterSpacing: '-0.03em',
            marginBottom: 18,
            background: 'linear-gradient(180deg, #FFFFFF 0%, #F4F4F5 62%, #A1A1AA 100%)',
            WebkitBackgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
            backgroundClip: 'text',
          }}
        >
          Sol Calls
        </h1>

        {/* Subheading */}
        <h2
          style={{
            fontFamily: 'var(--font-display)',
            fontSize: 'clamp(20px, 2.8vw, 30px)',
            fontWeight: 600,
            color: 'rgba(255, 255, 255, 0.92)',
            marginBottom: 16,
            letterSpacing: '-0.015em',
            maxWidth: 720,
          }}
        >
          Where Ecosystem Events Trade On-Chain
        </h2>

        {/* Description */}
        <p
          style={{
            fontFamily: 'var(--font-body)',
            fontSize: 'clamp(15px, 1.65vw, 17.5px)',
            color: 'var(--text-secondary)',
            maxWidth: 600,
            lineHeight: 1.68,
            marginBottom: 36,
          }}
        >
          Call what happens next across the Solana ecosystem using USDC. One click to lock in Onchain and Official Calls. Onchain rewards for every call you get right.
        </p>

        {/* Primary CTA */}
        <button
          className="landing-cta-btn btn-cta-shimmer"
          onClick={() => enterArena('/calls')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            background: 'var(--sol-purple)',
            color: '#FFFFFF',
            fontFamily: 'var(--font-display)',
            fontSize: 16.5,
            fontWeight: 700,
            letterSpacing: '0.1em',
            padding: '17px 44px',
            minHeight: 56,
            borderRadius: 13,
            border: '1px solid rgba(20, 241, 149, 0.32)',
            cursor: 'pointer',
            textTransform: 'uppercase',
            marginBottom: 38,
          }}
        >
          <span style={{ position: 'relative', zIndex: 1 }}>Enter the Arena</span>
          <span className="landing-cta-arrow" style={{ display: 'inline-flex', position: 'relative', zIndex: 1 }}>
            <IconArrowRight size={18} />
          </span>
        </button>

        {/* Live Stats Card */}
        <div
          className="glass-card landing-stats-card"
          style={{
            display: 'flex',
            alignItems: 'center',
            padding: '22px 32px',
            borderRadius: 18,
            maxWidth: 480,
            width: '100%',
            border: '1px solid rgba(255, 255, 255, 0.1)',
            background: 'rgba(255, 255, 255, 0.05)',
            backdropFilter: 'blur(20px)',
            WebkitBackdropFilter: 'blur(20px)',
          }}
        >
          {/* Active Calls */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, position: 'relative', zIndex: 1 }}>
            <span
              className="font-mono tabular-nums landing-stat-value"
              style={{
                fontSize: 'clamp(28px, 4.5vw, 40px)',
                fontWeight: 700,
                color: 'var(--text-primary)',
                letterSpacing: -0.5,
                lineHeight: 1.1,
              }}
            >
              {activeMarkets ?? 0}
            </span>
            <span
              className="font-mono"
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: 'var(--text-secondary)',
                textTransform: 'uppercase',
                letterSpacing: '0.13em',
                whiteSpace: 'nowrap',
              }}
            >
              Active Calls
            </span>
          </div>

          <div
            className="landing-stats-divider"
            style={{
              width: 1,
              height: 44,
              margin: '0 22px',
              position: 'relative',
              zIndex: 1,
            }}
          />

          {/* Total Callers */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, position: 'relative', zIndex: 1 }}>
            <span
              className="font-mono tabular-nums landing-stat-value"
              style={{
                fontSize: 'clamp(28px, 4.5vw, 40px)',
                fontWeight: 700,
                color: 'var(--text-primary)',
                letterSpacing: -0.5,
                lineHeight: 1.1,
              }}
            >
              {totalCallers ?? 0}
            </span>
            <span
              className="font-mono"
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: 'var(--text-secondary)',
                textTransform: 'uppercase',
                letterSpacing: '0.13em',
                whiteSpace: 'nowrap',
              }}
            >
              Total Callers
            </span>
          </div>
        </div>
      </main>

      <Footer />
    </div>
  )
}
