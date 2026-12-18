import { fetchHtml } from './helpers.js'

const BASE_URL = 'https://hirunews.lk/'
const API_URL = 'https://hirunews.lk/api/fetch_news.php'

const CATEGORIES = [
  { api: 'General', label: 'Local' },
  { api: 'International', label: 'World' },
  { api: 'Sports', label: 'Sports' },
  { api: 'Entertainment', label: 'Entertainment' },
  { api: 'Business', label: 'Business' }
]

function cleanHeadline(value) {
  return String(value || '').replace(/\s+/g, ' ').trim()
}

function cleanArticleDescription(value) {
  return String(value || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function removeDuplicateParagraphs(value) {
  const paragraphs = String(value || '')
    .split(/\n+/)
    .map(part => part.trim())
    .filter(Boolean)
  return [...new Set(paragraphs)].join('\n\n')
}

function preserveSinhala(value) {
  return value == null ? '' : String(value)
}

function makeArticleUrl(path) {
  if (!path) return ''
  try { return new URL(String(path).replace(/^\/+/, ''), BASE_URL).href }
  catch { return '' }
}

function makeImageUrl(path) {
  if (!path) return ''
  try {
    const imagePath = String(path)
      .replace(/^\/+/, '')
      .replace(/^Data\/News_Images\//i, '')
    return new URL(`Data/News_Images/${imagePath}`, 'https://cdn.hirunews.lk/').href
  } catch { return '' }
}

function mapArticle(item, category) {
  if (!item || !item.sinhala_art_id || !item.seourltitle) return null
  const title = cleanHeadline(item.sinhala_title)
  const description = removeDuplicateParagraphs(cleanArticleDescription(item.sinhala_story))
  if (!title) return null
  const image = makeImageUrl(item.sin_image || item.art_image)
  return {
    title, description,
    url: makeArticleUrl(item.seourltitle),
    image, thumbnail: image,
    source: 'Hiru News',
    category,
    publishedAt: item.sinhala_added_date || '',
    id: String(item.sinhala_art_id)
  }
}

async function fetchCategory(category) {
  const url = `${API_URL}?page=1&category=${encodeURIComponent(category.api)}`
  try {
    const data = await fetchHtml(url, 25000)
    if (!Array.isArray(data)) {
      console.error(`[HIRU] ${category.api}: API did not return an array`)
      return []
    }
    const articles = data.map(item => mapArticle(item, category.label)).filter(Boolean)
    console.log(`[HIRU] ${category.label}: ${articles.length} articles`)
    return articles
  } catch (error) {
    console.error(`[HIRU] ${category.api} error:`, error.message)
    return []
  }
}

export async function fetchHiruNews(options = {}) {
  console.log('[HIRU] Fetching news from Hiru JSON API...')
  const results = await Promise.all(CATEGORIES.map(category => fetchCategory(category)))

  const specializedIds = new Set()
  for (let i = 1; i < results.length; i++) {
    for (const article of results[i]) specializedIds.add(article.id)
  }

  const generalNews = results[0].filter(article => !specializedIds.has(article.id))
  const finalNews = [...generalNews, ...results.slice(1).flat()]

  const seen = new Set()
  const uniqueNews = finalNews.filter(article => {
    if (seen.has(article.id)) return false
    seen.add(article.id)
    return true
  })

  const limit = Number(options.limit) || 0
  const output = limit > 0 ? uniqueNews.slice(0, limit) : uniqueNews
  console.log(`[HIRU] Finished: ${output.length} unique articles`)
  return output
}

export default fetchHiruNews
export { cleanArticleDescription, removeDuplicateParagraphs, cleanHeadline, preserveSinhala, makeArticleUrl, makeImageUrl }
