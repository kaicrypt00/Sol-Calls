import { IS_SUPABASE_CONFIGURED, supabase, type DbBet, type DbPrediction } from './supabase'
import { invokeSolSync } from './solSync'
import { seedCachedUserBetsFromRows } from './userBetCache'
import { getClaimable, PredictionStatus, type ClaimableSummary } from '../solana'

export const EVENT_PROFILE_SNAPSHOT_UPDATED = 'solcalls:profile-snapshot-updated'
const SNAPSHOT_PREFIX = 'sol_profile_snapshot_'
const PAGE_SIZE = 20

export interface BetChainState {
  claimed: boolean
  canClaimWinnings: boolean
  canClaimRefund: boolean
  claimableAmount: string
  grossAmount?: string
  feeAmount?: string
  onChainStatus: number
}

export interface ProfileSnapshot {
  bets: DbBet[]
  titles: Record<number, string>
  chainStates: Record<string, BetChainState>
  ts: number
}

export function readProfileSnapshot(walletAddr: string | null | undefined): ProfileSnapshot | null {
  if (!walletAddr) return null
  try {
    const raw = localStorage.getItem(SNAPSHOT_PREFIX + walletAddr)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<ProfileSnapshot>
    if (!parsed || !Array.isArray(parsed.bets)) return null
    return {
      bets: parsed.bets,
      titles: parsed.titles && typeof parsed.titles === 'object' ? parsed.titles : {},
      chainStates: parsed.chainStates && typeof parsed.chainStates === 'object' ? parsed.chainStates : {},
      ts: typeof parsed.ts === 'number' ? parsed.ts : Date.now(),
    }
  } catch {
    return null
  }
}

export function writeProfileSnapshot(
  walletAddr: string | null | undefined,
  patch: Partial<Omit<ProfileSnapshot, 'ts'>>,
): void {
  if (!walletAddr) return
  try {
    const existing = readProfileSnapshot(walletAddr)
    const next: ProfileSnapshot = {
      bets: patch.bets ?? existing?.bets ?? [],
      titles: { ...(existing?.titles ?? {}), ...(patch.titles ?? {}) },
      chainStates: patch.chainStates ?? existing?.chainStates ?? {},
      ts: Date.now(),
    }
    localStorage.setItem(SNAPSHOT_PREFIX + walletAddr, JSON.stringify(next))
  } catch { /* storage full */ }
}

export function summaryToBetChainState(bet: DbBet, summary: ClaimableSummary): BetChainState {
  const predStatus = summary.onChainStatus
  if (summary.claimed) {
    return {
      claimed: true,
      canClaimWinnings: false,
      canClaimRefund: false,
      claimableAmount: '0',
      onChainStatus: predStatus,
    }
  }
  if (summary.canClaimRefund || (summary.hasBet && bet.result === 'refunded')) {
    return {
      claimed: false,
      canClaimWinnings: false,
      canClaimRefund: true,
      claimableAmount: summary.claimableDisplay,
      onChainStatus: Number(PredictionStatus.Refunded),
    }
  }
  if (summary.canClaimWinnings) {
    return {
      claimed: false,
      canClaimWinnings: true,
      canClaimRefund: false,
      claimableAmount: summary.claimableDisplay,
      grossAmount: summary.grossDisplay,
      feeAmount: summary.feeDisplay,
      onChainStatus: predStatus,
    }
  }
  return {
    claimed: false,
    canClaimWinnings: false,
    canClaimRefund: false,
    claimableAmount: '0',
    onChainStatus: predStatus,
  }
}

export function pruneStaleChainStates(
  betRows: DbBet[],
  rawStates: Record<string, BetChainState>,
  predictions: ReadonlyArray<Pick<DbPrediction, 'id' | 'status'>> | null | undefined,
): { cleanStates: Record<string, BetChainState>; hasUnverified: boolean } {
  const predStatusMap: Record<number, string> = {}
  if (predictions) {
    for (const pr of predictions) predStatusMap[pr.id] = pr.status
  }
  const cleanStates: Record<string, BetChainState> = {}
  let hasUnverified = false

  for (const b of betRows) {
    const key = String(b.prediction_id)
    const st = rawStates[key]
    const predStatus = predStatusMap[b.prediction_id]
    const predSettled = predStatus === 'yes_wins' || predStatus === 'no_wins' || predStatus === 'refunded'
    const betWonOrRefunded = b.result === 'won' || b.result === 'refunded'

    const isStale =
      !st ||
      ((predSettled || betWonOrRefunded) && st.onChainStatus < Number(PredictionStatus.YesWins)) ||
      (b.result === 'won' && !st.claimed && !st.canClaimWinnings)

    if (isStale) {
      hasUnverified = true
    } else {
      cleanStates[key] = st
    }
  }
  return { cleanStates, hasUnverified }
}

