import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const envFile = path.join(__dirname, '..', '.env')

if (fs.existsSync(envFile) && !process.env.GEMINI_API_KEY) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*GEMINI_API_KEY\s*=\s*(.*?)\s*$/)
    if (match) {
      process.env.GEMINI_API_KEY = match[1].replace(/^['"]|['"]$/g, '')
    }
  }
}

export async function correctSinhalaArticle(article) {
  const original = { ...article }
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) {
    console.log('⚠️ Gemini API key missing; using original article.')
    return original
  }

  const title = String(article.title || '').trim()
  const description = String(article.description || '').trim()
  const sinhala = /[\u0D80-\u0DFF]/
  if (!sinhala.test(title + description)) return original

  try {
    const prompt = `
ඔබ ශ්‍රී ලංකාවේ ප්‍රවෘත්ති ආයතනයක සේවය කරන පළපුරුදු සිංහල පුවත් සංස්කාරකවරයෙකි.

ඔබට ලබාදෙන මුල් පුවත සම්පූර්ණයෙන් කියවා, එහි අර්ථය නිවැරදිව තේරුම් ගන්න.

ඔබගේ කාර්යය වන්නේ වැරදි සහ අසම්පූර්ණ සිංහල පෙළක් පමණක් අකුරු නිවැරදි කිරීම නොව, එය නැවත සකස් කර නිවැරදි, ස්වාභාවික සහ වෘත්තීය මට්ටමේ සිංහල පුවතක් බවට පත් කිරීමයි.

අනිවාර්ය උපදෙස්:
1. මුල් පුවත සම්පූර්ණයෙන් කියවා එහි අර්ථය තේරුම් ගන්න.
2. වැරදි අක්ෂර, අතුරුදන් වූ අකුරු, ස්වර ලකුණු සහ ව්‍යාකරණ නිවැරදි කරන්න.
3. අවශ්‍ය තැන්වල වාක්‍ය සම්පූර්ණයෙන් නැවත ලියා ස්වාභාවික සිංහල භාවිත කරන්න.
4. කියවීමට පහසු, පැහැදිලි සහ නිවැරදි සිංහල භාෂාව භාවිත කරන්න.
5. පුවත්පත් සහ ප්‍රවෘත්ති වෙබ් අඩවිවල භාවිත වන වෘත්තීය සිංහල ලේඛන ශෛලිය භාවිත කරන්න.
6. නිවැරදි මාතෘකාවක් (Headline) සකස් කරන්න.
7. දිගු විස්තරය අර්ථවත් සහ කියවීමට පහසු ඡේදවලට (Paragraphs) වෙන් කරන්න.
8. වාක්‍ය අතර නිවැරදි සම්බන්ධතාව සහ විරාම ලකුණු භාවිත කරන්න.
9. වැරදි ලෙස ලියා ඇති සිංහල වචන නිවැරදි සිංහල වචන බවට පත් කරන්න.
10. පරිවර්තනය අවශ්‍ය වන අසම්පූර්ණ හෝ වැරදි වාක්‍ය නිවැරදි සිංහලට පරිවර්තනය කරන්න.

කරුණු ආරක්ෂා කිරීම:
- පුද්ගල නම්, කණ්ඩායම් නම් සහ ස්ථාන නම් වෙනස් නොකරන්න.
- සියලුම ලකුණු, සංඛ්‍යා, දිනයන්, වේලාවන් සහ සංඛ්‍යාලේඛන නිවැරදිව එලෙසම තබන්න.
- මුල් පුවතේ නොමැති කිසිදු තොරතුරක් එකතු නොකරන්න.
- අනුමාන කිරීමෙන් කරුණු නිර්මාණය නොකරන්න.
- පුවතේ සැබෑ අර්ථය වෙනස් නොකරන්න.
- මුල් පුවත කෙටි කර සාරාංශයක් බවට පත් නොකරන්න.
- අපැහැදිලි නම් හෝ කරුණු ගැන අනුමාන නොකරන්න.

ප්‍රතිදාන ආකෘතිය:
- නිවැරදි කළ මාතෘකාව සහ විස්තරය පමණක් ලබා දෙන්න.
- පුවත් මූලාශ්‍ර නාම, category headers, අමතර headings හෝ emojis එකතු නොකරන්න.
- JSON ආකෘතියෙන් පමණක් ප්‍රතිදානය ලබා දෙන්න.
- JSON තුළ "title" සහ "description" යන string fields දෙක පමණක් තිබිය යුතුය.
- JSON වලින් පිටත කිසිදු පැහැදිලි කිරීමක් ලබා නොදෙන්න.

ORIGINAL TITLE:
${title}

ORIGINAL DESCRIPTION:
${description}
`

    let response
    for (let attempt = 1; attempt <= 3; attempt++) {
      response = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/interactions',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
          },
          body: JSON.stringify({
            model: 'gemini-3.5-flash-lite',
            input: prompt,
            response_format: { type: 'text', mime_type: 'application/json' }
          }),
          signal: AbortSignal.timeout(30000)
        }
      )
      if (response.status !== 503 && response.status !== 429) break
      if (attempt < 3) {
        console.log(`⚠️ Gemini busy (${response.status}); retry ${attempt}/2...`)
        await new Promise(resolve => setTimeout(resolve, attempt * 3000))
      }
    }

    if (!response || !response.ok) {
      console.log(`⚠️ Sinhala AI unavailable (HTTP ${response?.status || 'unknown'}); using original.`)
      return original
    }

    const data = await response.json()
    const output =
      data.steps
        ?.filter(step => step.type === 'model_output')
        .flatMap(step => step.content || [])
        .filter(item => item.type === 'text')
        .map(item => item.text || '')
        .join('')
        .trim()
      || data.output_text
      || ''

    if (!output) {
      console.log('⚠️ Gemini returned empty output; using original.')
      return original
    }

    let corrected
    try {
      corrected = JSON.parse(output)
    } catch {
      const jsonMatch = output.match(/\{[\s\S]*\}/)
      if (!jsonMatch) {
        console.log('⚠️ Invalid Gemini JSON; using original.')
        return original
      }
      corrected = JSON.parse(jsonMatch[0])
    }

    if (
      typeof corrected.title !== 'string' ||
      typeof corrected.description !== 'string' ||
      !corrected.title.trim() ||
      !corrected.description.trim()
    ) {
      console.log('⚠️ Invalid corrected article; using original.')
      return original
    }

    const originalLength = description.length
    const correctedLength = corrected.description.trim().length
    if (originalLength > 200 && correctedLength < originalLength * 0.55) {
      console.log('⚠️ AI output too short; using original.')
      return original
    }

    console.log('✅ Sinhala news rewritten successfully.')
    return {
      ...original,
      title: corrected.title.trim(),
      description: corrected.description.trim()
    }
  } catch (error) {
    console.log(`⚠️ Sinhala correction failed; using original (${String(error.message).slice(0, 100)}).`)
    return original
  }
}

export default { correctSinhalaArticle }
