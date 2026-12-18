import * as hiruModule from './hiru.js'
import * as deranaModule from './derana.js'

function pickScraperFn(mod, preferredNames = []) {
  if (typeof mod === 'function') return mod
  if (mod && typeof mod === 'object') {
    for (const name of preferredNames) {
      if (typeof mod[name] === 'function') return mod[name]
    }
    const fallbackNames = [
      'fetchAllNews', 'fetchAll', 'fetchHiruNews', 'fetchDeranaNews',
      'fetchNews', 'getAllNews', 'scrapeNews', 'getNews'
    ]
    for (const name of fallbackNames) {
      if (typeof mod[name] === 'function') return mod[name]
    }
    if (typeof mod.default === 'function') return mod.default
  }
  return null
}

function toArticleArray(payload) {
  if (Array.isArray(payload)) return payload
  if (payload && typeof payload === 'object') {
    if (Array.isArray(payload.articles)) return payload.articles
    if (Array.isArray(payload.items)) return payload.items
    if (Array.isArray(payload.data)) return payload.data
  }
  return []
}

function getDedupKey(article, fallbackSource = '') {
  if (!article || typeof article !== 'object') return ''
  const rawId = String(article.id || article.guid || '').trim()
  if (rawId) return rawId.includes('_') ? rawId : `${fallbackSource}_${rawId}`
  const url = String(article.url || article.link || '').trim()
  if (url) return url
  const title = String(article.title || article.headline || '').trim()
  return title ? `${fallbackSource}_${title}` : ''
}

function deduplicateArticles(articles = []) {
  const seen = new Set()
  const out = []
  for (const item of articles) {
    if (!item || typeof item !== 'object') continue
    const sourceTag = String(item.source || 'news').toLowerCase().replace(/\s+/g, '_')
    const key = getDedupKey(item, sourceTag)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

async function runSource(label, fn, options = {}) {
  if (typeof fn !== 'function') {
    console.warn(`[FETCHALL] ${label}: no callable export found`)
    return []
  }
  try {
    const res = await fn(options)
    const list = toArticleArray(res)
    console.log(`[FETCHALL] ${label}: ${list.length} articles`)
    return list
  } catch (err) {
    console.error(`[FETCHALL] ${label} error:`, err?.message || err)
    return []
  }
}

export async function fetchAllNews(options = {}) {
  const hiruFn = pickScraperFn(hiruModule, ['fetchHiruNews'])
  const deranaFn = pickScraperFn(deranaModule, ['fetchDeranaNews'])

  console.log('[FETCHALL] Fetching news from Hiru & Derana...')

  const [hiruArticles, deranaArticles] = await Promise.all([
    runSource('Hiru News', hiruFn, options),
    runSource('Derana News', deranaFn, options)
  ])

  const combined = [...hiruArticles, ...deranaArticles]
  const unique = deduplicateArticles(combined)

  const limit = Number(options.limit) || 0
  const result = limit > 0 ? unique.slice(0, limit) : unique

  console.log(`[FETCHALL] Total unique articles: ${result.length}`)
  return result
}

export { deduplicateArticles }
export default fetchAllNews
