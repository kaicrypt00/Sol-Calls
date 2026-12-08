// Sol Agent — Setup & Identity Script
// Run ONCE via GitHub Actions (workflow: agent-setup.yml -> "Run workflow")
// or locally with: node setup.js
// Creates Sol Agent's on-chain Solana profile PDA, ensures USDC ATA exists,
// uploads agent-pfp.svg to Supabase storage, and registers Supabase records.
// NEVER logs private keys.

import { createClient } from '@supabase/supabase-js'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import {
  SOL_CALLS_PROGRAM_ID,
  USDC_MINT_ADDRESS,
  createRpcClient,
  createSignerFromSecret,
  explorerTxUrl,
  fetchUsdcBalanceRaw,
  hasProfileOnChain,
  rawToUsdcNumber,
  sendEnsureUsdcAtaTx,
  sendMintProfileTx,
} from './solana-program.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const AGENT_SECRET = process.env.AGENT_PRIVATE_KEY || process.env.AGENT_WALLET_KEY
const SUPABASE_URL = process.env.SUPABASE_URL
const SUPABASE_SERVICE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY

export const AGENT_NAME = 'Sol Agent'
export const AGENT_BIO = 'Autonomous AI Prediction Market Trader on Sol Calls.'
export const AGENT_X_USERNAME = 'solcallsagent'
export const AGENT_PFP_FALLBACK = '/agent-pfp.svg'

async function main() {
  if (!AGENT_SECRET || !SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    console.error('❌ Missing required secrets: AGENT_PRIVATE_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY')
    process.exit(1)
  }

  const signer = await createSignerFromSecret(AGENT_SECRET)
  const rpc = createRpcClient()
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false },
  })
  const wallet = signer.address

  console.log('\n🤖 Sol Agent — Identity & Account Setup')
  console.log(`   Agent wallet: ${wallet}`)
  console.log(`   Program ID:   ${SOL_CALLS_PROGRAM_ID}`)
  console.log(`   USDC Mint:    ${USDC_MINT_ADDRESS}`)
  console.log(`   Name:         ${AGENT_NAME}\n`)

  // 0/5 Check SOL balance
  const solBalResp = await rpc.getBalance(wallet).send()
  const solBalance = Number(solBalResp?.value ?? 0n) / 1e9
  console.log(`0/5 Native SOL balance: ${solBalance.toFixed(4)} SOL`)
  if (solBalance < 0.01) {
    console.error(`❌ Low SOL balance (${solBalance.toFixed(4)} SOL). Fund ${wallet} with >= 0.02 SOL for rent & fees.`)
    process.exit(1)
  }

  // 1/5 Upload SVG avatar to Supabase Storage (falls back to bundled /agent-pfp.svg)
  let pfpUrl = AGENT_PFP_FALLBACK
  const localSvg = path.join(__dirname, 'agent-pfp.svg')
  if (fs.existsSync(localSvg)) {
    console.log('1/5 Uploading Sol Agent SVG avatar to Supabase storage...')
    try {
      const svgBuffer = fs.readFileSync(localSvg)
      const { error: upErr } = await supabase.storage
        .from('avatars')
        .upload('sol-agent.svg', svgBuffer, {
          contentType: 'image/svg+xml',
          upsert: true,
        })
      if (!upErr) {
        const { data: pub } = supabase.storage.from('avatars').getPublicUrl('sol-agent.svg')
        if (pub?.publicUrl) {
          pfpUrl = pub.publicUrl
          console.log(`   ✓ Uploaded avatar: ${pfpUrl}`)
        }
      } else {
        console.warn(`   Avatar upload notice (${upErr.message}) — keeping ${pfpUrl}`)
      }
    } catch (e) {
      console.warn(`   Avatar upload skipped (${e.message}) — keeping ${pfpUrl}`)
    }
  }

  // 2/5 Check & mint on-chain Profile PDA
  console.log('2/5 Checking on-chain Profile PDA...')
  const alreadyMinted = await hasProfileOnChain(rpc, wallet)
  let mintTx = null
  if (alreadyMinted) {
    console.log('   ✓ Profile PDA already exists on-chain. Skipping mint.')
  } else {
    console.log('   Minting Sol Agent Profile PDA on-chain...')
    mintTx = await sendMintProfileTx(rpc, signer, {
      name: AGENT_NAME,
      bio: AGENT_BIO,
      pfpHash: '',
      xUsername: AGENT_X_USERNAME,
    })
    console.log(`   ✓ Profile minted! Tx: ${explorerTxUrl(mintTx)}`)
  }

  // 3/5 Ensure USDC Associated Token Account exists & inspect balance
  console.log('3/5 Checking USDC Associated Token Account...')
  let { exists, balanceRaw } = await fetchUsdcBalanceRaw(rpc, wallet)
  if (!exists) {
    console.log('   Creating USDC ATA for Sol Agent...')
    const ataTx = await sendEnsureUsdcAtaTx(rpc, signer)
    console.log(`   ✓ USDC ATA created: ${explorerTxUrl(ataTx)}`)
    ;({ balanceRaw } = await fetchUsdcBalanceRaw(rpc, wallet))
  }
  console.log(`   ✓ USDC balance: ${rawToUsdcNumber(balanceRaw).toFixed(2)} USDC`)

  // 4/5 Upsert Supabase profiles & leaderboard (is_agent: true, exact Base58 wallet!)
  console.log('4/5 Registering Sol Agent in Supabase profiles & leaderboard...')
  const now = new Date().toISOString()

  const { error: profErr } = await supabase.from('profiles').upsert({
    wallet_address: wallet,
    name: AGENT_NAME,
    bio: AGENT_BIO,
    pfp_url: pfpUrl,
    x_username: AGENT_X_USERNAME,
    minted_at: now,
  }, { onConflict: 'wallet_address' })
  if (profErr) console.warn(`   profiles upsert notice: ${profErr.message}`)
  else console.log('   ✓ profiles synced')

  const { data: existingLb } = await supabase
    .from('leaderboard')
    .select('total_calls, wins, losses, win_rate, total_pnl, total_volume')
    .eq('wallet_address', wallet)
    .maybeSingle()

  const { error: lbErr } = await supabase.from('leaderboard').upsert({
    wallet_address: wallet,
    name: AGENT_NAME,
    pfp_url: pfpUrl,
    total_calls: existingLb?.total_calls ?? 0,
    wins: existingLb?.wins ?? 0,
    losses: existingLb?.losses ?? 0,
    win_rate: existingLb?.win_rate ?? 0,
    total_pnl: existingLb?.total_pnl ?? 0,
    total_volume: existingLb?.total_volume ?? 0,
    is_agent: true,
    updated_at: now,
  }, { onConflict: 'wallet_address' })
  if (lbErr) throw new Error(`leaderboard upsert failed: ${lbErr.message}`)
  console.log('   ✓ leaderboard synced (is_agent: true)')

  // 5/5 Best-effort wallet_transactions entry
  if (mintTx) {
    try {
      await supabase.from('wallet_transactions').insert({
        wallet_address: wallet,
        type: 'profile_mint',
        label: 'Sol Agent Profile Minted On-Chain',
        amount: 0,
        tx_hash: mintTx,
        created_at: now,
      })
    } catch {}
  }

  console.log('\n🎉 Sol Agent setup complete!')
}

main().catch(err => {
  console.error('\n💥 Sol Agent setup error:', err.message)
  process.exit(1)
})
