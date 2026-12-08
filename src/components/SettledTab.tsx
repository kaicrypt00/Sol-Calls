import { useState } from 'react'
import { type DbPrediction } from '../lib/supabase'
import PredictionCard from './PredictionCard'
import { IconTrophy } from './Icons'

interface SettledTabProps {
  predictions: DbPrediction[] | null
  onUpdate?: () => void
}

type SettledFilter = 'all' | 'yes_wins' | 'no_wins' | 'refunded'

const SETTLED_PAGE_SIZE = 6

export default function SettledTab({ predictions, onUpdate }: SettledTabProps) {
  const [filter, setFilter] = useState<SettledFilter>('all')
  const [visibleCount, setVisibleCount] = useState(SETTLED_PAGE_SIZE)

  const settled = (predictions ?? [])
    .filter(p => p.status === 'yes_wins' || p.status === 'no_wins' || p.status === 'refunded')
    .sort((a, b) => new Date(b.settled_at ?? 0).getTime() - new Date(a.settled_at ?? 0).getTime())

  if (predictions === null) {
    return (
      <div className="prediction-grid">
        {[0, 1, 2].map(i => (
          <div key={i} className="glass-card skeleton" style={{ height: 280 }} />
        ))}
      </div>
    )
  }

  if (settled.length === 0) {
    return (
      <div
        className="glass-card"
        style={{
          textAlign: 'center',
          padding: '64px 24px',
          borderRadius: 20,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
        }}
      >
        <div
          style={{
            width: 64,
            height: 64,
            borderRadius: 16,
            background: 'rgba(153, 69, 255, 0.14)',
            border: '1px solid rgba(153, 69, 255, 0.32)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            marginBottom: 20,
            color: 'var(--accent-bright)',
          }}
        >
          <IconTrophy size={30} />
        </div>
        <h3 style={{ fontFamily: 'var(--font-display)', fontSize: 20, fontWeight: 700, marginBottom: 8, color: 'var(--text-primary)' }}>
          No settled calls yet
        </h3>
        <p style={{ color: 'var(--text-secondary)', fontSize: 14, margin: 0 }}>
          Settled and refunded predictions will appear here once finalized.
        </p>
      </div>
    )
  }

  const yesWins  = settled.filter(p => p.status === 'yes_wins').length
  const noWins   = settled.filter(p => p.status === 'no_wins').length
  const refunded = settled.filter(p => p.status === 'refunded').length

  const displayed = filter === 'all' ? settled : settled.filter(p => p.status === filter)
  const visible = displayed.slice(0, visibleCount)
  const hasMore = displayed.length > visibleCount

  return (
    <>
      {/* Interactive filter stats grid */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))',
          gap: 10,
          marginBottom: 24,
        }}
      >
        {[
          { key: 'all' as const,      label: 'Total Settled', value: settled.length, accentColor: 'var(--accent-bright)', activeBorder: 'rgba(153, 69, 255, 0.58)', activeBg: 'linear-gradient(135deg, rgba(153, 69, 255, 0.22) 0%, rgba(20, 20, 32, 0.68) 100%)' },
          { key: 'yes_wins' as const, label: 'YES Wins',      value: yesWins,        accentColor: '#14F195',              activeBorder: 'rgba(20, 241, 149, 0.58)', activeBg: 'linear-gradient(135deg, rgba(20, 241, 149, 0.16) 0%, rgba(16, 22, 22, 0.68) 100%)' },
          { key: 'no_wins' as const,  label: 'NO Wins',       value: noWins,         accentColor: '#f87171',              activeBorder: 'rgba(248, 113, 113, 0.58)', activeBg: 'linear-gradient(135deg, rgba(248, 113, 113, 0.16) 0%, rgba(24, 16, 20, 0.68) 100%)' },
          { key: 'refunded' as const, label: 'Refunded',      value: refunded,       accentColor: '#fbbf24',              activeBorder: 'rgba(251, 191, 36, 0.52)', activeBg: 'linear-gradient(135deg, rgba(251, 191, 36, 0.14) 0%, rgba(22, 20, 18, 0.68) 100%)' },
        ].map(s => {
          const active = filter === s.key
          return (
            <button
              key={s.label}
              type="button"
              onClick={() => { setFilter(s.key); setVisibleCount(SETTLED_PAGE_SIZE) }}
              className="settled-stat-card"
              style={{
                padding: '15px 18px',
                minHeight: 72,
                borderRadius: 14,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                gap: 6,
                textAlign: 'left',
                cursor: 'pointer',
                background: active
                  ? s.activeBg
                  : 'linear-gradient(155deg, rgba(28, 25, 42, 0.52) 0%, rgba(14, 14, 22, 0.64) 100%)',
                border: `1px solid ${active ? s.activeBorder : 'rgba(255, 255, 255, 0.11)'}`,
                backdropFilter: 'blur(18px) saturate(145%)',
                WebkitBackdropFilter: 'blur(18px) saturate(145%)',
                boxShadow: active
                  ? '0 10px 28px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.16)'
                  : '0 8px 22px rgba(0, 0, 0, 0.36), inset 0 1px 0 rgba(255, 255, 255, 0.1)',
              }}
            >
              <div style={{ fontSize: 10.5, color: active ? s.accentColor : 'var(--text-tertiary)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.1em', position: 'relative', zIndex: 1 }}>
                {s.label}
              </div>
              <div className="font-mono tabular-nums" style={{ fontSize: 23, fontWeight: 700, color: active && s.key !== 'all' ? s.accentColor : 'var(--text-primary)', lineHeight: 1.1, position: 'relative', zIndex: 1 }}>
                {s.value}
              </div>
            </button>
          )
        })}
      </div>

      {displayed.length === 0 ? (
        <div className="profile-glass-panel" style={{ textAlign: 'center', padding: '56px 24px', borderRadius: 20 }}>
          <p style={{ color: 'var(--text-secondary)', fontSize: 14, margin: 0 }}>
            No {filter === 'refunded' ? 'refunded' : filter === 'yes_wins' ? 'YES winning' : 'NO winning'} markets yet.
          </p>
        </div>
      ) : (
        <>
          <div className="prediction-grid">
            {visible.map(p => <PredictionCard key={p.id} prediction={p} onUpdate={onUpdate} />)}
          </div>
          {(hasMore || visibleCount > SETTLED_PAGE_SIZE) && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap', gap: 12, marginTop: 32 }}>
              {hasMore && (
                <button
                  type="button"
                  onClick={() => setVisibleCount(c => c + SETTLED_PAGE_SIZE)}
                  className="btn-secondary"
                  style={{ padding: '10px 28px', minHeight: 44, fontSize: 13, fontWeight: 700 }}
                >
                  Show More (+{Math.min(SETTLED_PAGE_SIZE, displayed.length - visibleCount)})
                </button>
              )}
              {visibleCount > SETTLED_PAGE_SIZE && (
                <button
                  type="button"
                  onClick={() => setVisibleCount(SETTLED_PAGE_SIZE)}
                  className="btn-secondary"
                  style={{ padding: '10px 22px', minHeight: 44, fontSize: 13 }}
                >
                  Show Less
                </button>
              )}
            </div>
          )}
        </>
      )}
    </>
  )
}
