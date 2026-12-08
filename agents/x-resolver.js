// Autonomous X Monitor & Resolver for Sol Calls — runs every 5 minutes via GitHub Actions.
// Uses fxtwitter API & fxtwitter RSS feed (`https://fxtwitter.com/<handle>/feed.xml`) to watch
// X handles/posts configured on open markets, signs `lock_betting` on Solana when triggers fire
// or deadlines pass, and logs every check to Supabase `x_monitor_logs`.
//
// Supported condition_types (15 — matches AdminPage.tsx 1-to-1):
//   ACCOUNT:     follower_count, tweet_count, pfp_change, new_post
//   NEXT TWEET:  next_tweet_views, next_tweet_likes, next_tweet_reposts, next_tweet_replies
//   POST URL:    post_views, post_likes, post_reposts, post_replies
//   ECOSYSTEM:   new_integration, new_partnership, quantum_proof
//
// NOTE: Resolver can ONLY call `lock_betting` — it NEVER declares winners or accesses vault funds.

import { createClient } from '@supabase/supabase-js'
import {
  SOL_CALLS_PROGRAM_ID,
  createRpcClient,
  createSignerFromSecret,
  explorerTxUrl,
  fetchPredictionOnChain,
  rawToUsdcNumber,
  sendLockBettingTx,
} from './solana-program.js'

const RESOLVER_SECRET = process.env.RESOLVER_PRIVATE_KEY || process.env.RESOLVER_KEY
const SUPABASE_URL = process.env.SUPABASE_URL
const SUPABASE_SERVICE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY

const sleep = ms => new Promise(r => setTimeout(r, ms))
const cleanHandle = h => String(h || '').replace(/^@/, '').trim()

const FX_HEADERS = {
  'User-Agent': 'SolCallsResolver/1.0',
  Accept: 'application/json',
}

async function withRetry(fn, maxAttempts = 2, delayMs = 10_000, label = '') {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const result = await fn()
      if (Array.isArray(result) && result.length === 0 && attempt < maxAttempts) {
        console.warn(`    ⏳ ${label} returned 0 tweets (attempt ${attempt}/${maxAttempts}), retrying in ${delayMs / 1000}s...`)
        await sleep(delayMs)
        continue
      }
      return result
    } catch (e) {
      if (attempt < maxAttempts) {
        console.warn(`    ⏳ ${label} failed (${e.message}), retrying in ${delayMs / 1000}s...`)
        await sleep(delayMs)
      } else {
        throw e
      }
    }
  }
  return []
}

// ─── FXTWITTER PROFILE, TWEET & RSS HELPERS ───────────────────────────────────

