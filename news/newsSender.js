import fs from 'fs'
import path from 'path'
import axios from 'axios'
import { fileURLToPath } from 'url'
import { db } from './db.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const SENT_IDS_KEY = 'sentNewsIds'
const MAX_STORED_IDS = 500

function resolveScraperFunction() {
  const candidates = [
    path.join(__dirname, 'fetchAll.js'),
    path.join(__dirname, 'hiru.js'),
    path.join(__dirname, 'derana.js')
  ]
  const exportNames = [
    'fetchAllNews', 'fetchAll', 'fetchHiruNews', 'fetchDeranaNews',
    'fetchNews', 'getAllNews', 'scrapeNews', 'getNews'
  ]

  for (const filePath of candidates) {
    if (!fs.existsSync(filePath)) continue
    try {
      // dynamic import of the file
      const mod = awaitGlobalRequire(filePath)
      if (typeof mod === 'function') return mod
      if (mod && typeof mod === 'object') {
        for (const fnName of exportNames) {
          if (typeof mod[fnName] === 'function') return mod[fnName]
        }
        if (typeof mod.default === 'function') return mod.default
      }
    } catch (err) {
      console.error('❌ import error:', filePath, err.message)
    }
  }
  return null
}

// Synchronous loader for ESM modules — uses createRequire but handles .js ESM via import()
// This is only used once at startup, so we use top-level await below.
import { createRequire } from 'module'
const require = createRequire(import.meta.url)

function awaitGlobalRequire(filePath) {
  // Since ESM modules cannot be required sync, we return null here and load them
  // via top-level await below in loadScrapers()
  return null
}

// Top-level await: load scrapers & corrector once
let fetchAllNews = null
let correctSinhalaArticle = null

async function loadScrapers() {
  try {
    const mod = await import('./fetchAll.js')
    fetchAllNews = typeof mod === 'function'
      ? mod
      : mod.fetchAllNews || mod.fetchAll || mod.default || null
  } catch (e) {
    console.error('❌ load fetchAll.js failed:', e.message)
  }

  try {
    const mod = await import('./sinhalaCorrector.js')
    correctSinhalaArticle = typeof mod === 'function'
      ? mod
      : mod.correctSinhalaArticle || mod.default?.correctSinhalaArticle || null
  } catch (e) {
    console.error('❌ load sinhalaCorrector.js failed:', e.message)
  }
}

await loadScrapers()

async function applySinhalaCorrection(article) {
  if (typeof correctSinhalaArticle !== 'function') return article
  try {
    const corrected = await correctSinhalaArticle(article)
    return corrected && typeof corrected === 'object' ? { ...article, ...corrected } : article
  } catch (err) {
    console.error('⚠️ applySinhalaCorrection:', err.message)
    return article
  }
}

function normalizeArticle(raw = {}) {
  const title = String(raw.title || raw.headline || raw.heading || 'Untitled News').trim()
  const content = String(
    raw.content || raw.fullText || raw.body || raw.description ||
    raw.summary || raw.excerpt || ''
  ).trim()
  const image = String(
    raw.image || raw.imageUrl || raw.img || raw.thumbnail || raw.thumb || ''
  ).trim()
  const url = String(raw.url || raw.link || raw.articleUrl || '').trim()
  const category = String(raw.category || raw.section || raw.topic || 'LOCAL').trim().toUpperCase()
  const source = String(raw.source || raw.provider || raw.outlet || 'Hiru News').trim()
  const publishedAt = raw.publishedAt || raw.pubDate || raw.date || raw.time || new Date().toISOString()

  return {
    ...raw,
    id: String(raw.id || raw.guid || url || title).trim(),
    title, content,
    description: content,
    image, url, category, source, publishedAt
  }
}

function extractArticleList(result) {
  if (Array.isArray(result)) return result
  if (result && typeof result === 'object') {
    if (Array.isArray(result.articles)) return result.articles
    if (Array.isArray(result.items)) return result.items
    if (Array.isArray(result.data)) return result.data
    const flat = []
    for (const [sectionKey, val] of Object.entries(result)) {
      if (Array.isArray(val)) {
        for (const item of val) flat.push({ category: item?.category || sectionKey, ...item })
      }
    }
    return flat
  }
  return []
}

