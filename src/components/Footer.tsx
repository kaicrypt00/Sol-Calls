import { Link } from 'react-router-dom'
import SolLogo from './SolLogo'
import { IconExternalLink } from './Icons'
import { EXPLORER_BASE_URL, IS_DEVNET, getClusterLabel, getExplorerAddressUrl } from '../config'
import { PROGRAM_ID } from '../constants'

export default function Footer() {
  const explorerHome = IS_DEVNET ? `${EXPLORER_BASE_URL}?cluster=devnet` : EXPLORER_BASE_URL

  return (
    <footer
      style={{
        borderTop: '1px solid var(--border-subtle)',
        background: 'rgba(0, 0, 0, 0.94)',
        backdropFilter: 'blur(12px)',
        WebkitBackdropFilter: 'blur(12px)',
        position: 'relative',
        zIndex: 10,
        width: '100%',
        flexShrink: 0,
        marginTop: 'auto',
      }}
    >
      {/* Primary Single-Row Protocol Bar */}
      <div
        className="footer-main-row"
        style={{
          maxWidth: 1200,
          margin: '0 auto',
          padding: '22px 24px 18px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 16,
        }}
      >
        {/* Brand */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <SolLogo variant="full" size={24} />
        </div>

        {/* Concise Essential Links */}
        <nav
          aria-label="Footer navigation"
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '6px 18px',
          }}
        >
          <Link className="footer-nav-link" to="/docs" style={{ fontSize: 12.5, color: 'var(--text-secondary)', fontWeight: 500, padding: '6px 0' }}>
            Docs
          </Link>
          <a
            className="footer-nav-link"
            href={getExplorerAddressUrl(PROGRAM_ID)}
            target="_blank"
            rel="noopener noreferrer"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12.5, color: 'var(--text-secondary)', fontWeight: 500, padding: '6px 0' }}
          >
            Program <IconExternalLink size={11} />
          </a>
          <a
            className="footer-nav-link"
            href={explorerHome}
            target="_blank"
            rel="noopener noreferrer"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12.5, color: 'var(--text-secondary)', fontWeight: 500, padding: '6px 0' }}
          >
            Explorer <IconExternalLink size={11} />
          </a>
          <a
            className="footer-nav-link"
            href="https://solana.com"
            target="_blank"
            rel="noopener noreferrer"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12.5, color: 'var(--text-secondary)', fontWeight: 500, padding: '6px 0' }}
          >
            Solana <IconExternalLink size={11} />
          </a>
          <span aria-hidden="true" style={{ width: 1, height: 12, background: 'var(--border-default)' }} />
          <Link className="footer-nav-link" to="/terms" style={{ fontSize: 12.5, color: 'var(--text-tertiary)', padding: '6px 0' }}>
            Terms
          </Link>
          <Link className="footer-nav-link" to="/privacy" style={{ fontSize: 12.5, color: 'var(--text-tertiary)', padding: '6px 0' }}>
            Privacy
          </Link>
          <Link className="footer-nav-link" to="/risk" style={{ fontSize: 12.5, color: 'var(--text-tertiary)', padding: '6px 0' }}>
            Risk
          </Link>
        </nav>
      </div>

      {/* Bottom Legal Hairline */}
      <div
        className="footer-bottom-row"
        style={{
          borderTop: '1px solid rgba(255, 255, 255, 0.08)',
          padding: '12px 24px 16px',
          maxWidth: 1200,
          margin: '0 auto',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '8px 16px',
          fontSize: 11.5,
          color: 'var(--text-tertiary)',
        }}
      >
        <span>© {new Date().getFullYear()} Sol Calls Protocol · Built on {getClusterLabel()}</span>
        <span style={{ lineHeight: 1.45 }}>
          Prediction markets carry risk of capital loss. Software interface only — not financial advice.
        </span>
      </div>
    </footer>
  )
}
