import { fetchHtml } from './helpers.js'

const BASE = 'https://sinhala.adaderana.lk/'
const LIST_URL = 'https://sinhala.adaderana.lk/news.php'

function clean(s) {
  return String(s || '').replace(/\s+/g, ' ').trim()
}

export async function fetchDeranaNews(options = {}) {
  console.log('[DERANA] Fetching...')
  try {
    const html = await fetchHtml(LIST_URL, 25000)
    const items = []
    const seen = new Set()
    const regex = /<a[^>]+href="([^"]*news\.php\?nid=\d+)"[^>]*>([\s\S]*?)<\/a>/gi
    let m
    while ((m = regex.exec(html)) !== null) {
      const href = m[1]
      const inner = m[2].replace(/<[^>]+>/g, ' ').trim()
      const title = clean(inner)
      if (!title || title.length < 10) continue
      const url = href.startsWith('http') ? href : new URL(href, BASE).href
      if (seen.has(url)) continue
      seen.add(url)
      const id = (url.match(/nid=(\d+)/) || [])[1] || url
      items.push({
        id,
        title,
        description: '',
        url,
        image: '',
        source: 'Derana News',
        category: 'Local',
        publishedAt: ''
      })
      if (items.length >= 40) break
    }
    console.log(`[DERANA] Found ${items.length} items`)
    const limit = Number(options.limit) || 0
    return limit > 0 ? items.slice(0, limit) : items
  } catch (err) {
    console.error('[DERANA] error:', err.message)
    return []
  }
}

export default fetchDeranaNews