async function getSentIds() {
  try {
    const list = await db.get(SENT_IDS_KEY, [])
    return Array.isArray(list) ? list : []
  } catch { return [] }
}

async function saveSentIds(ids = []) {
  try {
    await db.set(SENT_IDS_KEY, ids.slice(-MAX_STORED_IDS))
  } catch (e) { console.error('⚠️ saveSentIds:', e.message) }
}

function getArticleId(article) {
  return String(article?.id || article?.url || article?.title || '').trim()
}

function formatPublishedTime(rawDate) {
  const d = rawDate ? new Date(rawDate) : new Date()
  if (isNaN(d.getTime())) return String(rawDate || new Date().toLocaleString('en-GB'))
  const datePart = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
  const timePart = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })
  return `${datePart} | ${timePart}`
}

function buildNewsCaption(rawArticle) {
  const article = normalizeArticle(rawArticle)
  const sourceUpper = article.source.toUpperCase()
  const categoryUpper = article.category.toUpperCase()
  const bodyText = (article.content || article.description || '').trim()
  const timeStr = formatPublishedTime(article.publishedAt)

  return [
    `📰 ${sourceUpper} | 🌍 ${categoryUpper}`,
    '',
    '━━━━━━━━━━━━━━━━━━━━',
    '',
    article.title,
    '',
    bodyText,
    '',
    '━━━━━━━━━━━━━━━━━━━━',
    '',
    `📚 Source ${article.source}`,
    '',
    `🔗 ${article.url}`,
    '',
    `🕒 ${timeStr}`,
    '',
    '━━━━━━━━━━━━━━━━━━━━',
    '📰 AKIRA MD',
    '',
    '👨‍💻 Charuka Mahesh'
  ].join('\n')
}

async function fetchArticleImage(imageUrl) {
  if (!imageUrl || typeof imageUrl !== 'string' || !imageUrl.startsWith('http')) return null
  try {
    const { data } = await axios.get(imageUrl, {
      responseType: 'arraybuffer',
      timeout: 15000,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    })
    const buf = Buffer.from(data)
    return buf.length > 500 ? buf : null
  } catch { return null }
}

export async function sendSingleNewsArticle(sock, jid, rawArticle, quotedMsg = null) {
  const normalized = normalizeArticle(rawArticle)
  const corrected = await applySinhalaCorrection(normalized)
  const article = normalizeArticle({
    ...corrected,
    content: corrected.description || corrected.content || normalized.content
  })

  const caption = buildNewsCaption(article)
  const imgBuffer = await fetchArticleImage(article.image)
  const options = quotedMsg ? { quoted: quotedMsg } : {}

  if (imgBuffer) {
    return await sock.sendMessage(jid, { image: imgBuffer, caption, mimetype: 'image/jpeg' }, options)
  }
  return await sock.sendMessage(jid, { text: caption }, options)
}

export async function getLatestArticles() {
  if (typeof fetchAllNews !== 'function') {
    throw new Error('News scraper function not found')
  }
  const rawResult = await fetchAllNews()
  return extractArticleList(rawResult).map(normalizeArticle)
}

export async function sendUnsentNews(sock, jid, limit = 3) {
  const articles = await getLatestArticles()
  if (!articles.length) return 0

  const sentIds = await getSentIds()
  const sentSet = new Set(sentIds)

  const fresh = articles.filter(a => {
    const id = getArticleId(a)
    return id && !sentSet.has(id)
  })

  console.log(`📊 Total: ${articles.length} | Sent: ${articles.length - fresh.length} | Fresh: ${fresh.length}`)
  if (!fresh.length) return 0

  const toSend = fresh.slice(0, Math.max(1, Number(limit) || 3))
  let sentCount = 0

  for (const article of toSend) {
    try {
      await sendSingleNewsArticle(sock, jid, article, null)
      const id = getArticleId(article)
      if (id) sentSet.add(id)
      sentCount++
      await new Promise(r => setTimeout(r, 1500))
    } catch (err) {
      console.error('⚠️ send news error:', err.message)
    }
  }

  await saveSentIds([...sentSet])
  return sentCount
}

export { getSentIds, normalizeArticle, extractArticleList, buildNewsCaption, fetchArticleImage }
