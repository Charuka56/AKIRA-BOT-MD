import axios from 'axios'
import * as cheerio from 'cheerio'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

export async function fetchHtml(url, timeout = 20000) {
  if (!url) throw new Error('fetchHtml: empty url')
  const res = await axios.get(url, {
    timeout,
    headers: {
      'User-Agent': UA,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'si,en-US;q=0.9,en;q=0.8',
    },
    maxRedirects: 5,
  })
  return res.data
}

export async function fetchBuffer(url, timeout = 20000, referer) {
  if (!url) throw new Error('fetchBuffer: empty url')
  const res = await axios.get(url, {
    responseType: 'arraybuffer',
    timeout,
    headers: {
      'User-Agent': UA,
      ...(referer ? { Referer: referer } : {}),
    },
    maxRedirects: 5,
  })
  return Buffer.from(res.data)
}

export function absUrl(base, maybeRelative) {
  if (!maybeRelative) return ''
  try { return new URL(maybeRelative, base).href } catch { return maybeRelative }
}

export function cleanText(s) {
  if (!s) return ''
  return String(s)
    .replace(/\uFEFF/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function cleanMultiline(s) {
  if (!s) return ''
  return String(s)
    .replace(/\uFEFF/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function normalizeParagraph(s) {
  return cleanText(s)
    .toLowerCase()
    .replace(/[“”‘’"'.,!?;:()[\]{}\-–—]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractParagraphs($, bodyEl) {
  const paragraphs = []
  const seen = new Set()

  bodyEl.find(
    'script, style, iframe, noscript, button, form, .related, .related-posts, .read-more, .readmore, .social, .share, .advertisement'
  ).remove()

  bodyEl.find('p').each((_, p) => {
    const paragraph = cleanText($(p).text())
    if (paragraph.length < 15) return
    if (/^(තවදුරටත් කියවන්න|තවත් කියවන්න|read more|continue reading)/i.test(paragraph)) return
    const key = normalizeParagraph(paragraph)
    if (!key || seen.has(key)) return
    if (/^(share|follow us|subscribe|advertisement|click here|copyright)/i.test(paragraph)) return
    seen.add(key)
    paragraphs.push(paragraph)
  })

  return paragraphs
}

const JUNK_SELECTORS = [
  'script', 'style', 'nav', 'header', 'footer', 'aside', 'iframe', 'noscript',
  '.ad', '.ads', '.advertisement', '.social', '.share', '.sharedaddy',
  '.related', '.related-posts', '.sidebar', '.menu', '.navbar', '.breadcrumb',
  '.comments', '#comments', '.cookie', '.newsletter', '.popup',
]

const BODY_SELECTORS = [
  '.article-content .description-content',
  '.description-content',
  '.article-body',
  '.news-content',
  '.single_news .description-content',
  '.single-content',
  '.entry-content',
  '.post-content',
  '.story-content',
  'article .content',
  'article',
  'main',
]

const DATE_SELECTORS = [
  'time[datetime]', '.date', '.published', '.post-date', '.news-date',
  '.article-date', '.meta-date', '.entry-date', '.date-time',
]

function extractArticleTitle($) {
  let title =
    $('h1.head-title').first().text() ||
    $('meta[property="og:title"]').attr('content') ||
    $('meta[name="twitter:title"]').attr('content') ||
    $('h1').first().text() ||
    $('title').first().text() ||
    ''
  title = cleanText(title)
  title = title
    .replace(/\s*-\s*Hiru News.*$/i, '')
    .replace(/\s*-\s*Srilanka.*$/i, '')
    .trim()
  return title
}

export async function fetchArticleBody(url) {
  const out = { title: '', description: '', image: '', publishedAt: null }
  try {
    const html = await fetchHtml(url, 20000)
    const $ = cheerio.load(html)
    out.title = extractArticleTitle($)

    let dateText =
      $('meta[property="article:published_time"]').attr('content') ||
      $('meta[name="article:published_time"]').attr('content') ||
      $('meta[itemprop="datePublished"]').attr('content') ||
      ''

    if (!dateText) {
      for (const selector of DATE_SELECTORS) {
        const el = $(selector).first()
        if (!el.length) continue
        dateText = el.attr('datetime') || el.attr('content') || el.text().trim()
        if (dateText) break
      }
    }

    if (dateText) {
      const date = new Date(dateText)
      if (!isNaN(date.getTime())) out.publishedAt = date.toISOString()
    }

    let img =
      $('meta[property="og:image"]').attr('content') ||
      $('meta[name="twitter:image"]').attr('content') ||
      $('meta[property="og:image:secure_url"]').attr('content') ||
      ''

    if (!img) {
      for (const selector of BODY_SELECTORS) {
        const image = $(selector).first().find('img').first()
        if (!image.length) continue
        img = image.attr('src') || image.attr('data-src') || image.attr('data-lazy-src') || ''
        if (img) break
      }
    }

    if (img) out.image = absUrl(url, img)

    $(JUNK_SELECTORS.join(',')).remove()

    let bodyEl = null
    for (const selector of BODY_SELECTORS) {
      const candidate = $(selector).first()
      if (candidate.length && candidate.text().trim().length > 100) {
        bodyEl = candidate
        break
      }
    }

    let paragraphs = []
    if (bodyEl) paragraphs = extractParagraphs($, bodyEl)

    if (!paragraphs.length) {
      const metaDescription =
        $('meta[name="description"]').attr('content') ||
        $('meta[property="og:description"]').attr('content') ||
        ''
      if (metaDescription) paragraphs = [cleanText(metaDescription)]
    }

    let description = paragraphs.join('\n\n')
    description = cleanMultiline(description)
    description = description
      .replace(/\s*Most visited website in Sri Lanka.*$/i, '')
      .replace(/\s*Sri Lanka Latest news updates.*$/i, '')
      .replace(/\s*Welcome to the No1 online news Site.*$/i, '')
      .replace(/\s*A Rayynor Silva Holdings Company.*$/i, '')
      .trim()
    out.description = description.slice(0, 4000)
    return out
  } catch (error) {
    console.error('Hiru article extraction error:', error.message)
    return out
  }
}

export async function scrapeArticleWithImage(url) {
  const body = await fetchArticleBody(url)
  return {
    title: body.title,
    description: body.description,
    image: body.image,
    publishedAt: body.publishedAt,
  }
}

export function truncateBytes(s, maxBytes) {
  if (!s) return ''
  s = String(s).trim()
  if (Buffer.byteLength(s, 'utf8') <= maxBytes) return s
  let cut = s
  while (cut.length > 0 && Buffer.byteLength(cut + '...', 'utf8') > maxBytes) {
    cut = cut.slice(0, -1)
  }
  return cut.trimEnd() + '...'
}
