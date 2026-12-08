import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import Navbar from '../components/Navbar'
import Footer from '../components/Footer'
import { getClusterLabel } from '../config'
import { IconAlertTriangle, IconArrowLeft } from '../components/Icons'

export default function RiskPage() {
  const clusterLabel = getClusterLabel()

  useEffect(() => {
    window.scrollTo(0, 0)
    document.title = 'Risk Disclosure | Sol Calls'
  }, [])

  return (
    <div style={{
      minHeight: '100dvh',
      display: 'flex',
      flexDirection: 'column',
      background: 'radial-gradient(ellipse at 50% 8%, rgba(153,69,255,0.14) 0%, transparent 58%), #000000',
      color: 'var(--text-primary)',
    }}>
      <Navbar />

      <main className="legal-shell">
        <div style={{ marginBottom: 20 }}>
          <Link to="/calls" className="back-btn">
            <IconArrowLeft size={14} /> Back to Markets
          </Link>
        </div>

        <header style={{ marginBottom: 26 }}>
          <span className="font-mono" style={{
            fontSize: 11.5,
            color: 'var(--accent-bright)',
            textTransform: 'uppercase',
            letterSpacing: '0.16em',
            display: 'block',
            marginBottom: 8,
          }}>
            Risk &amp; Safety
          </span>
          <h1 style={{
            fontFamily: 'var(--font-display)',
            fontSize: 'clamp(28px, 5vw, 40px)',
            fontWeight: 700,
            letterSpacing: '-0.02em',
            marginBottom: 8,
            lineHeight: 1.15,
          }}>
            Risk Disclosure
          </h1>
          <div style={{ fontSize: 13, color: 'var(--text-tertiary)' }}>
            Important things to understand before placing calls on Sol Calls
          </div>
        </header>

        <div style={{
          background: 'rgba(153,69,255,0.08)',
          borderLeft: '3px solid var(--sol-purple)',
          borderTop: '1px solid var(--sol-border)',
          borderRight: '1px solid var(--sol-border)',
          borderBottom: '1px solid var(--sol-border)',
          borderRadius: '0 12px 12px 0',
          padding: '16px 20px',
          marginBottom: 28,
          lineHeight: 1.6,
          fontSize: 13.5,
          color: 'var(--text-secondary)',
        }}>
          <strong style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 6, color: 'var(--text-primary)' }}>
            <IconAlertTriangle size={15} color="#9945FF" />
            Key Risk Summary
          </strong>
          On-chain prediction pools involve real financial risk. If your call is wrong, you lose the USDC placed on that market. Never participate with more USDC than you are comfortable losing.
        </div>

        <article className="legal-article">
          <section style={{ paddingBottom: 22, borderBottom: '1px solid var(--border-subtle)' }}>
            <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 17.5, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 10 }}>
              1. Losing Calls in Pool Markets
            </h2>
            <p>
              Sol Calls operates as a shared YES vs. NO USDC pool where winners are paid from the combined vault:
            </p>
            <ul style={{ paddingLeft: 20, marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <li>If the final outcome does not match the side you called, the USDC you committed to that market is distributed to the winning pool.</li>
              <li>Displayed odds change dynamically as new calls enter until the market locks — final payouts reflect closing pool totals.</li>
            </ul>
          </section>

          <section style={{ paddingBottom: 22, borderBottom: '1px solid var(--border-subtle)' }}>
            <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 17.5, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 10 }}>
              2. Smart Contract &amp; Blockchain Risks
            </h2>
            <p>
              Every call, lock, settlement, and claim runs directly through the Sol Calls program on {clusterLabel}:
            </p>
            <ul style={{ paddingLeft: 20, marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <li>Like all on-chain software, smart contracts carry technical risks that cannot be completely eliminated.</li>
              <li>Transactions on {clusterLabel} are final and irreversible once confirmed — interface operators cannot cancel or reverse completed calls.</li>
            </ul>
          </section>

          <section style={{ paddingBottom: 22, borderBottom: '1px solid var(--border-subtle)' }}>
            <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 17.5, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 10 }}>
              3. Market Resolution &amp; Refunds
            </h2>
            <p>
              Events are monitored via public X data and Solana ecosystem metrics (via Solscan, Solana RPC, DeFiLlama, and CoinGecko), then settled on-chain by protocol admins:
            </p>
            <ul style={{ paddingLeft: 20, marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <li><strong>External Data Delays:</strong> If an upstream social platform or API temporarily stalls, market locking or settlement may be delayed until data is confirmed.</li>
              <li><strong>Full Refunds:</strong> If a market is canceled, ambiguous, or receives calls on only one side, the program returns 100% of your USDC with 0% fee.</li>
            </ul>
          </section>

          <section style={{ paddingBottom: 22, borderBottom: '1px solid var(--border-subtle)' }}>
            <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 17.5, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 10 }}>
              4. Network Fees &amp; Session Wallet Balance
            </h2>
            <p>
              Sol Calls settles bets in SPL USDC while Solana network fees use SOL:
            </p>
            <ul style={{ paddingLeft: 20, marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <li>Network congestion or RPC downtime can temporarily slow transaction confirmations.</li>
              <li>Keep a small reserve of SOL in your session wallet so you always have enough for network fees when placing calls or claiming winnings.</li>
            </ul>
          </section>

          <section style={{ paddingBottom: 22, borderBottom: '1px solid var(--border-subtle)' }}>
            <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 17.5, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 10 }}>
              5. Local Rules &amp; Eligibility
            </h2>
            <p>
              Rules around prediction markets vary by country and region. You are responsible for confirming that accessing and using this interface is allowed under your local laws.
            </p>
          </section>

          <section>
            <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 17.5, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 10 }}>
              6. Your Responsibility
            </h2>
            <p>
              By using Sol Calls, you confirm that you understand these risks, are acting independently, and accept full responsibility for every on-chain position you take.
            </p>
          </section>
        </article>
      </main>

      <Footer />
    </div>
  )
}
