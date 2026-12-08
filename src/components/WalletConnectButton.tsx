import { useState, useEffect } from 'react'
import { createPortal } from 'react-dom'
import type { UiWallet } from '@wallet-standard/ui'
import { useMainWallet } from '../hooks/useMainWallet'
import { getClusterLabel, getExplorerAddressUrl, IS_DEVNET } from '../config'
import { formatSolanaError } from '../solana/errors'
import { IconCheck, IconCopy, IconExternalLink, IconWallet, IconXMark } from './Icons'

interface WalletConnectButtonProps {
  label?: string
  className?: string
  style?: React.CSSProperties
  listenOpenModal?: boolean
}

function truncateSol(addr: string) {
  if (!addr) return ''
  return `${addr.slice(0, 4)}...${addr.slice(-4)}`
}

export default function WalletConnectButton({
  label = 'Connect Wallet',
  className = '',
  style,
  listenOpenModal = false,
}: WalletConnectButtonProps) {
  const {
    address,
    connected,
    wallets,
    isConnected,
    isConnecting,
    isReconnecting,
    connect,
    disconnect,
  } = useMainWallet()

  const [modalOpen, setModalOpen] = useState(false)
  const [connectingName, setConnectingName] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!listenOpenModal) return
    const onOpen = () => { setError(''); setModalOpen(true) }
    window.addEventListener('sol_open_connect_modal', onOpen)
    return () => window.removeEventListener('sol_open_connect_modal', onOpen)
  }, [listenOpenModal])

  useEffect(() => {
    if (!modalOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModalOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [modalOpen])

  const handleSelectWallet = async (wallet: UiWallet) => {
    setError('')
    setConnectingName(wallet.name)
    try {
      await connect(wallet)
      setModalOpen(false)
    } catch (e) {
      setError(formatSolanaError(e))
    } finally {
      setConnectingName(null)
    }
  }

  const handleCopy = () => {
    if (!address) return
    navigator.clipboard.writeText(address)
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }

  const handleDisconnect = async () => {
    await disconnect().catch(() => {})
    setModalOpen(false)
  }

  return (
    <>
      {isConnected && address ? (
        <button
          type="button"
          onClick={() => { setError(''); setModalOpen(true) }}
          className={`wallet-connect-btn ${className}`}
          style={style}
          title={address}
        >
          {connected?.wallet.icon ? (
            <img
              src={connected.wallet.icon}
              alt={connected.wallet.name}
              style={{ width: 16, height: 16, borderRadius: 4, objectFit: 'contain' }}
            />
          ) : (
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: 'var(--yes-color)',
                boxShadow: '0 0 6px rgba(74, 222, 128, 0.7)',
              }}
            />
          )}
          <span className="font-mono">{truncateSol(address)}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => { setError(''); setModalOpen(true) }}
          disabled={isReconnecting}
          className={`wallet-connect-btn ${className}`}
          style={style}
        >
          <IconWallet size={15} />
          <span>{isReconnecting ? 'Connecting…' : label}</span>
        </button>
      )}

      {modalOpen &&
        createPortal(
          <div
            className="modal-overlay"
            style={{ alignItems: 'center', padding: 20, zIndex: 10050 }}
            onClick={() => setModalOpen(false)}
          >
            <div
              className="modal-box"
              style={{
                maxWidth: 400,
                background: 'rgba(10, 10, 14, 0.98)',
                border: '1px solid rgba(153, 69, 255, 0.42)',
                padding: 24,
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="modal-header" style={{ marginBottom: 16 }}>
                <div>
                  <h2 className="modal-title" style={{ fontSize: 18 }}>
                    {isConnected ? 'Main Solana Wallet' : 'Connect Solana Wallet'}
                  </h2>
                  <div
                    className="font-mono"
                    style={{
                      fontSize: 10.5,
                      color: IS_DEVNET ? '#03E1FF' : '#14F195',
                      marginTop: 2,
                      textTransform: 'uppercase',
                      letterSpacing: '0.08em',
                    }}
                  >
                    {getClusterLabel()}
                  </div>
                </div>
                <button
                  type="button"
                  className="modal-close"
                  onClick={() => setModalOpen(false)}
                  aria-label="Close wallet modal"
                >
                  <IconXMark size={18} />
                </button>
              </div>

              {isConnected && address ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div
                    style={{
                      background: 'rgba(255, 255, 255, 0.05)',
                      border: '1px solid rgba(255, 255, 255, 0.1)',
                      borderRadius: 12,
                      padding: 14,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                      {connected?.wallet.icon && (
                        <img
                          src={connected.wallet.icon}
                          alt={connected.wallet.name}
                          style={{ width: 22, height: 22, borderRadius: 6 }}
                        />
                      )}
                      <span style={{ fontWeight: 600, fontSize: 14 }}>{connected?.wallet.name}</span>
                    </div>
                    <div
                      className="font-mono"
                      style={{
                        fontSize: 12,
                        color: 'var(--text-secondary)',
                        wordBreak: 'break-all',
                        lineHeight: 1.5,
                      }}
                    >
                      {address}
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      onClick={handleCopy}
                      className="btn-secondary"
                      style={{ flex: 1, fontSize: 13 }}
                    >
                      {copied ? <><IconCheck size={14} /> Copied</> : <><IconCopy size={14} /> Copy</>}
                    </button>
                    <a
                      href={getExplorerAddressUrl(address)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn-secondary"
                      style={{ flex: 1, fontSize: 13 }}
                    >
                      Explorer <IconExternalLink size={13} />
                    </a>
                  </div>

                  <button
                    type="button"
                    onClick={handleDisconnect}
                    className="btn-danger"
                    style={{ width: '100%' }}
                  >
                    Disconnect Wallet
                  </button>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {wallets.length === 0 ? (
                    <div
                      style={{
                        background: 'rgba(255, 255, 255, 0.04)',
                        border: '1px solid rgba(255, 255, 255, 0.1)',
                        borderRadius: 12,
                        padding: 18,
                        textAlign: 'center',
                      }}
                    >
                      <div style={{ fontWeight: 600, marginBottom: 6 }}>No Solana Wallet Detected</div>
                      <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginBottom: 14, lineHeight: 1.55 }}>
                        Install a Wallet Standard browser extension like Phantom, Solflare, or Backpack and switch it to {getClusterLabel()}.
                      </p>
                      <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
                        <a
                          href="https://phantom.app/"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn-secondary"
                          style={{ padding: '7px 14px', minHeight: 36, fontSize: 12 }}
                        >
                          Phantom <IconExternalLink size={11} />
                        </a>
                        <a
                          href="https://solflare.com/"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn-secondary"
                          style={{ padding: '7px 14px', minHeight: 36, fontSize: 12 }}
                        >
                          Solflare <IconExternalLink size={11} />
                        </a>
                      </div>
                    </div>
                  ) : (
                    wallets.map((w) => {
                      const busy = isConnecting && connectingName === w.name
                      return (
                        <button
                          key={w.name}
                          type="button"
                          disabled={isConnecting}
                          onClick={() => handleSelectWallet(w)}
                          style={{
                            width: '100%',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: '12px 14px',
                            minHeight: 52,
                            borderRadius: 12,
                            background: 'rgba(255, 255, 255, 0.05)',
                            border: '1px solid rgba(255, 255, 255, 0.1)',
                            color: '#FFFFFF',
                            fontSize: 14,
                            fontWeight: 600,
                          }}
                          onMouseEnter={(e) => {
                            e.currentTarget.style.borderColor = 'rgba(153, 69, 255, 0.6)'
                            e.currentTarget.style.background = 'rgba(153, 69, 255, 0.14)'
                          }}
                          onMouseLeave={(e) => {
                            e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.1)'
                            e.currentTarget.style.background = 'rgba(255, 255, 255, 0.05)'
                          }}
                        >
                          <span style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                            {w.icon && (
                              <img
                                src={w.icon}
                                alt={w.name}
                                style={{ width: 26, height: 26, borderRadius: 7, objectFit: 'contain' }}
                              />
                            )}
                            <span>{w.name}</span>
                          </span>
                          <span className="font-mono" style={{ fontSize: 11, color: 'var(--accent-bright)' }}>
                            {busy ? 'Connecting…' : 'Detected'}
                          </span>
                        </button>
                      )
                    })
                  )}

                  {error && (
                    <div
                      style={{
                        fontSize: 12,
                        color: '#f87171',
                        background: 'rgba(239, 68, 68, 0.1)',
                        border: '1px solid rgba(239, 68, 68, 0.25)',
                        borderRadius: 8,
                        padding: '8px 10px',
                      }}
                    >
                      {error}
                    </div>
                  )}

                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)', textAlign: 'center', marginTop: 4 }}>
                    {IS_DEVNET
                      ? 'Make sure your wallet network is set to Solana Devnet.'
                      : 'Wallet Standard connection'}
                  </div>
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