const inFlightByWallet = new Map<string, Promise<ProfileSnapshot | null>>()

/**
 * Fetches page-0 bets, missing titles, and live on-chain claimable state for open/unclaimed
 * markets, updates `sol_profile_snapshot_<wallet>`, and broadcasts EVENT_PROFILE_SNAPSHOT_UPDATED.
 */
export async function syncProfileSnapshotForWallet(
  walletAddr: string,
  cachedPredictions: ReadonlyArray<Pick<DbPrediction, 'id' | 'title' | 'status'>> | null | undefined,
  healedIds?: Set<number>,
): Promise<ProfileSnapshot | null> {
  if (!IS_SUPABASE_CONFIGURED || !walletAddr) return null
  const existing = inFlightByWallet.get(walletAddr)
  if (existing) return existing

  const run = (async (): Promise<ProfileSnapshot | null> => {
    try {
      const { data } = await supabase
        .from('bets')
        .select('*')
        .eq('wallet_address', walletAddr)
        .order('created_at', { ascending: false })
        .range(0, PAGE_SIZE - 1)
      if (!data) return null

      const betRows = data as DbBet[]
      seedCachedUserBetsFromRows(walletAddr, betRows)

      const prevSnap = readProfileSnapshot(walletAddr)
      const titles: Record<number, string> = { ...(prevSnap?.titles ?? {}) }
      if (cachedPredictions) {
        for (const pr of cachedPredictions) titles[pr.id] = pr.title
      }

      const missingIds = [...new Set(betRows.map(b => b.prediction_id))].filter(id => !titles[id])
      if (missingIds.length > 0) {
        const { data: predTitles } = await supabase
          .from('predictions_display')
          .select('id,title')
          .in('id', missingIds)
        if (predTitles) {
          ;(predTitles as { id: number; title: string }[]).forEach(p => { titles[p.id] = p.title })
        }
      }

      const prevStates = prevSnap?.chainStates ?? {}
      const chainStates: Record<string, BetChainState> = {}
      const toCheck: DbBet[] = []

      for (const b of betRows) {
        const key = String(b.prediction_id)
        const prevSt = prevStates[key]
        // Skip RPC only for rows already proven lost (settled) or claimed on-chain
        const alreadyFinal =
          (prevSt?.claimed === true) ||
          (b.result === 'lost' && prevSt && prevSt.onChainStatus >= Number(PredictionStatus.YesWins))
        if (alreadyFinal && prevSt) {
          chainStates[key] = prevSt
        } else {
          toCheck.push(b)
        }
      }

      const patchedBets = [...betRows]
      if (toCheck.length > 0) {
        await Promise.all(toCheck.map(async b => {
          try {
            const summary = await getClaimable(BigInt(b.prediction_id), walletAddr)
            chainStates[String(b.prediction_id)] = summaryToBetChainState(b, summary)
            if (
              b.result === 'pending' &&
              summary.hasBet &&
              (summary.claimed || summary.onChainStatus >= Number(PredictionStatus.YesWins)) &&
              !healedIds?.has(b.prediction_id)
            ) {
              healedIds?.add(b.prediction_id)
              const idx = patchedBets.findIndex(r => r.id === b.id)
              if (idx >= 0) {
                if (summary.canClaimRefund || summary.onChainStatus === Number(PredictionStatus.Refunded)) {
                  patchedBets[idx] = { ...patchedBets[idx], result: 'refunded', payout: Number(b.amount) }
                } else if (summary.canClaimWinnings) {
                  patchedBets[idx] = { ...patchedBets[idx], result: 'won', payout: parseFloat(summary.claimableDisplay || '0') }
                } else if (!summary.claimed) {
                  patchedBets[idx] = { ...patchedBets[idx], result: 'lost', payout: 0 }
                }
              }
              invokeSolSync({
                action: 'heal_bet',
                predictionId: b.prediction_id,
                walletAddress: walletAddr,
              }).catch(() => {})
            }
          } catch {
            const fallback = prevStates[String(b.prediction_id)]
            if (fallback) chainStates[String(b.prediction_id)] = fallback
          }
        }))
      }

      const snap: ProfileSnapshot = { bets: patchedBets, titles, chainStates, ts: Date.now() }
      writeProfileSnapshot(walletAddr, snap)
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(EVENT_PROFILE_SNAPSHOT_UPDATED, { detail: { wallet: walletAddr } }))
      }
      return snap
    } catch {
      return null
    } finally {
      inFlightByWallet.delete(walletAddr)
    }
  })()

  inFlightByWallet.set(walletAddr, run)
  return run
}
