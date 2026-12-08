import React from 'react'

interface SolLogoProps {
  size?: number
  variant?: 'symbol' | 'full'
  className?: string
  style?: React.CSSProperties
}

export default function SolLogo({ size = 32, variant = 'symbol', className, style }: SolLogoProps) {
  const [failed, setFailed] = React.useState(false)

  if (failed) {
    return (
      <span
        className={className}
        style={{ display: 'inline-block', width: size, height: size, ...style }}
      />
    )
  }

  if (variant === 'full') {
    return (
      <span
        className={className}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: Math.max(8, Math.round(size * 0.32)),
          userSelect: 'none',
          ...style,
        }}
      >
        <img
          src="/sol-symbol.png"
          alt="Sol Calls"
          width={size}
          height={size}
          draggable={false}
          onError={() => setFailed(true)}
          style={{
            width: size,
            height: size,
            objectFit: 'contain',
            display: 'block',
            flexShrink: 0,
          }}
        />
        <span
          className="navbar-brand-shimmer"
          style={{
            fontFamily: 'var(--font-display)',
            fontSize: Math.max(15, Math.round(size * 0.64)),
            fontWeight: 700,
            letterSpacing: '0.04em',
            color: '#FFFFFF',
            lineHeight: 1,
            textTransform: 'uppercase',
            whiteSpace: 'nowrap',
          }}
        >
          SOL CALLS
        </span>
      </span>
    )
  }

  return (
    <img
      src="/sol-symbol.png"
      alt="Sol Calls"
      width={size}
      height={size}
      className={className}
      draggable={false}
      onError={() => setFailed(true)}
      style={{
        width: size,
        height: size,
        objectFit: 'contain',
        display: 'block',
        ...style,
      }}
    />
  )
}