async function fetchUserProfile(handle) {
  const clean = cleanHandle(handle)
  try {
    const res = await fetch(`https://api.fxtwitter.com/${clean}`, {
      headers: FX_HEADERS,
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json()
    return data?.user ?? null
  } catch (e) {
    console.warn(`  ⚠️ fetchUserProfile(@${clean}) failed: ${e.message}`)
    return null
  }
}

async function fetchTweet(handle, tweetId) {
  const clean = cleanHandle(handle)
  try {
    const res = await fetch(`https://api.fxtwitter.com/${clean}/status/${tweetId}`, {
      headers: FX_HEADERS,
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json()
    return data?.tweet ?? null
  } catch (e) {
    console.warn(`  ⚠️ fetchTweet(@${clean}/${tweetId}) failed: ${e.message}`)
    return null
  }
}

function parseRssTweets(xml, handle) {
  const items = []
  const itemRegex = /<item>([\s\S]*?)<\/item>/g
  let match
  while ((match = itemRegex.exec(xml)) !== null) {
    const itemXml = match[1]
    const linkMatch = itemXml.match(/<link>(https?:\/\/[^<]+)<\/link>/)
    const pubMatch = itemXml.match(/<pubDate>([^<]+)<\/pubDate>/)
    const titleMatch =
      itemXml.match(/<title><!\[CDATA\[([^\]]*)\]\]><\/title>/) ||
      itemXml.match(/<title>([^<]*)<\/title>/)
    const descMatch =
      itemXml.match(/<description><!\[CDATA\[([^\]]*)\]\]><\/description>/) ||
      itemXml.match(/<description>([^<]*)<\/description>/)

    if (!linkMatch) continue
    const url = linkMatch[1].trim()
    const urlLower = url.toLowerCase()
    if (!urlLower.includes('x.com/') && !urlLower.includes('twitter.com/')) continue
    if (!urlLower.includes('/status/')) continue

    const statusMatch = url.match(/\/status\/(\d+)/)
    if (!statusMatch) continue

    const authorMatch = url.match(/(?:x|twitter)\.com\/([^/]+)\/status\//i)
    const tweetAuthor = authorMatch ? authorMatch[1] : cleanHandle(handle)

    const id = statusMatch[1]
    const pubDate = pubMatch ? pubMatch[1].trim() : null
    const timestamp = pubDate ? Math.floor(new Date(pubDate).getTime() / 1000) : 0
    const title = titleMatch ? titleMatch[1].trim() : ''
    const rawDesc = descMatch ? descMatch[1].trim() : ''
    const description = rawDesc.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    const fullText = description.length > title.length ? description : title

    items.push({ id, url, title, fullText, pubDate, timestamp, tweetAuthor })
  }
  return items
}

async function fetchTweetsViaRss(handle) {
  const clean = cleanHandle(handle)
  try {
    const res = await fetch(`https://fxtwitter.com/${clean}/feed.xml`, {
      headers: {
        'User-Agent': 'SolCallsResolver/1.0',
        Accept: 'application/rss+xml, application/xml, text/xml',
      },
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const xml = await res.text()
    const tweets = parseRssTweets(xml, clean)
    tweets.sort((a, b) => b.timestamp - a.timestamp)
    return tweets
  } catch (e) {
    console.warn(`  ⚠️ fetchTweetsViaRss(@${clean}) failed: ${e.message}`)
    return []
  }
}

// ─── SOLANA ECOSYSTEM WHOLE-POST CLASSIFIERS & EXTRACTORS ────────────────────

function normalizePostText(text) {
  return String(text || '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function mentionsSolana(text, handle) {
  if (cleanHandle(handle).toLowerCase() === 'solana') return true
  return /\bsolana\b|#solana|@solana/i.test(text)
}

function hasFutureIntegrationSpeculation(fullText) {
  return /\bcoming\s+soon\b|\bwill\s+(?:soon\s+)?be\s+live\b|\bwill\s+launch\b|\bcoming\s+to\s+solana\b|\bsoon\s+on\s+solana\b|\blaunching\s+soon\b|\bplanned\s+for\b|\bplans\s+to\s+(?:launch|integrate)\b|\bnot\s+yet\s+live\b|\bexpected\s+to\b|\bupcoming\b|\bin\s+the\s+future\b|\bnext\s+week\b|\bnext\s+month\b|\bin\s+talks\b|\bwould\s+love\s+to\b/i.test(
    fullText,
  )
}

function isLiveOrBuildingIntegration(text, handle) {
  const clean = normalizePostText(text)
  if (!clean || !mentionsSolana(clean, handle)) return false
  return (
    /\b(?:is|are)\s+(?:now\s+|officially\s+)?live\s+on\s+solana\b/i.test(clean) ||
    /\b(?:now\s+|officially\s+)?live\s+on\s+solana(?:\s+(?:mainnet|devnet|testnet))?\b/i.test(clean) ||
    /\b(?:launched|deployed|shipped|integrated|building|built)\s+on\s+solana(?:\s+(?:mainnet|devnet|testnet))?\b/i.test(clean) ||
    /\bnow\s+(?:supports|integrated\s+with)\s+solana\b/i.test(clean) ||
    /\bnew\s+(?:dapp|protocol|integration|program|bridge|dex|wallet|oracle|app)\s+(?:is\s+)?(?:now\s+)?(?:live|launched|deployed|building)\s+on\s+solana\b/i.test(clean) ||
    /\b(?:live|launched|deployed)\s+on\s+(?:solana\s+)?(?:mainnet|devnet|testnet)\b/i.test(clean)
  )
}

function evaluateSolanaIntegration(fullText, handle, tweetId) {
  const clean = normalizePostText(fullText)
  if (!isLiveOrBuildingIntegration(clean, handle)) return []
  if (hasFutureIntegrationSpeculation(clean)) return []

  const found = new Set()
  for (const m of clean.matchAll(/([@\w][\w.-]{1,30})\s+(?:is|has)\s+(?:now\s+)?(?:live|launched|deployed|building)\s+on\s+solana/gi)) {
    const name = m[1].replace(/^@/, '').trim().toLowerCase()
    if (name && !/^(it|this|that|the|we|now|officially|just|solana)$/.test(name)) found.add(name)
  }
  for (const m of clean.matchAll(/([@\w][\w.-]{1,30})\s+now\s+(?:supports|integrated\s+with)\s+solana/gi)) {
    const name = m[1].replace(/^@/, '').trim().toLowerCase()
    if (name && !/^(it|this|that|the|we|solana)$/.test(name)) found.add(name)
  }
  if (found.size === 0) found.add(`_integration_${tweetId}`)
  return [...found]
}

function hasFuturePartnershipSpeculation(fullText) {
  return /\bwill\s+(?:soon\s+)?(?:partner|collaborate)\b|\bgoing\s+to\s+(?:partner|collaborate)\b|\bplan(?:s|ning)?\s+to\s+(?:partner|collaborate)\b|\bhope(?:s|ing)?\s+to\s+(?:partner|collaborate)\b|\bexpect(?:ed|ing)?\s+to\s+(?:partner|collaborate)\b|\b(?:could|might|would|should)\s+(?:partner|collaborate)\b|\b(?:partnership|collaboration)\s+(?:is\s+)?coming\s+soon\b|\bcoming\s+soon\b|\bsoon\s+to\s+(?:partner|collaborate)\b|\b(?:upcoming|rumored|rumoured|potential)\s+(?:solana\s+)?(?:partnership|collaboration)\b|\bin\s+talks\s+(?:to|with|for)\b|\bnot\s+(?:a|an)\s+(?:official\s+)?(?:partnership|collaboration)\b|\bno\s+(?:partnership|collaboration)\b|\bif\s+solana\s+(?:partner|collaborat)/i.test(
    fullText,
  )
}

function evaluateSolanaPartnership(fullText, handle, tweetId) {
  const clean = normalizePostText(fullText)
  if (!clean || !mentionsSolana(clean, handle)) return []

  const positiveMatch =
    /\b(?:has|have|just|proudly|officially|newly)?\s*partnered\s+with\b/i.test(clean) ||
    /\bpartner(?:s|ing)\s+with\b/i.test(clean) ||
    /\b(?:new|strategic|official|global|major|exciting)?\s*partnership\s+(?:with|between)\b/i.test(clean) ||
    /\b(?:has|have|just|proudly|officially|newly)?\s*collaborat(?:ed|es|ing)\s+with\b/i.test(clean) ||
    /\b(?:in\s+|new\s+|strategic\s+|official\s+)?collaboration\s+(?:with|between)\b/i.test(clean) ||
    /\b(?:excited|proud|thrilled|happy|delighted)\s+to\s+(?:announce|reveal|share|welcome).{0,65}\b(?:partner(?:ship|ed|ing)?|collaborat(?:ion|ing|ed)?)\b/i.test(clean) ||
    /\bannouncing\s+(?:our|a|the)?\s*(?:new\s+)?(?:strategic\s+)?(?:partner(?:ship|s)?|collaboration)\b/i.test(clean) ||
    /\b(?:teamed|teaming)\s+up\s+with\b|\bjoined\s+forces\s+with\b|\b(?:entered|formed|signed)\s+(?:a|an)\s+(?:strategic\s+)?(?:partnership|collaboration)\b/i.test(clean)

  if (!positiveMatch) return []
  if (hasFuturePartnershipSpeculation(clean)) return []

  const found = new Set()
  const partnerPatterns = [
    /\bpartner(?:ed|s|ing)?\s+with\s+([@\w][\w.&\- ]{1,32}?)(?=\s+(?:to|for|on|in|and|,|\.|!|\?|$))/gi,
    /\b(?:partnership|collaboration)\s+(?:with|between)\s+([@\w][\w.&\- ]{1,32}?)(?=\s+(?:to|for|on|in|and|,|\.|!|\?|$))/gi,
    /\bcollaborat(?:ed|es|ing)\s+with\s+([@\w][\w.&\- ]{1,32}?)(?=\s+(?:to|for|on|in|and|,|\.|!|\?|$))/gi,
    /\b(?:teamed|teaming)\s+up\s+with\s+([@\w][\w.&\- ]{1,32}?)(?=\s+(?:to|for|on|in|and|,|\.|!|\?|$))/gi,
    /\bjoined\s+forces\s+with\s+([@\w][\w.&\- ]{1,32}?)(?=\s+(?:to|for|on|in|and|,|\.|!|\?|$))/gi,
  ]
  for (const re of partnerPatterns) {
    for (const m of clean.matchAll(re)) {
      const name = m[1].replace(/^@/, '').trim().toLowerCase()
      if (name && name.length > 1 && !/^(us|them|solana|a|an|the)$/.test(name)) {
        found.add(name)
      }
    }
  }
  if (found.size === 0) found.add(`_partnership_${tweetId}`)
  return [...found]
}

function evaluateQuantumProofSolana(fullText, handle) {
  const clean = normalizePostText(fullText)
  if (!clean || !mentionsSolana(clean, handle)) return { matched: false }

  const hasQuantumTopic =
    /\bpost[\s-]?quantum\b|\bquantum[\s-]?(?:proof|resistant|safe|security|recovery|backup|signature|key|keys|glow)\b|\bquantumglow\b|\bfalcon[\s-]?512\b|\bml[\s-]?dsa\b|\bslh[\s-]?dsa\b/i.test(
      clean,
    )
  if (!hasQuantumTopic) return { matched: false }

  const isFutureOrWip =
    /\bwill\s+(?:be|go)\s+live\b|\bcoming\s+(?:soon|to\s+mainnet)\b|\bworking\s+on\b|\bwork\s+(?:is\s+)?(?:underway|going\s+on|in\s+progress)\b|\bin\s+development\b|\bunder\s+development\b|\bbeing\s+built\b|\broadmap\b|\btarget\s+date\b|\btargeted\s+for\b|\bexpected\s+to\b|\bplanned\s+for\b|\bupcoming\b|\btest\s+cluster\b|\btestnet\b|\bdevnet\b|\bprototyp(?:e|ing)\b|\bby\s+(?:january|february|march|april|may|june|july|august|september|october|november|december|\d{4})\b|\bend\s+of\s+20\d\d\b/i.test(
      clean,
    )
  if (isFutureOrWip) return { matched: false }

  const isLiveOnMainnet =
    /\b(?:is|are)\s+(?:now\s+|officially\s+)?live(?:\s+on\s+(?:solana|mainnet))?\b/i.test(clean) ||
    /\bnow\s+live\s+on\s+(?:solana|mainnet)\b/i.test(clean) ||
    /\blive\s+on\s+(?:solana\s+)?mainnet\b/i.test(clean) ||
    /\blive\s+on\s+solana\b/i.test(clean) ||
    /\b(?:activated|shipped|deployed|enabled|rolled\s+out|available)\s+on\s+(?:solana\s+)?mainnet\b/i.test(clean)

  return { matched: isLiveOnMainnet, text: clean }
}

async function runFeedPostCounter({ monitor, handle, threshold, activationTimestamp, mode }) {
  const target = Math.max(1, parseInt(threshold ?? '1', 10) || 1)
  const isPartner = mode === 'partnership'
  const idKey = isPartner ? 'found_partnership_tweet_ids' : 'found_integration_tweet_ids'
  const nameKey = isPartner ? 'found_partnership_names' : 'found_integration_names'
  const countKey = isPartner ? 'found_partnership_count' : 'found_integration_count'
  const lastKey = isPartner ? 'last_partnership_tweet' : 'last_integration_tweet'
  const postsKey = isPartner ? 'found_partnership_posts' : 'found_integration_posts'

  const foundIds = Array.isArray(monitor[idKey]) ? monitor[idKey] : []
  const foundNames = new Set(Array.isArray(monitor[nameKey]) ? monitor[nameKey] : [])
  let foundCount = typeof monitor[countKey] === 'number' ? monitor[countKey] : 0
  let lastMatch = monitor[lastKey] ?? null
  const foundPosts = Array.isArray(monitor[postsKey]) ? [...monitor[postsKey]] : []

  const tweets = await withRetry(
    () => fetchTweetsViaRss(handle),
    2,
    10_000,
    `fetchTweetsViaRss(@${handle})`,
  )
  const activationTs = activationTimestamp ?? 0
  const candidateTweets = tweets.filter(t => t.timestamp >= activationTs && !foundIds.includes(t.id))
  const lastScanned = tweets[0]
    ? { id: tweets[0].id, text: (tweets[0].fullText ?? tweets[0].title ?? '').slice(0, 120), date: tweets[0].pubDate }
    : null

  const evaluator = isPartner ? evaluateSolanaPartnership : evaluateSolanaIntegration
  const newlyFoundIds = []

  for (const tweet of candidateTweets) {
    const postText = tweet.fullText ?? tweet.title ?? ''
    let verifiedText = postText
    // Fetch full post text via fxtwitter so truncated RSS never hides contradictions or key clauses
    try {
      await sleep(1200)
      const tweetHandle = tweet.tweetAuthor ?? cleanHandle(handle)
      const fullTweet = await fetchTweet(tweetHandle, tweet.id)
      if (fullTweet?.text) verifiedText = fullTweet.text
    } catch {}

    const entities = evaluator(verifiedText, handle, tweet.id)
    for (const entity of entities) {
      if (foundNames.has(entity)) continue
      foundNames.add(entity)
      foundCount++
      if (!lastMatch) lastMatch = { id: tweet.id, url: tweet.url, text: verifiedText.slice(0, 120), date: tweet.pubDate, entity }
      foundPosts.push({ url: tweet.url, entity, text: verifiedText.slice(0, 140), date: tweet.pubDate })
      console.log(`    ${isPartner ? '🤝 New Solana partnership' : '🔌 New Solana integration'} confirmed: "${entity}"`)
      if (foundCount >= target) break
    }

    newlyFoundIds.push(tweet.id)
    if (foundCount >= target) break
    await sleep(600)
  }

  const allFoundIds = [...foundIds, ...newlyFoundIds]
  const triggered = foundCount >= target
  const unitWord = isPartner ? 'partnerships' : 'integrations'
  const statusLine = lastMatch
    ? `Found ${foundCount} of ${target} ${unitWord} · Last: ${(lastMatch.text ?? '').slice(0, 60)}`
    : `Found ${foundCount} of ${target} · No ${unitWord} yet`

  const latestMatchedUrl = foundPosts[foundPosts.length - 1]?.url ?? lastMatch?.url ?? null
  return {
    triggered,
    currentValue: statusLine,
    rawData: {
      found_count: foundCount,
      target,
      proof_url: latestMatchedUrl,
      last_match: lastMatch,
      last_scanned: lastScanned,
      found_names: [...foundNames],
      found_posts: foundPosts,
    },
    updatedMonitor: {
      ...monitor,
      [countKey]: foundCount,
      [idKey]: allFoundIds,
      [nameKey]: [...foundNames],
      [postsKey]: foundPosts,
      [lastKey]: lastMatch,
    },
  }
}

// ─── CONDITION CHECKERS ───────────────────────────────────────────────────────

async function checkCondition(monitor) {
  const {
    condition_type,
    handle,
    threshold,
    tweet_id,
    last_tweet_id,
    last_pfp_url,
    activation_timestamp,
  } = monitor

  // Group A: Account-level conditions (includes all-time post count `user.tweets`)
  if (['follower_count', 'tweet_count', 'pfp_change'].includes(condition_type)) {
    const user = await fetchUserProfile(handle)
    if (!user) return { error: `fxtwitter returned null profile for @${handle}` }

    if (condition_type === 'follower_count') {
      const current = user.followers ?? 0
      return {
        triggered: current >= parseInt(threshold, 10),
        currentValue: `${current.toLocaleString()} followers`,
        rawData: { followers: current, proof_url: `https://x.com/${cleanHandle(handle)}` },
        updatedMonitor: monitor,
      }
    }

    if (condition_type === 'tweet_count') {
      const current = user.tweets ?? 0
      return {
        triggered: current >= parseInt(threshold, 10),
        currentValue: `${current.toLocaleString()} all-time posts`,
        rawData: { tweets: current, proof_url: `https://x.com/${cleanHandle(handle)}` },
        updatedMonitor: monitor,
      }
    }

    if (condition_type === 'pfp_change') {
      const currentPfp = user.avatar_url ?? user.avatar ?? ''
      if (!last_pfp_url) {
        return {
          triggered: false,
          currentValue: 'Baseline PFP recorded',
          rawData: { pfp: currentPfp },
          updatedMonitor: { ...monitor, last_pfp_url: currentPfp },
        }
      }
      const changed = currentPfp !== last_pfp_url && currentPfp !== ''
      return {
        triggered: changed,
        currentValue: changed ? 'PFP changed' : 'No PFP change',
        rawData: { previous_pfp: last_pfp_url, current_pfp: currentPfp, proof_url: `https://x.com/${cleanHandle(handle)}` },
        updatedMonitor: changed ? { ...monitor, last_pfp_url: currentPfp } : monitor,
      }
    }
  }

  // new_post: triggers when @handle publishes a post after activation
  if (condition_type === 'new_post') {
    const activationTs = activation_timestamp ?? 0
    const tweets = await fetchTweetsViaRss(handle)
    if (tweets.length === 0) {
      return { error: `No tweets found via RSS for @${handle}` }
    }

    const latestTweet = tweets[0]
    const latestId = latestTweet.id

    if (!last_tweet_id) {
      console.log(`    📝 Baseline recorded: latest tweet ID = ${latestId} (${latestTweet.pubDate})`)
      return {
        triggered: false,
        currentValue: `Baseline recorded: ${latestId}`,
        rawData: { tweet_id: latestId, timestamp: latestTweet.timestamp },
        updatedMonitor: { ...monitor, last_tweet_id: latestId },
      }
    }

    const isNew = latestId !== last_tweet_id && latestTweet.timestamp >= activationTs
    return {
      triggered: isNew,
      currentValue: isNew
        ? `New tweet: ${latestId} (${latestTweet.pubDate})`
        : `No new post (latest: ${latestId})`,
      rawData: {
        latest_tweet_id: latestId,
        last_tweet_id,
        proof_url: latestTweet.url,
        timestamp: latestTweet.timestamp,
        activation_timestamp: activationTs,
        title: latestTweet.title?.slice(0, 100),
      },
      updatedMonitor: isNew ? { ...monitor, last_tweet_id: latestId } : monitor,
    }
  }

  // new_integration: live on Solana (Mainnet/Devnet/Testnet) or newly building on Solana
  if (condition_type === 'new_integration') {
    return runFeedPostCounter({
      monitor,
      handle,
      threshold,
      activationTimestamp: activation_timestamp,
      mode: 'integration',
    })
  }

  // new_partnership: Solana business / ecosystem partnership announced in whole post
  if (condition_type === 'new_partnership') {
    return runFeedPostCounter({
      monitor,
      handle,
      threshold,
      activationTimestamp: activation_timestamp,
      mode: 'partnership',
    })
  }

  // quantum_proof: Solana announces post-quantum asset security / recovery keys live on mainnet
  if (condition_type === 'quantum_proof') {
    const scannedIds = Array.isArray(monitor.quantum_scanned_ids) ? [...monitor.quantum_scanned_ids] : []
    const tweets = await withRetry(
      () => fetchTweetsViaRss(handle),
      2,
      10_000,
      `fetchTweetsViaRss(@${handle})`,
    )
    const activationTs = activation_timestamp ?? 0
    const candidateTweets = tweets.filter(t => t.timestamp >= activationTs && !scannedIds.includes(t.id))
    const lastScanned = tweets[0]
      ? { id: tweets[0].id, text: (tweets[0].fullText ?? tweets[0].title ?? '').slice(0, 120), date: tweets[0].pubDate }
      : null

    let matchedPost = monitor.quantum_proof_post ?? null
    for (const tweet of candidateTweets) {
      let verifiedText = tweet.fullText ?? tweet.title ?? ''
      try {
        await sleep(1200)
        const tweetHandle = tweet.tweetAuthor ?? cleanHandle(handle)
        const fullTweet = await fetchTweet(tweetHandle, tweet.id)
        if (fullTweet?.text) verifiedText = fullTweet.text
      } catch {}

      const evalRes = evaluateQuantumProofSolana(verifiedText, handle)
      scannedIds.push(tweet.id)
      if (evalRes.matched) {
        matchedPost = { url: tweet.url, text: verifiedText.slice(0, 160), date: tweet.pubDate }
        console.log(`    🛡️ Quantum Proof Solana mainnet launch verified: ${tweet.url}`)
        break
      }
      await sleep(600)
    }

    const triggered = Boolean(matchedPost)
    return {
      triggered,
      currentValue: matchedPost
        ? `Live announcement detected: ${matchedPost.text.slice(0, 65)}`
        : 'Monitoring for live Mainnet post-quantum announcement',
      rawData: {
        proof_url: matchedPost?.url ?? null,
        matched_post: matchedPost,
        last_scanned: lastScanned,
      },
      updatedMonitor: {
        ...monitor,
        quantum_scanned_ids: scannedIds,
        quantum_proof_post: matchedPost,
      },
    }
  }

  // Group B: Next tweet after activation
  if (['next_tweet_views', 'next_tweet_likes', 'next_tweet_reposts', 'next_tweet_replies'].includes(condition_type)) {
    const activationTs = activation_timestamp ?? 0
    let trackingId = monitor.tracking_tweet_id ?? null

    if (!trackingId) {
      const tweets = await fetchTweetsViaRss(handle)
      const afterActivation = tweets.filter(t => t.timestamp >= activationTs)
      if (afterActivation.length === 0) {
        return {
          triggered: false,
          currentValue: 'Waiting for new tweet after activation',
          rawData: { latest_tweet_id: tweets[0]?.id },
          updatedMonitor: monitor,
        }
      }
      const targetTweet = afterActivation[afterActivation.length - 1]
      trackingId = targetTweet.id
      console.log(`    📌 Tracking next tweet for @${handle}: ${trackingId} (${targetTweet.pubDate})`)
    }

    const tweet = await fetchTweet(handle, trackingId)
    if (!tweet) return { error: `Could not fetch tweet ${trackingId}` }

    const metricMap = {
      next_tweet_views: { key: 'views', label: 'views' },
      next_tweet_likes: { key: 'likes', label: 'likes' },
      next_tweet_reposts: { key: 'retweets', label: 'reposts' },
      next_tweet_replies: { key: 'replies', label: 'replies' },
    }
    const { key, label } = metricMap[condition_type]
    const current = tweet[key] ?? 0

    return {
      triggered: current >= parseInt(threshold, 10),
      currentValue: `${current.toLocaleString()} ${label}`,
      rawData: { tweet_id: trackingId, proof_url: `https://x.com/${cleanHandle(handle)}/status/${trackingId}`, [key]: current },
      updatedMonitor: { ...monitor, tracking_tweet_id: trackingId },
    }
  }

  // Group C: Specific tweet by tweet_id (extracted by AdminPage.tsx from tweet URL)
  if (['post_views', 'post_likes', 'post_reposts', 'post_replies'].includes(condition_type)) {
    if (!tweet_id) return { error: 'tweet_id missing for specific tweet condition' }

    const tweet = await fetchTweet(handle, tweet_id)
    if (!tweet) return { error: `Could not fetch tweet ${tweet_id} from @${handle}` }

    const metricMap = {
      post_views: { key: 'views', label: 'views' },
      post_likes: { key: 'likes', label: 'likes' },
      post_reposts: { key: 'retweets', label: 'reposts' },
      post_replies: { key: 'replies', label: 'replies' },
    }
    const { key, label } = metricMap[condition_type]
    const current = tweet[key] ?? 0

    return {
      triggered: current >= parseInt(threshold, 10),
      currentValue: `${current.toLocaleString()} ${label}`,
      rawData: { tweet_id, proof_url: `https://x.com/${cleanHandle(handle)}/status/${tweet_id}`, [key]: current },
      updatedMonitor: monitor,
    }
  }

  return { error: `Unknown condition_type: ${condition_type}` }
}

// ─── MAIN RUN ─────────────────────────────────────────────────────────────────

async function main() {
  console.log('=== Sol Calls — X Social Resolver ===')
  console.log(`Started:    ${new Date().toISOString()}`)
  console.log(`Program ID: ${SOL_CALLS_PROGRAM_ID}`)

  if (!RESOLVER_SECRET || !SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    console.error('❌ Missing required secrets: RESOLVER_PRIVATE_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY/SUPABASE_SECRET_KEY')
    process.exit(1)
  }

  const signer = await createSignerFromSecret(RESOLVER_SECRET)
  const rpc = createRpcClient()
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false },
  })
  console.log(`Resolver:   ${signer.address}\n`)

  const { data: predictions, error: fetchError } = await supabase
    .from('predictions_display')
    .select('id, title, status, deadline, x_monitor')
    .eq('status', 'open')
    .not('x_monitor', 'is', null)

  if (fetchError) {
    console.error('❌ Failed to fetch predictions:', fetchError.message)
    process.exit(1)
  }

  if (!predictions?.length) {
    console.log('No open predictions with X monitoring active. Exiting cleanly.')
    return
  }

  console.log(`Found ${predictions.length} X-monitored market(s)\n`)
  let lockFailures = 0

  for (const pred of predictions) {
    const monitor = pred.x_monitor
    if (!monitor?.handle || !monitor?.condition_type) continue

    const handle = cleanHandle(monitor.handle)
    const condition = monitor.condition_type

    console.log(`─── Prediction #${pred.id}: ${pred.title.slice(0, 60)}`)
    console.log(`    @${handle} · ${condition}`)

    // 1. Pre-check on-chain status first
    let onChainPred = null
    try {
      onChainPred = await fetchPredictionOnChain(rpc, pred.id)
      if (onChainPred && onChainPred.statusNum !== 0) {
        const dbStatus = onChainPred.status
        console.log(`    🔄 Already ${dbStatus} on-chain — syncing Supabase & skipping lock_betting`)
        const patch = {
          status: dbStatus,
          yes_pool: rawToUsdcNumber(onChainPred.yesPoolRaw),
          no_pool: rawToUsdcNumber(onChainPred.noPoolRaw),
          ...(onChainPred.statusNum >= 2
            ? {
                winner: onChainPred.statusNum === 2 ? 'YES' : onChainPred.statusNum === 3 ? 'NO' : null,
                settled_at: new Date().toISOString(),
              }
            : {}),
        }
        await supabase.from('predictions_display').update(patch).eq('id', pred.id).eq('status', 'open')
        await supabase.from('x_monitor_logs').insert({
          prediction_id: pred.id,
          handle,
          condition_type: condition,
          current_value: `Already ${dbStatus} on-chain`,
          threshold: String(monitor.threshold ?? ''),
          triggered: false,
          action_taken: `Synced status (${dbStatus}) from chain`,
          checked_at: new Date().toISOString(),
        })
        continue
      }
    } catch (e) {
      console.warn(`    ⚠️ On-chain pre-check skipped: ${e.message}`)
    }

    // 2. Deadline check — if expired on-chain, lock on-chain + sync DB cleanly
    const nowSec = Math.floor(Date.now() / 1000)
    if (onChainPred && onChainPred.deadline > 0 && nowSec >= onChainPred.deadline) {
      console.log(`    ⏰ Deadline passed — locking Prediction #${pred.id} on-chain...`)
      try {
        const txSig = await sendLockBettingTx(rpc, signer, pred.id)
        console.log(`    🔒 Auto-locked! Tx: ${explorerTxUrl(txSig)}`)
        await supabase.from('predictions_display').update({ status: 'locked' }).eq('id', pred.id)
        await supabase.from('x_monitor_logs').insert({
          prediction_id: pred.id,
          handle,
          condition_type: condition,
          current_value: 'Deadline passed — market locked',
          threshold: String(monitor.threshold ?? ''),
          triggered: true,
          action_taken: `Locked on deadline — tx: ${txSig}`,
          raw_data: { tx_hash: txSig },
          checked_at: new Date().toISOString(),
        })
      } catch (e) {
        lockFailures++
        console.error(`    ❌ Deadline lock failed: ${e.message}`)
      }
      continue
    }

    await sleep(1500)

    const result = await checkCondition(monitor).catch(e => ({ error: e?.message ?? String(e) }))

    if (result.error) {
      console.log(`    ⚠️ Error: ${result.error}`)
      await supabase.from('x_monitor_logs').insert({
        prediction_id: pred.id,
        handle,
        condition_type: condition,
        current_value: 'Error',
        threshold: String(monitor.threshold ?? ''),
        triggered: false,
        action_taken: null,
        error: result.error,
        checked_at: new Date().toISOString(),
      })
      continue
    }

    console.log(`    Current:  ${result.currentValue}`)
    console.log(`    Status:   ${result.triggered ? '🔒 TRIGGERED' : '👀 monitoring'}`)

    if (result.updatedMonitor && JSON.stringify(result.updatedMonitor) !== JSON.stringify(monitor)) {
      await supabase.from('predictions_display').update({ x_monitor: result.updatedMonitor }).eq('id', pred.id)
    }

    await supabase.from('x_monitor_logs').insert({
      prediction_id: pred.id,
      handle,
      condition_type: condition,
      current_value: result.currentValue,
      threshold: String(monitor.threshold ?? ''),
      triggered: false,
      action_taken: result.triggered ? 'Condition met — attempting on-chain lock' : null,
      raw_data: result.rawData ?? null,
      checked_at: new Date().toISOString(),
    })

    if (result.triggered) {
      try {
        console.log(`    🔒 Locking Prediction #${pred.id} via lock_betting...`)
        const txSig = await sendLockBettingTx(rpc, signer, pred.id)
        console.log(`    ✅ Locked! Tx: ${explorerTxUrl(txSig)}`)

        const { error: lockDbErr } = await supabase
          .from('predictions_display')
          .update({ status: 'locked' })
          .eq('id', pred.id)
        if (lockDbErr) console.error(`    ❌ DB status update failed: ${lockDbErr.message}`)

        await supabase.from('x_monitor_logs').insert({
          prediction_id: pred.id,
          handle,
          condition_type: condition,
          current_value: result.currentValue,
          threshold: String(monitor.threshold ?? ''),
          triggered: true,
          action_taken: `Locked on-chain — tx: ${txSig}`,
          raw_data: { ...(result.rawData ?? {}), tx_hash: txSig },
          checked_at: new Date().toISOString(),
        })
      } catch (e) {
        lockFailures++
        console.error(`    ❌ Lock failed: ${e.message}`)
        await supabase.from('x_monitor_logs').insert({
          prediction_id: pred.id,
          handle,
          condition_type: condition,
          current_value: result.currentValue,
          threshold: String(monitor.threshold ?? ''),
          triggered: false,
          action_taken: null,
          error: `Lock tx failed: ${e.message}`,
          checked_at: new Date().toISOString(),
        })
      }
    }
    console.log()
  }

  console.log('=== X Resolver finished ===')
  if (lockFailures > 0) {
    console.error(`❌ ${lockFailures} lock attempt(s) failed during run.`)
    process.exit(1)
  }
}

main().catch(err => {
  console.error('\n💥 Fatal X resolver error:', err)
  process.exit(1)
})
