import { createClient } from '@supabase/supabase-js'
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../constants'

export const IS_SUPABASE_CONFIGURED = Boolean(
  SUPABASE_URL && /^https?:\/\//i.test(SUPABASE_URL) && SUPABASE_ANON_KEY,
)

export const supabase = createClient(
  IS_SUPABASE_CONFIGURED ? SUPABASE_URL : 'https://unconfigured.supabase.invalid',
  IS_SUPABASE_CONFIGURED ? SUPABASE_ANON_KEY : 'unconfigured-anon-key',
)

// ---- Types matching the corrected Supabase schema ----

export interface DbProfile {
  wallet_address: string
  name: string
  bio: string
  pfp_url: string
  x_username: string
  minted_at: string
}

export interface DbLeaderboard {
  wallet_address: string
  name: string
  pfp_url: string
  total_calls: number
  wins: number
  losses: number
  win_rate: number
  total_pnl: number
  total_volume: number
  is_agent: boolean
  updated_at: string
}

export interface EcoMonitorConfig {
  condition_type: string
  threshold?: string | null
  activation_timestamp?: number
  last_value?: number | null
  last_checked_at?: string | null
}

export interface DbPrediction {
  id: number
  title: string
  description: string
  banner_url: string | null
  deadline: string
  no_deadline: boolean
  status: 'open' | 'locked' | 'yes_wins' | 'no_wins' | 'refunded' | 'deleted'
  yes_pool: number
  no_pool: number
  category: string
  winner: string | null
  settled_at: string | null
  x_monitor: XMonitorConfig | null
  eco_monitor?: EcoMonitorConfig | null
  created_at: string
}

export interface XMonitorConfig {
  handle: string
  condition_type: string
  threshold: string | null
  tweet_id: string | null
  last_tweet_id: string | null
  last_pfp_url: string | null
  activation_timestamp: number
  tracking_tweet_id: string | null
  found_integration_count?: number
  found_integration_tweet_ids?: string[]
  found_integration_names?: string[]
  found_integration_posts?: { url?: string; entity?: string; text?: string; date?: string }[]
  last_integration_tweet?: { id?: string; text?: string; date?: string; entity?: string } | null
  found_partnership_count?: number
  found_partnership_tweet_ids?: string[]
  found_partnership_names?: string[]
  found_partnership_posts?: { url?: string; entity?: string; text?: string; date?: string }[]
  last_partnership_tweet?: { id?: string; text?: string; date?: string; entity?: string } | null
  quantum_scanned_ids?: string[]
  quantum_proof_post?: { url?: string; text?: string; date?: string } | null
}

export interface DbBet {
  id: number
  prediction_id: number
  wallet_address: string
  side: 'YES' | 'NO'
  amount: number
  result: 'pending' | 'won' | 'lost' | 'refunded'
  payout: number
  tx_hash: string
  created_at: string
}

export interface DbTemplate {
  id: string
  title: string
  description: string
  created_at: string
}

export interface DbWalletTransaction {
  id: string
  wallet_address: string
  type: 'bet' | 'claim' | 'refund' | 'deposit' | 'withdrawal' | 'profile_creation' | 'admin_action'
  label: string
  amount: number | null
  tx_hash: string
  created_at: string
}

export interface DbXMonitorLog {
  id: string
  prediction_id: number
  handle: string
  condition_type: string
  current_value: string
  threshold: string
  triggered: boolean
  action_taken: string
  error: string | null
  raw_data: unknown
  checked_at: string
}
