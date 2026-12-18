import { startBot } from './auth.js'
import { config, saveSettings } from './config.js'
import { getInteractiveResponse, downloadMediaMessage } from '@whiskeysockets/baileys'
import { Ytdl, Quality } from '@distube/ytdl-core'
import fs from 'fs'
import path from 'path'
import { execSync } from 'child_process'
import { sendUnsentNews } from './news/newsSender.js'
import { downloadTikTok } from 'truffle-tiktok-video-downloader'
import { maybeVoiceReply, getVoiceEnabled, setVoiceEnabled } from './handlers/voiceReply.js'
import { handleAntiDelete, getAntiDeleteEnabled, setAntiDeleteEnabled } from './handlers/antiDelete.js'

const sock = await startBot()

const OWNER_NUMBER = config.ownerJid.split('@')[0]

const FANCY = {
  ping: 'ᴩɪɴɢ',
  stats: 'ꜱᴛᴀᴛꜱ',
  settings: 'ꜱᴇᴛᴛɪɴɢꜱ',
  yt: 'ʏᴛ'
}

const yt = new Ytdl()
const pendingYT = new Map()
const pendingSearch = new Map()

// ─── Emoji pools for auto-react ───
const EMOJI_POOLS = {
  animals: ['🐶', '🐱', '🐭', '🐹', '🐰', '🦊', '🐻', '🐼', '🐨', '🐯', '🦁', '🐮', '🐷', '🐸', '🐵', '🐔', '🐧', '🐦', '🦆', '🦉'],
  flowers: ['🌸', '🌺', '🌻', '🌹', '🌷', '💐', '🌼', '🌱', '🌿', '🍀', '🌵', '🌴', '🪷', '🪻', '🌾'],
  food: ['🍕', '🍔', '🍟', '🌭', '🍿', '🍩', '🍪', '🎂', '🍰', '🍫', '🍬', '🍭', '🍎', '🍊', '🍇', '🍉', '🍓', '🍒', '🍑', '🥭', '🍍', '🥥', '🍦', '🍧']
}

function pickRandomEmoji() {
  const pools = Array.isArray(config.reactPools) && config.reactPools.length
    ? config.reactPools
    : ['animals', 'flowers', 'food']
  const all = pools.flatMap(p => EMOJI_POOLS[p] || [])
  if (!all.length) return '❤️'
  return all[Math.floor(Math.random() * all.length)]
}

// ─── Disk space helpers (/tmp only) ───
const TMP_DIR = '/tmp'
const MIN_FREE_BYTES = 50 * 1024 * 1024
const STALE_MS = 60 * 60 * 1000

function safeUnlink(filePath) {
  if (!filePath) return
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath)
  } catch {}
}

function getFreeBytes(dir = TMP_DIR) {
  try {
    const out = execSync(`df -k "${dir}"`, { encoding: 'utf8' })
    const lines = out.trim().split('\n')
    const parts = lines[lines.length - 1].split(/\s+/)
    const availKb = Number(parts[3])
    return isNaN(availKb) ? null : availKb * 1024
  } catch { return null }
}

function cleanupStaleTmpFiles() {
  try {
    const now = Date.now()
    for (const name of fs.readdirSync(TMP_DIR)) {
      if (!name.startsWith('yt_') && !name.startsWith('tt_') && !name.startsWith('von_') && !name.startsWith('ad_')) continue
      const full = path.join(TMP_DIR, name)
      try {
        const stat = fs.statSync(full)
        if (now - stat.mtimeMs > STALE_MS) {
          fs.unlinkSync(full)
          console.log(`🧹 Removed stale tmp file: ${name}`)
        }
      } catch {}
    }
  } catch (err) { console.error('Tmp cleanup error:', err.message) }
}

cleanupStaleTmpFiles()

// ─── Strict 1-by-1 download queue ───
const downloadQueue = []
let isDownloading = false

function enqueueDownload(taskFn) {
  return new Promise((resolve, reject) => {
    downloadQueue.push({ taskFn, resolve, reject })
    drainDownloadQueue()
  })
}

async function drainDownloadQueue() {
  if (isDownloading) return
  const item = downloadQueue.shift()
  if (!item) return
  isDownloading = true
  try {
    const res = await item.taskFn()
    item.resolve(res)
  } catch (err) {
    item.reject(err)
  } finally {
    isDownloading = false
    if (downloadQueue.length > 0) {
      setImmediate(drainDownloadQueue)
    }
  }
}

function getReplyJid(msg) { return msg.key.remoteJid }

function pickStatusEmoji() {
  const pool = Array.isArray(config.statusReactEmojis) && config.statusReactEmojis.length
    ? config.statusReactEmojis : null
  if (pool) return pool[Math.floor(Math.random() * pool.length)]
  return config.statusReactEmoji || '❤️'
}

function isYouTubeUrl(str) {
  return /^(https?:\/\/)?(www\.)?(youtube\.com|youtu\.be)\/.+/.test(str)
}

function isTikTokUrl(str) {
  return /^(https?:\/\/)?(www\.)?(tiktok\.com|vm\.tiktok\.com|vt\.tiktok\.com)\/.+/.test(str)
}

// ─── Per-group welcome helpers ───
function isWelcomeEnabledForGroup(groupJid) {
  const list = Array.isArray(config.welcomeGroups) ? config.welcomeGroups : []
  return list.includes(groupJid)
}

function setWelcomeForGroup(groupJid, enabled) {
  const current = Array.isArray(config.welcomeGroups) ? [...config.welcomeGroups] : []
  const exists = current.includes(groupJid)
  if (enabled && !exists) current.push(groupJid)
  if (!enabled && exists) {
    config.welcomeGroups = current.filter(g => g !== groupJid)
    return
  }
  config.welcomeGroups = current
}

// ─── Owner check ───
function isOwnerMsg(msg, jid) {
  if (msg.key.fromMe) return true
  const senderNumber = jid?.split('@')[0]
  return senderNumber === OWNER_NUMBER
}

// ─── Presence helpers ───
let presenceKeepAlive = null
let typingKeepAlive = null
let typingTimeout = null

async function setPresence(state, jid = null) {
  try {
    if (jid) await sock.sendPresenceUpdate(state, jid)
    else await sock.sendPresenceUpdate(state)
  } catch (err) {
    console.error('Presence update error:', err.message)
  }
}

function stopTypingKeepAlive() {
  if (typingKeepAlive) { clearInterval(typingKeepAlive); typingKeepAlive = null }
  if (typingTimeout) { clearTimeout(typingTimeout); typingTimeout = null }
}

async function startTypingKeepAlive(state, jid, durationMs) {
  stopTypingKeepAlive()

  try {
    if (jid.endsWith('@g.us')) {
      await sock.presenceSubscribe(jid)
      console.log(`📡 Subscribed to presence for group: ${jid}`)
    }
  } catch (err) {
    console.error('presenceSubscribe failed:', err.message)
  }

  await setPresence(state, jid)
  console.log(`🎭 Sent ${state} to ${jid}`)

  typingKeepAlive = setInterval(() => {
    setPresence(state, jid).catch(() => {})
  }, 8000)

  typingTimeout = setTimeout(async () => {
    stopTypingKeepAlive()
    await setPresence('paused', jid)
    console.log(`🎭 Sent paused to ${jid}`)
  }, durationMs)
}

function stopPresenceKeepAlive() {
  if (presenceKeepAlive) { clearInterval(presenceKeepAlive); presenceKeepAlive = null }
}

// ─── Auto-react helper (ALL messages) ───
async function autoReactToMessage(msg, jid, senderNumber, isOwner) {
  if (!config.autoReactEnabled) return
  if (jid === 'status@broadcast') return

  // Only skip reaction messages (to avoid infinite loop)
  if (msg.message?.reactionMessage) return

  try {
    const emoji = isOwner
      ? (config.ownerReactEmoji || '👑')
      : pickRandomEmoji()
    await sock.sendMessage(jid, {
      react: { text: emoji, key: msg.key }
    })
    console.log(`🎭 Auto-reacted ${emoji} to ${senderNumber}`)
  } catch (err) {
    console.error('Auto-react error:', err.message)
  }
}

// ─── View-once capture helpers ───
function streamToFile(stream, filePath) {
  return new Promise((resolve, reject) => {
    const ws = fs.createWriteStream(filePath)
    const fail = (err) => {
      try { stream.destroy?.() } catch {}
      try { ws.destroy() } catch {}
      safeUnlink(filePath)
      reject(err)
    }
    stream.pipe(ws)
    ws.on('finish', resolve)
    ws.on('error', fail)
    stream.on?.('error', fail)
  })
}

function detectViewOnceContent(msg) {
  if (!msg?.message) return null
  const candidates = [
    ['imageMessage', msg.message.imageMessage],
    ['videoMessage', msg.message.videoMessage],
    ['audioMessage', msg.message.audioMessage],
    ['ptvMessage', msg.message.ptvMessage],
    ['documentMessage', msg.message.documentMessage]
  ]
  for (const [type, content] of candidates) {
    if (content && (content.viewOnce === true || content.viewOnce === 1)) {
      return { type, content }
    }
  }
  return null
}

async function handleViewOnceSilent(msg, jid) {
  const detected = detectViewOnceContent(msg)
  if (!detected) return false

  if (!config.viewOnceCapture) return false

  const { type: msgType, content } = detected
  const senderJid = msg.key.participant || msg.key.remoteJid
  const senderNumber = senderJid?.split('@')[0] || 'unknown'

  console.log(`🔍 View-once (silent) detected: ${msgType} from ${senderNumber}`)

  let tmpPath = null
  try {
    const stream = await downloadMediaMessage(
      msg,
      'stream',
      {},
      {
        logger: console,
        reuploadRequest: sock.updateMediaMessage
      }
    )

    const isImage = msgType === 'imageMessage'
    const isVideo = msgType === 'videoMessage' || msgType === 'ptvMessage'
    const isAudio = msgType === 'audioMessage'
    const isDoc = msgType === 'documentMessage'

    const ext = isImage ? 'jpg' : isVideo ? 'mp4' : isAudio ? 'ogg' : 'bin'
    tmpPath = path.join(TMP_DIR, `von_${Date.now()}_${process.pid}.${ext}`)
    await streamToFile(stream, tmpPath)

    const caption = `📸 *View-once captured*\n👤 From: ${senderNumber}\n🕒 ${new Date().toLocaleString('en-GB')}`
    const forwardJid = config.viewOnceForwardTo === 'same' ? jid : config.ownerJid

    if (isImage) {
      await sock.sendMessage(forwardJid, { image: { url: tmpPath }, caption })
    } else if (isVideo) {
      await sock.sendMessage(forwardJid, { video: { url: tmpPath }, caption })
    } else if (isAudio) {
      await sock.sendMessage(forwardJid, {
        audio: { url: tmpPath },
        mimetype: 'audio/ogg; codecs=opus'
      })
    } else if (isDoc) {
      await sock.sendMessage(forwardJid, {
        document: { url: tmpPath },
        mimetype: content.mimetype || 'application/octet-stream',
        fileName: content.fileName || `view-once-${Date.now()}`,
        caption
      })
    }

    console.log(`✅ View-once (silent) from ${senderNumber} forwarded to ${forwardJid}`)
    return true
  } catch (err) {
    console.error('❌ View-once (silent) capture error:', err.message)
    return false
  } finally {
    safeUnlink(tmpPath)
  }
}

// ─── Status queue with delay ───
const statusQueue = []
let statusProcessing = false

function enqueueStatus(msg) {
  statusQueue.push(msg)
  if (!statusProcessing) processStatusQueue()
}

async function processStatusQueue() {
  if (statusProcessing) return
  statusProcessing = true
  try {
    while (statusQueue.length > 0) {
      const msg = statusQueue.shift()
      try {
        if (config.autoViewStatus) {
          await sock.readMessages([msg.key])
          console.log(`👁️ Viewed status from ${msg.key.participant || msg.key.remoteJid}`)
        }
        if (config.autoReactStatus) {
          await new Promise(r => setTimeout(r, 500))
          const emoji = pickStatusEmoji()
          await sock.sendMessage('status@broadcast', {
            react: { text: emoji, key: msg.key }
          })
          console.log(`❤️ Reacted ${emoji} to status from ${msg.key.participant || msg.key.remoteJid}`)
        }
      } catch (err) {
        console.error('Status processing error:', err.message)
      }
      const delay = config.statusViewDelayMs || 1500
      await new Promise(r => setTimeout(r, delay))
    }
  } finally {
    statusProcessing = false
  }
}

// ─── Auto-news scheduler ───
let newsTimer = null
let newsRunning = false

async function runAutoNews() {
  if (!config.newsAutoEnabled) return
  if (!config.newsGroupJid) { console.log('⏭️ [AUTO-NEWS] No group set'); return }
  if (newsRunning) return
  newsRunning = true
  try {
    const sent = await sendUnsentNews(sock, config.newsGroupJid, config.newsLimitPerSend || 3)
    if (sent > 0) console.log(`📤 [AUTO-NEWS] Sent ${sent}`)
    else console.log('⏭️ [AUTO-NEWS] Nothing new')
  } catch (err) { console.error('❌ [AUTO-NEWS]', err.message) }
  finally { newsRunning = false }
}

function startNewsScheduler() {
  if (newsTimer) clearInterval(newsTimer)
  const ms = config.newsIntervalMs || 5 * 60 * 1000
  newsTimer = setInterval(runAutoNews, ms)
  console.log(`⏱️ Auto-news scheduler started — every ${ms / 1000}s`)
  setTimeout(runAutoNews, 15000)
}

// ─── Settings menu ───
async function settingsMenuText() {
  const onOff = (v) => (v ? '🟢 ON' : '🔴 OFF')
  const groupLabel = config.newsGroupJid ? config.newsGroupJid.split('@')[0] : 'not set'
  const ttLabel = config.tiktokGroupJid ? config.tiktokGroupJid.split('@')[0] : 'not set'
  const presLabel = config.botPresence === 'available' ? '🟢 ONLINE' : '🔴 OFFLINE'
  const voLabel = config.viewOnceCapture ? '🟢 ON' : '🔴 OFF'
  const voiceLabel = onOff(await getVoiceEnabled())
  const adLabel = onOff(await getAntiDeleteEnabled())
  const arLabel = onOff(config.autoReactEnabled)
  const typingLabel = onOff(config.autoTypingIndicator)
  const welcomeCount = Array.isArray(config.welcomeGroups) ? config.welcomeGroups.length : 0
  const welcomeLabel = welcomeCount > 0 ? `🟢 ON (${welcomeCount})` : '🔴 OFF'
  return `╭───「 *${config.botName}* 」───

 🌻${config.prefix}settings — open this menu
 🌻${config.prefix}sauto - auto view status
 🌻${config.prefix}soff - turn off auto view status
 🌻${config.prefix}sron - turn on status auto react
 🌻${config.prefix}sroff - turn off status auto react
 🌻${config.prefix}sreset - reset to defaults
 🌻${config.prefix}setnewsgroup - set auto-news group
 🌻${config.prefix}newsnow - post news now
 🌻${config.prefix}settiktokgroup - set TikTok group
 🌻${config.prefix}tt <url> - send TikTok video

 🌻${config.prefix}ponline - appear online
 🌻${config.prefix}poffline - appear offline
 🌻${config.prefix}ptyping - typing indicator
 🌻${config.prefix}precording - recording indicator
 🌻${config.prefix}presence - presence info
 🌻${config.prefix}vv on/off - view-once silent capture
 🌻${config.prefix}voice on/off - voice reply toggle
 🌻${config.prefix}antidelete on/off - anti-delete toggle
 🌻${config.prefix}autoreact on/off - auto-react toggle
 🌻${config.prefix}autotyping on/off - auto-typing toggle
 🌻${config.prefix}welcomeon / welcomeoff - group welcome (this group)

 🍭Auto View Status:  ${onOff(config.autoViewStatus)}
 🍭Auto React Status: ${onOff(config.autoReactStatus)}
 🎭 Auto-React: ${arLabel}
 ⌨️ Auto-Typing: ${typingLabel}
 📰 Auto News: ${onOff(config.newsAutoEnabled)}
 📰 News Group: ${groupLabel}
 🎵 TikTok Group: ${ttLabel}
 🎭 Presence: ${presLabel}
 📸 View-once (silent): ${voLabel}
 🔊 Voice Reply: ${voiceLabel}
 🗑️ Anti-Delete: ${adLabel}
 👋 Group Welcome: ${welcomeLabel}

🔒 Owner only commands

╰──────────────────`
}

async function sendSettings(jid, quotedMsg) {
  await sock.sendMessage(
    jid,
    {
      interactive: {
        header: { image: { url: config.botLogo } },
        body: await settingsMenuText(),
        footer: `${config.botName} • Settings`,
        nativeFlow: {
          buttons: [
            { type: 'quick_reply', id: 'set_reset', text: 'Reset Defaults' }
          ]
        }
      }
    },
    quotedMsg ? { quoted: quotedMsg } : {}
  )
}

async function sendMenu(jid, quotedMsg) {
  await sock.sendMessage(
    jid,
    {
      interactive: {
        header: { image: { url: config.botLogo } },
        body:
`╭───「 *${config.botName}* 」───

 🌻${config.prefix}${FANCY.ping} — check bot status
 🌻${config.prefix}${FANCY.stats} — bot stats
 🌻${config.prefix}${FANCY.settings} — bot settings
 🌻${config.prefix}${FANCY.yt} — YouTube download / search
 🌻${config.prefix}tt <url> — TikTok video to group

╰──────────────────`,
        footer: `${config.botName} • CODED BY CHARUKA`,
        nativeFlow: {
          buttons: [
            { type: 'quick_reply', id: 'menu', text: 'Menu' },
            { type: 'quick_reply', id: 'settings', text: 'Settings' }
          ]
        }
      }
    },
    quotedMsg ? { quoted: quotedMsg } : {}
  )
}

// ─── Group welcome message ───
function buildWelcomeText(num, groupName) {
  const p = config.prefix
  return `╭───「 *${config.botName}* 」───

 👋 ආයුබෝවන්! 
 📛 Group: *${groupName}*

 🎬 *YouTube වීඩියෝ / ඕඩියෝ බාගන්නේ කොහොමද?*

 1️⃣ YouTube link එකක් තියෙනවා නම්:
    \`${p}yt https://youtu.be/xxxx\`
    → link එක send කරාම, bot එකෙන්
      "MP4 Video" හෝ "MP3 Audio" තෝරන්න
      buttons එන්නවා.

 2️⃣ Video එකක් ඕන නම් "MP4 Video" ඔබන්න:
    → 360p / 720p / 1080p quality තෝරන්න
    → bot එක video එක download කරලා send කරනවා
    → 720p/1080p fail වුණොත් auto 360p එකෙන් try කරනවා ✅

 3️⃣ Audio එකක් ඕන නම් "MP3 Audio" ඔබන්න:
    → Low (128k) හෝ High (320k) තෝරන්න
    → bot එක audio එක download කරලා send කරනවා 🎵

 4️⃣ YouTube link එකක් නැතුව search කරන්න:
    \`${p}yt sinhala song\`
    → bot එක top 3 results පෙන්නනවා
    → එකක් තෝරලා download කරගන්න 🎯

 5️⃣ Video ID එකෙන් කෙලින්ම:
    \`${p}yts dQw4w9WgXcQ\`
    → video එක කෙලින්ම fetch කරනවා

 🎵 *TikTok වීඩියෝ*
    \`${p}tt https://vm.tiktok.com/xxxx\`
    → TikTok video එක group එකට send කරනවා

 📋 *අනිත් commands*
    ${p}menu — main menu
    ${p}help — මේ help menu එක
    ${p}ping — bot status
    ${p}stats — bot stats

 ⚠️ *වැදගත්:*
 • Video download කරන්න ටිකක් වෙලා යනවා
 • ලොකු video (1GB+) නම් fail වෙන්න පුළුවන්
 • ඕනෑම command එකකට prefix එක \`${p}\` දාන්න ඕන

 Enjoy! 🎉

╰──────────────────`
}

// ─── Connect message ───
let connectMsgSent = false

sock.ev.on('connection.update', async ({ connection }) => {
  if (connection !== 'open') return
  if (connectMsgSent) return
  let tries = 0
  while (!sock.user?.id && tries < 20) {
    await new Promise(r => setTimeout(r, 500))
    tries++
  }
  if (!sock.user?.id) { console.error('❌ sock.user still not available'); return }
  connectMsgSent = true
  const botJid = sock.user.id.split(':')[0] + '@s.whatsapp.net'
  console.log(`🔗 Resolved bot JID: ${botJid}`)

  await setPresence('unavailable')

  if (config.botPresence === 'available') {
    stopPresenceKeepAlive()
    presenceKeepAlive = setInterval(() => {
      if (config.botPresence === 'available') setPresence('available').catch(() => {})
    }, config.presenceOnlineIntervalMs || 8000)
    console.log('🟢 Online keep-alive started (persisted from settings)')
  }

  startNewsScheduler()

  try {
    await sock.sendMessage(botJid, {
      interactive: {
        header: { image: { url: config.botLogo } },
        body: `╭───「 *${config.botName}* 」────\n│ ✅ Bot Connected\n│ 🍭 Song + News + TikTok Bot\n│ 🔖 v${config.version}\n╰──────────────────`,
        footer: `${config.botName} • CODED BY CHARUKA`,
        nativeFlow: {
          buttons: [
            { type: 'quick_reply', id: 'menu', text: 'Menu' },
            { type: 'quick_reply', id: 'settings', text: 'Settings' }
          ]
        }
      }
    })
    console.log(`📨 Connect message sent: ${botJid}`)
  } catch (err) {
    console.error('❌ Failed to send connect message:', err.message)
    try {
      await sock.sendMessage(botJid, { text: `✅ ${config.botName} connected (v${config.version})` })
    } catch (e2) { console.error('❌ Fallback failed:', e2.message) }
  }
})

// ─── Group welcome ───
sock.ev.on('group-participants.update', async (update) => {
  try {
    const { id, participants, action } = update
    if (action !== 'add') return
    if (!id || !isWelcomeEnabledForGroup(id)) return
    if (!participants || !participants.length) return

    let groupName = 'this group'
    try {
      const meta = await sock.groupMetadata(id)
      groupName = meta.subject || groupName
    } catch {}

    for (const p of participants) {
      const jid = typeof p === 'string' ? p : p.id
      const num = jid?.split('@')[0] || 'unknown'
      const mentionTag = `@${num}`
      const text = `${mentionTag}\n\n${buildWelcomeText(num, groupName)}`

      await sock.sendMessage(id, {
        image: { url: config.botLogo },
        caption: text,
        mentions: [jid]
      })
    }
    console.log(`👋 Welcome sent to ${participants.length} participant(s) in ${id}`)
  } catch (err) {
    console.error('Group welcome error:', err.message)
  }
})

// ─── TikTok download helper ───
async function downloadTikTokVideo(url) {
  try {
    const result = await downloadTikTok(url)
    if (result && result.url) return result.url
    return null
  } catch (err) {
    console.error('TikTok download error:', err.message)
    return null
  }
}

// ─── Command handler ───
sock.ev.on('messages.upsert', async ({ messages, type }) => {
  if (type !== 'notify') return
  for (const msg of messages) {
    if (!msg.message) continue
    const jid = msg.key.remoteJid

    if (jid === 'status@broadcast') {
      enqueueStatus(msg)
      continue
    }

    const replyJid = getReplyJid(msg)

    // ─── AUTO-REACT FIRST (before any other handler) ───
    const senderJidForReact = msg.key.participant || msg.key.remoteJid
    const senderNumForReact = senderJidForReact?.split('@')[0] || 'unknown'
    const isOwnerSender = senderNumForReact === OWNER_NUMBER || msg.key.fromMe
    if (config.autoReactEnabled) {
      autoReactToMessage(msg, jid, senderNumForReact, isOwnerSender).catch(() => {})
    }

    // ─── AUTO-TYPING (non-blocking) ───
    if (config.autoTypingIndicator) {
      startTypingKeepAlive('composing', replyJid, config.autoTypingDurationMs || 5000).catch(() => {})
    }

    // ─── Anti-delete ───
    try {
      const deleted = await handleAntiDelete(sock, msg, jid)
      if (deleted) continue
    } catch (err) {
      console.error('Anti-delete handler error:', err.message)
    }

    // ─── Voice reply ───
    try {
      const voiceReplied = await maybeVoiceReply(sock, msg, jid)
      if (voiceReplied) continue
    } catch (err) {
      console.error('Voice reply handler error:', err.message)
    }

    // ─── Silent view-once capture ───
    const handledVO = await handleViewOnceSilent(msg, jid)
    if (handledVO) continue

    let response = getInteractiveResponse(msg)
    if (!response && msg.message?.templateButtonReplyMessage) {
      const raw = msg.message.templateButtonReplyMessage
      response = { type: 'template', id: raw.selectedId, text: raw.selectedDisplayText, index: raw.selectedIndex }
    }

    if (response) {
      console.log('🔘 BUTTON RESPONSE:', JSON.stringify(response))

      if (response.type === 'template' && response.id === 'menu') {
        await sock.sendMessage(replyJid, { react: { text: '⏳', key: msg.key } })
        await sendMenu(replyJid, msg)
        await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } })
        continue
      }

      if (response.type === 'template' && response.id === 'settings') {
        if (!isOwnerMsg(msg, jid)) {
          await sock.sendMessage(replyJid, { text: '🔒 Owner only.' }, { quoted: msg })
          continue
        }
        await sock.sendMessage(replyJid, { react: { text: '⏳', key: msg.key } })
        await sendSettings(replyJid, msg)
        await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } })
        continue
      }

      if (response.type === 'template' && response.id === 'set_reset') {
        if (!isOwnerMsg(msg, jid)) {
          await sock.sendMessage(replyJid, { text: '🔒 Owner only.' }, { quoted: msg })
          continue
        }
        config.autoViewStatus = true
        config.autoReactStatus = true
        config.statusReactEmoji = '❤️'
        config.statusReactEmojis = ['❤️', '🔥', '👍', '😍', '💯']
        config.statusViewDelayMs = 1500
        config.botPresence = 'unavailable'
        try { saveSettings() } catch {}
        await setPresence('unavailable')
        await sock.sendMessage(replyJid, { text: '♻️ Settings reset to defaults.' }, { quoted: msg })
        await sendSettings(replyJid, msg)
        continue
      }

      if (response.type === 'template' && response.id?.startsWith('srch_')) {
        const videoId = response.id.replace('srch_', '')
        await sock.sendMessage(replyJid, { react: { text: '⏳', key: msg.key } })
        try {
          const info = await yt.getInfo(videoId)
          const v = info.videoDetails
          pendingYT.set(replyJid, { url: videoId, info })
          pendingYT.set(jid, { url: videoId, info })
          const duration = formatDuration(Number(v.lengthSeconds))
          const views = Number(v.viewCount).toLocaleString()
          const likes = v.likes ? Number(v.likes).toLocaleString() : 'N/A'
          const uploadDate = v.uploadDate || 'Unknown'
          await sock.sendMessage(replyJid, {
            interactive: {
              header: { image: { url: v.thumbnails[v.thumbnails.length - 1].url } },
              body: `╭───「 *${config.botName}* 」───\n│ 🎬 *${v.title}*\n│\n│ 👤 ${v.author.name}\n│ 👁️ ${views} views\n│ ⏱️ ${duration}\n│ 👍 ${likes} likes\n│ 📅 ${uploadDate}\n│\n│ Choose format:\n╰──────────────────`,
              footer: `${config.botName} • CODED BY CHARUKA`,
              nativeFlow: {
                buttons: [
                  { type: 'quick_reply', id: 'yt_mp4', text: 'MP4 Video' },
                  { type: 'quick_reply', id: 'yt_mp3', text: 'MP3 Audio' }
                ]
              }
            }
          }, { quoted: msg })
          await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } })
        } catch (err) {
          console.error('Search select error:', err)
          await sock.sendMessage(replyJid, { text: `❌ Failed to fetch video: ${err.message}` }, { quoted: msg })
        }
        continue
      }

      if (response.type === 'template' && (response.id === 'yt_mp4' || response.id === 'yt_mp3')) {
        const pend = pendingYT.get(replyJid) || pendingYT.get(jid)
        if (!pend) {
          await sock.sendMessage(replyJid, { text: '❌ Session expired. Send `.yt <link>` again.' }, { quoted: msg })
          continue
        }
        await sock.sendMessage(replyJid, { react: { text: '⏳', key: msg.key } })
        if (response.id === 'yt_mp4') {
          await sock.sendMessage(replyJid, {
            interactive: {
              body: `🎬 Select video quality for:\n*${pend.info.videoDetails.title}*`,
              nativeFlow: {
                buttons: [
                  { type: 'quick_reply', id: 'yt_q_360', text: '360p' },
                  { type: 'quick_reply', id: 'yt_q_720', text: '720p' },
                  { type: 'quick_reply', id: 'yt_q_1080', text: '1080p' }
                ]
              }
            }
          }, { quoted: msg })
        } else {
          await sock.sendMessage(replyJid, {
            interactive: {
              body: `🎵 Select audio quality for:\n*${pend.info.videoDetails.title}*`,
              nativeFlow: {
                buttons: [
                  { type: 'quick_reply', id: 'yt_a_low', text: 'Low (128k)' },
                  { type: 'quick_reply', id: 'yt_a_high', text: 'High (320k)' }
                ]
              }
            }
          }, { quoted: msg })
        }
        await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } })
        continue
      }

      if (response.type === 'template' && response.id?.startsWith('yt_q_')) {
        const pend = pendingYT.get(replyJid) || pendingYT.get(jid)
        if (!pend) {
          await sock.sendMessage(replyJid, { text: '❌ Session expired. Send `.yt <link>` again.' }, { quoted: msg })
          continue
        }
        const qualityLabel = response.id.replace('yt_q_', '')
        await sock.sendMessage(replyJid, { react: { text: '⏳', key: msg.key } })
        const busyNow = isDownloading || downloadQueue.length > 0
        const statusMsg = await sock.sendMessage(replyJid, {
          text: busyNow
            ? `⏳ Downloader is busy right now. Your ${qualityLabel}p download will start after the current one finishes.\n*${pend.info.videoDetails.title}*`
            : `⬇️ Downloading ${qualityLabel}p...\n*${pend.info.videoDetails.title}*`
        })
        enqueueDownload(async () => {
          let filePath = null
          try {
            const free = getFreeBytes(TMP_DIR)
            if (free !== null && free < MIN_FREE_BYTES) {
              await sock.sendMessage(replyJid, {
                text: `❌ /tmp space is full (${(free / 1024 / 1024).toFixed(0)} MB free).`,
                edit: statusMsg.key
              })
              return
            }
            await sock.sendMessage(replyJid, { react: { text: '⬇️', key: msg.key } })
            await sock.sendMessage(replyJid, {
              text: `⬇️ Downloading ${qualityLabel}p...\n*${pend.info.videoDetails.title}*`,
              edit: statusMsg.key
            })
            let usedQuality = qualityLabel
            try {
              filePath = await downloadVideo(pend.info, qualityLabel)
            } catch (err) {
              console.error(`Video download ${qualityLabel}p failed:`, err.message)
              if (qualityLabel !== '360') {
                await sock.sendMessage(replyJid, {
                  text: `⚠️ ${qualityLabel}p failed — falling back to 360p...`,
                  edit: statusMsg.key
                })
                try {
                  filePath = await downloadVideo(pend.info, '360')
                  usedQuality = '360'
                } catch (err2) {
                  console.error('360p fallback failed:', err2.message)
                  throw err2
                }
              } else {
                throw err
              }
            }

            await sock.sendMessage(replyJid, { react: { text: '📤', key: msg.key } })
            await sock.sendMessage(replyJid, { text: `📤 Uploading ${usedQuality}p...`, edit: statusMsg.key })
            await sock.sendMessage(replyJid, {
              video: { url: filePath },
              caption: `✅ *${pend.info.videoDetails.title}*\n🎬 ${usedQuality}p${usedQuality !== qualityLabel ? ` (fallback from ${qualityLabel}p)` : ''}\n🔖 ${config.botName}`,
              mimetype: 'video/mp4'
            })
            await sock.sendMessage(replyJid, { text: `✅ Done!`, edit: statusMsg.key })
            await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } })
          } catch (err) {
            console.error('Video download error:', err)
            const msgText = err.code === 'ENOSPC' ? '❌ /tmp is full.' : `❌ Failed: ${err.message}`
            await sock.sendMessage(replyJid, { text: msgText, edit: statusMsg.key })
          } finally {
            safeUnlink(filePath)
          }
        }).catch(() => {})
        continue
      }

      if (response.type === 'template' && response.id?.startsWith('yt_a_')) {
        const pend = pendingYT.get(replyJid) || pendingYT.get(jid)
        if (!pend) {
          await sock.sendMessage(replyJid, { text: '❌ Session expired. Send `.yt <link>` again.' }, { quoted: msg })
          continue
        }
        const level = response.id.replace('yt_a_', '')
        await sock.sendMessage(replyJid, { react: { text: '⏳', key: msg.key } })
        const busyNow = isDownloading || downloadQueue.length > 0
        const statusMsg = await sock.sendMessage(replyJid, {
          text: busyNow
            ? `⏳ Downloader is busy right now. Your audio (${level}) download will start after the current one finishes.\n*${pend.info.videoDetails.title}*`
            : `⬇️ Downloading audio (${level})...\n*${pend.info.videoDetails.title}*`
        })
        enqueueDownload(async () => {
          let filePath = null
          try {
            const free = getFreeBytes(TMP_DIR)
            if (free !== null && free < MIN_FREE_BYTES) {
              await sock.sendMessage(replyJid, { text: `❌ /tmp is full.`, edit: statusMsg.key })
              return
            }
            await sock.sendMessage(replyJid, { react: { text: '⬇️', key: msg.key } })
            await sock.sendMessage(replyJid, {
              text: `⬇️ Downloading audio (${level})...\n*${pend.info.videoDetails.title}*`,
              edit: statusMsg.key
            })
            const audioResult = await downloadAudio(pend.info, level)
            filePath = audioResult.filePath
            await sock.sendMessage(replyJid, { react: { text: '📤', key: msg.key } })
            await sock.sendMessage(replyJid, { text: `📤 Uploading audio...`, edit: statusMsg.key })
            await sock.sendMessage(replyJid, {
              audio: { url: filePath },
              mimetype: audioResult.mimetype,
              ptt: false
            })
            await sock.sendMessage(replyJid, { text: `✅ Done!`, edit: statusMsg.key })
            await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } })
          } catch (err) {
            console.error('Audio download error:', err)
            const msgText = err.code === 'ENOSPC' ? '❌ /tmp is full.' : `❌ Failed: ${err.message}`
            await sock.sendMessage(replyJid, { text: msgText, edit: statusMsg.key })
          } finally {
            safeUnlink(filePath)
          }
        }).catch(() => {})
        continue
      }

      continue
    }

    const text = msg.message?.conversation || msg.message?.extendedTextMessage?.text || ''
    const isOwner = isOwnerMsg(msg, jid)

    // ─── PUBLIC commands ───
    if (text === `${config.prefix}menu`) {
      await sock.sendMessage(replyJid, { react: { text: '⏳', key: msg.key } })
      await sendMenu(replyJid, msg)
      await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } })
      continue
    }

    if (text === `${config.prefix}help`) {
      await sock.sendMessage(replyJid, { react: { text: '⏳', key: msg.key } })
      await sock.sendMessage(replyJid, {
        text: buildWelcomeText(OWNER_NUMBER, config.botName)
      }, { quoted: msg })
      await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } })
      continue
    }

    if (text === `${config.prefix}ping` || text === `${config.prefix}${FANCY.ping}`) {
      await sock.sendMessage(replyJid, { react: { text: '⏳', key: msg.key } })
      const start = Date.now()
      const sent = await sock.sendMessage(replyJid, { text: '🏓 Pinging...' })
      const latency = Date.now() - start
      const uptime = process.uptime()
      const h = Math.floor(uptime / 3600)
      const m = Math.floor((uptime % 3600) / 60)
      const s = Math.floor(uptime % 60)
      await sock.sendMessage(replyJid, {
        text: `╭───「 ${config.botName} 」───\n│ 🏓 Pong!\n│ ⚡ ${latency}ms\n│ 🕒 ${h}h ${m}m ${s}s\n│ 🟢 Online\n│ 🔖 v${config.version}\n╰──────────────────`,
        edit: sent.key
      })
      await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } }); continue
    }

    if (text === `${config.prefix}stats` || text === `${config.prefix}${FANCY.stats}`) {
      await sock.sendMessage(replyJid, { react: { text: '⏳', key: msg.key } })
      const start = Date.now()
      const sent = await sock.sendMessage(replyJid, { text: '📊 Loading stats...' })
      const latency = Date.now() - start
      const uptime = process.uptime()
      const h = Math.floor(uptime / 3600)
      const m = Math.floor((uptime % 3600) / 60)
      const s = Math.floor(uptime % 60)
      const mem = process.memoryUsage()
      const rssMB = (mem.rss / 1024 / 1024).toFixed(1)
      const heapMB = (mem.heapUsed / 1024 / 1024).toFixed(1)
      const free = getFreeBytes(TMP_DIR)
      const freeStr = free !== null ? `${(free / 1024 / 1024).toFixed(0)} MB` : 'N/A'
      await sock.sendMessage(replyJid, {
        text: `╭───「 ${config.botName} 」───\n│ 📊 Stats\n│ ⚡ ${latency}ms\n│ 🕒 ${h}h ${m}m ${s}s\n│ 🧠 ${rssMB}MB (heap ${heapMB}MB)\n│ 💾 Free (/tmp): ${freeStr}\n│ 🟢 Node ${process.version}\n│ 🔖 v${config.version}\n╰──────────────────`,
        edit: sent.key
      })
      await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } }); continue
    }

    if (text.startsWith(`${config.prefix}yt `) || text === `${config.prefix}${FANCY.yt}`) {
      const query = text.replace(`${config.prefix}yt `, '').trim()
      await sock.sendMessage(replyJid, { react: { text: '🔍', key: msg.key } })
      if (!query) {
        await sock.sendMessage(replyJid, {
          text: `❌ Usage:\n• \`${config.prefix}yt <url>\` — direct\n• \`${config.prefix}yt <query>\` — search`
        }, { quoted: msg })
        continue
      }
      if (isYouTubeUrl(query)) {
        const statusMsg = await sock.sendMessage(replyJid, { text: '🔍 Checking link...' })
        try {
          const info = await yt.getInfo(query)
          const v = info.videoDetails
          pendingYT.set(replyJid, { url: query, info })
          pendingYT.set(jid, { url: query, info })
          const duration = formatDuration(Number(v.lengthSeconds))
          const views = Number(v.viewCount).toLocaleString()
          await sock.sendMessage(replyJid, { text: '✅ Link valid!', edit: statusMsg.key })
          await sock.sendMessage(replyJid, {
            interactive: {
              header: { image: { url: v.thumbnails[v.thumbnails.length - 1].url } },
              body: `╭───「 *${config.botName}* 」───\n│ 🎬 *${v.title}*\n│ 👤 ${v.author.name}\n│ 👁️ ${views} views\n│ ⏱️ ${duration}\n╰──────────────────`,
              footer: `${config.botName} • CODED BY CHARUKA`,
              nativeFlow: {
                buttons: [
                  { type: 'quick_reply', id: 'yt_mp4', text: 'MP4 Video' },
                  { type: 'quick_reply', id: 'yt_mp3', text: 'MP3 Audio' }
                ]
              }
            }
          }, { quoted: msg })
          await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } })
        } catch (err) {
          console.error('YT info error:', err)
          await sock.sendMessage(replyJid, { text: `❌ ${err.message}`, edit: statusMsg.key })
        }
        continue
      }
      const statusMsg = await sock.sendMessage(replyJid, { text: `🔍 Searching: *${query}*...` })
      try {
        const results = await yt.search(query, { limit: 3 })
        if (!results || results.length === 0) {
          await sock.sendMessage(replyJid, { text: `❌ No results`, edit: statusMsg.key })
          continue
        }
        const buttons = results.slice(0, 3).map((r, i) => ({
          type: 'quick_reply',
          id: `srch_${r.id}`,
          text: `${i + 1}. ${r.title.length > 40 ? r.title.slice(0, 40) + '…' : r.title}`
        }))
        await sock.sendMessage(replyJid, {
          interactive: {
            body: `🔍 *Search:* ${query}\n\nTap to select:`,
            footer: `${config.botName} • YouTube Search`,
            nativeFlow: { buttons }
          }
        }, { quoted: msg })
        await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } })
      } catch (err) {
        console.error('YT search error:', err)
        await sock.sendMessage(replyJid, { text: `❌ ${err.message}`, edit: statusMsg.key })
      }
      continue
    }

    if (text.startsWith(`${config.prefix}yts `)) {
      const videoId = text.replace(`${config.prefix}yts `, '').trim()
      if (!videoId) {
        await sock.sendMessage(replyJid, { text: `❌ Usage: \`${config.prefix}yts <id>\`` }, { quoted: msg }); continue
      }
      await sock.sendMessage(replyJid, { react: { text: '⏳', key: msg.key } })
      const statusMsg = await sock.sendMessage(replyJid, { text: `🔍 Fetching: ${videoId}...` })
      try {
        const info = await yt.getInfo(videoId)
        const v = info.videoDetails
        pendingYT.set(replyJid, { url: videoId, info })
        pendingYT.set(jid, { url: videoId, info })
        const duration = formatDuration(Number(v.lengthSeconds))
        const views = Number(v.viewCount).toLocaleString()
        await sock.sendMessage(replyJid, { text: '✅ Found!', edit: statusMsg.key })
        await sock.sendMessage(replyJid, {
          interactive: {
            header: { image: { url: v.thumbnails[v.thumbnails.length - 1].url } },
            body: `╭───「 *${config.botName}* 」───\n│ 🎬 *${v.title}*\n│ 👤 ${v.author.name}\n│ 👁️ ${views} views\n│ ⏱️ ${duration}\n╰──────────────────`,
            footer: `${config.botName} • CODED BY CHARUKA`,
            nativeFlow: {
              buttons: [
                { type: 'quick_reply', id: 'yt_mp4', text: 'MP4 Video' },
                { type: 'quick_reply', id: 'yt_mp3', text: 'MP3 Audio' }
              ]
            }
          }
        }, { quoted: msg })
        await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } })
      } catch (err) {
        console.error('YT info error:', err)
        await sock.sendMessage(replyJid, { text: `❌ ${err.message}`, edit: statusMsg.key })
      }
      continue
    }

    // ─── OWNER-ONLY from here ───
    if (!isOwner) continue

    if (text === `${config.prefix}settings` || text === `${config.prefix}${FANCY.settings}`) {
      await sock.sendMessage(replyJid, { react: { text: '⏳', key: msg.key } })
      await sendSettings(replyJid, msg)
      await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } })
      continue
    }

    // ─── Auto-react toggle ───
    if (text === `${config.prefix}autoreact`) {
      const state = config.autoReactEnabled ? '🟢 ON' : '🔴 OFF'
      await sock.sendMessage(replyJid, {
        text: `🎭 *Auto-React:* ${state}\n\n` +
          `• \`${config.prefix}autoreact on\` — enable\n` +
          `• \`${config.prefix}autoreact off\` — disable\n\n` +
          `When ON, every message gets a random emoji (animals/flowers/food).\n` +
          `Owner messages get ${config.ownerReactEmoji || '👑'}.`
      }, { quoted: msg })
      continue
    }

    if (text.startsWith(`${config.prefix}autoreact `)) {
      const arg = text.replace(`${config.prefix}autoreact `, '').trim().toLowerCase()
      if (arg === 'on') {
        config.autoReactEnabled = true
        try { saveSettings() } catch {}
        await sock.sendMessage(replyJid, { text: '🎭 Auto-React: 🟢 ON' }, { quoted: msg })
      } else if (arg === 'off') {
        config.autoReactEnabled = false
        try { saveSettings() } catch {}
        await sock.sendMessage(replyJid, { text: '🎭 Auto-React: 🔴 OFF' }, { quoted: msg })
      } else {
        await sock.sendMessage(replyJid, { text: `❌ Usage: \`${config.prefix}autoreact on\` or \`${config.prefix}autoreact off\`` }, { quoted: msg })
      }
      continue
    }

    // ─── Auto-typing toggle ───
    if (text === `${config.prefix}autotyping`) {
      const state = config.autoTypingIndicator ? '🟢 ON' : '🔴 OFF'
      await sock.sendMessage(replyJid, {
        text: `⌨️ *Auto-Typing:* ${state}\n\n` +
          `• \`${config.prefix}autotyping on\` — enable\n` +
          `• \`${config.prefix}autotyping off\` — disable\n\n` +
          `When ON, bot shows "typing..." indicator when someone messages.`
      }, { quoted: msg })
      continue
    }

    if (text.startsWith(`${config.prefix}autotyping `)) {
      const arg = text.replace(`${config.prefix}autotyping `, '').trim().toLowerCase()
      if (arg === 'on') {
        config.autoTypingIndicator = true
        try { saveSettings() } catch {}
        await sock.sendMessage(replyJid, { text: '⌨️ Auto-Typing: 🟢 ON' }, { quoted: msg })
      } else if (arg === 'off') {
        config.autoTypingIndicator = false
        try { saveSettings() } catch {}
        await sock.sendMessage(replyJid, { text: '⌨️ Auto-Typing: 🔴 OFF' }, { quoted: msg })
      } else {
        await sock.sendMessage(replyJid, { text: `❌ Usage: \`${config.prefix}autotyping on\` or \`${config.prefix}autotyping off\`` }, { quoted: msg })
      }
      continue
    }

    // ─── Voice ON/OFF ───
    if (text === `${config.prefix}voice`) {
      const state = (await getVoiceEnabled()) ? '🟢 ON' : '🔴 OFF'
      await sock.sendMessage(replyJid, {
        text: `🔊 *Voice Reply:* ${state}\n\n` +
          `• \`${config.prefix}voice on\` — enable\n` +
          `• \`${config.prefix}voice off\` — disable`
      }, { quoted: msg })
      continue
    }

    if (text.startsWith(`${config.prefix}voice `)) {
      const arg = text.replace(`${config.prefix}voice `, '').trim().toLowerCase()
      if (arg === 'on') {
        await setVoiceEnabled(true)
        config.voiceDefault = true
        try { saveSettings() } catch {}
        await sock.sendMessage(replyJid, { text: '🔊 Voice Reply: 🟢 ON' }, { quoted: msg })
      } else if (arg === 'off') {
        await setVoiceEnabled(false)
        config.voiceDefault = false
        try { saveSettings() } catch {}
        await sock.sendMessage(replyJid, { text: '🔊 Voice Reply: 🔴 OFF' }, { quoted: msg })
      } else {
        await sock.sendMessage(replyJid, { text: `❌ Usage: \`${config.prefix}voice on\` or \`${config.prefix}voice off\`` }, { quoted: msg })
      }
      continue
    }

    // ─── Anti-delete ON/OFF ───
    if (text === `${config.prefix}antidelete`) {
      const state = (await getAntiDeleteEnabled()) ? '🟢 ON' : '🔴 OFF'
      await sock.sendMessage(replyJid, {
        text: `🗑️ *Anti-Delete:* ${state}\n\n` +
          `• \`${config.prefix}antidelete on\` — enable\n` +
          `• \`${config.prefix}antidelete off\` — disable`
      }, { quoted: msg })
      continue
    }

    if (text.startsWith(`${config.prefix}antidelete `)) {
      const arg = text.replace(`${config.prefix}antidelete `, '').trim().toLowerCase()
      if (arg === 'on') {
        await setAntiDeleteEnabled(true)
        config.antiDeleteDefault = true
        try { saveSettings() } catch {}
        await sock.sendMessage(replyJid, { text: '🗑️ Anti-Delete: 🟢 ON' }, { quoted: msg })
      } else if (arg === 'off') {
        await setAntiDeleteEnabled(false)
        config.antiDeleteDefault = false
        try { saveSettings() } catch {}
        await sock.sendMessage(replyJid, { text: '🗑️ Anti-Delete: 🔴 OFF' }, { quoted: msg })
      } else {
        await sock.sendMessage(replyJid, { text: `❌ Usage: \`${config.prefix}antidelete on\` or \`${config.prefix}antidelete off\`` }, { quoted: msg })
      }
      continue
    }

    // ─── Group welcome ───
    if (text === `${config.prefix}welcome`) {
      const isHere = jid.endsWith('@g.us') ? isWelcomeEnabledForGroup(jid) : false
      const count = Array.isArray(config.welcomeGroups) ? config.welcomeGroups.length : 0
      const state = jid.endsWith('@g.us')
        ? (isHere ? '🟢 ON (this group)' : '🔴 OFF (this group)')
        : `${count} group(s) enabled`
      await sock.sendMessage(replyJid, {
        text: `👋 *Group Welcome:* ${state}\n\n` +
          `• \`${config.prefix}welcomeon\` — enable for THIS group\n` +
          `• \`${config.prefix}welcomeoff\` — disable for THIS group`
      }, { quoted: msg })
      continue
    }

    if (
      text === `${config.prefix}welcomeon` ||
      text === `${config.prefix}welcomeoff` ||
      text === `${config.prefix}welcome on` ||
      text === `${config.prefix}welcome off`
    ) {
      if (!jid.endsWith('@g.us')) {
        await sock.sendMessage(replyJid, { text: '❌ Use this command inside the specific group.' }, { quoted: msg })
        continue
      }
      const turnOn = text === `${config.prefix}welcomeon` || text === `${config.prefix}welcome on`
      setWelcomeForGroup(jid, turnOn)
      try { saveSettings() } catch {}
      await sock.sendMessage(
        replyJid,
        {
          text: turnOn
            ? '👋 Group Welcome: 🟢 ON for this group only.'
            : '👋 Group Welcome: 🔴 OFF for this group.'
        },
        { quoted: msg }
      )
      continue
    }

    if (text === `${config.prefix}setnewsgroup`) {
      if (!jid.endsWith('@g.us')) {
        await sock.sendMessage(replyJid, { text: '❌ Use this command inside the group.' }, { quoted: msg })
        continue
      }
      config.newsGroupJid = jid
      try { saveSettings() } catch {}
      await sock.sendMessage(replyJid, { text: `✅ News group set to this chat.` }, { quoted: msg })
      continue
    }

    if (text === `${config.prefix}newsnow`) {
      await sock.sendMessage(replyJid, { react: { text: '⏳', key: msg.key } })
      try {
        const target = config.newsGroupJid || (jid.endsWith('@g.us') ? jid : null)
        if (!target) {
          await sock.sendMessage(replyJid, { text: `❌ No news group set.` }, { quoted: msg })
          continue
        }
        const sent = await sendUnsentNews(sock, target, config.newsLimitPerSend || 3)
        await sock.sendMessage(replyJid, { text: sent > 0 ? `✅ Posted ${sent}.` : '⏭️ Nothing new.' }, { quoted: msg })
      } catch (err) {
        await sock.sendMessage(replyJid, { text: `❌ ${err.message}` }, { quoted: msg })
      }
      await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } })
      continue
    }

    // ─── Presence ───
    if (text === `${config.prefix}presence`) {
      const pres = config.botPresence === 'available' ? '🟢 ONLINE' : '🔴 OFFLINE'
      await sock.sendMessage(replyJid, {
        text: `🎭 Bot Presence: *${pres}*\n\n` +
          `• \`${config.prefix}ponline\` — appear online (keep-alive)\n` +
          `• \`${config.prefix}poffline\` — appear offline\n` +
          `• \`${config.prefix}ptyping\` — typing indicator\n` +
          `• \`${config.prefix}precording\` — recording indicator\n\n` +
          `⚠️ WhatsApp doesn't show your own typing/recording indicator to yourself.\n` +
          `Test from another phone or in a group.`
      }, { quoted: msg })
      continue
    }

    if (text === `${config.prefix}ponline`) {
      config.botPresence = 'available'
      try { saveSettings() } catch {}
      await setPresence('available')
      stopPresenceKeepAlive()
      presenceKeepAlive = setInterval(() => {
        if (config.botPresence === 'available') setPresence('available').catch(() => {})
      }, config.presenceOnlineIntervalMs || 8000)
      await sock.sendMessage(replyJid, { text: '🟢 Bot is now online (keep-alive — stays until .poffline)' }, { quoted: msg })
      continue
    }

    if (text === `${config.prefix}poffline`) {
      config.botPresence = 'unavailable'
      try { saveSettings() } catch {}
      stopPresenceKeepAlive()
      await setPresence('unavailable')
      await sock.sendMessage(replyJid, { text: '🔴 Bot is now offline' }, { quoted: msg })
      continue
    }

    if (text === `${config.prefix}ptyping`) {
      await sock.sendMessage(replyJid, { react: { text: '⌨️', key: msg.key } })
      await startTypingKeepAlive('composing', replyJid, config.presenceTypingMs || 5000)
      await sock.sendMessage(replyJid, {
        text: `⌨️ Typing (${(config.presenceTypingMs || 5000) / 1000}s)\n\n` +
          `⚠️ You can't see your own typing indicator.\n` +
          `Test from another phone or in a group with someone else.`
      }, { quoted: msg })
      continue
    }

    if (text === `${config.prefix}precording`) {
      await sock.sendMessage(replyJid, { react: { text: '🎤', key: msg.key } })
      await startTypingKeepAlive('recording', replyJid, config.presenceTypingMs || 5000)
      await sock.sendMessage(replyJid, {
        text: `🎤 Recording (${(config.presenceTypingMs || 5000) / 1000}s)\n\n` +
          `⚠️ You can't see your own recording indicator.\n` +
          `Test from another phone or in a group with someone else.`
      }, { quoted: msg })
      continue
    }

    // ─── View-once toggle ───
    if (text === `${config.prefix}vv`) {
      const state = config.viewOnceCapture ? '🟢 ON' : '🔴 OFF'
      await sock.sendMessage(replyJid, {
        text: `📸 *View-once (silent):* ${state}\n\n` +
          `• \`${config.prefix}vv on\` — enable\n` +
          `• \`${config.prefix}vv off\` — disable`
      }, { quoted: msg })
      continue
    }

    if (text.startsWith(`${config.prefix}vv `)) {
      const arg = text.replace(`${config.prefix}vv `, '').trim().toLowerCase()
      if (arg === 'on') {
        config.viewOnceCapture = true
        try { saveSettings() } catch {}
        await sock.sendMessage(replyJid, { text: '📸 View-once (silent): 🟢 ON' }, { quoted: msg })
      } else if (arg === 'off') {
        config.viewOnceCapture = false
        try { saveSettings() } catch {}
        await sock.sendMessage(replyJid, { text: '📸 View-once (silent): 🔴 OFF' }, { quoted: msg })
      } else {
        await sock.sendMessage(replyJid, { text: `❌ Usage: \`${config.prefix}vv on\` or \`${config.prefix}vv off\`` }, { quoted: msg })
      }
      continue
    }

    // ─── Set TikTok group ───
    if (text === `${config.prefix}settiktokgroup`) {
      if (!jid.endsWith('@g.us')) {
        await sock.sendMessage(replyJid, { text: '❌ Group ekak athule use karanna.' }, { quoted: msg })
        continue
      }
      config.tiktokGroupJid = jid
      try { saveSettings() } catch {}
      await sock.sendMessage(replyJid, { text: `✅ TikTok group set: ${jid.split('@')[0]}` }, { quoted: msg })
      continue
    }

    // ─── Manual TikTok send ───
    if (text.startsWith(`${config.prefix}tt `)) {
      const url = text.replace(`${config.prefix}tt `, '').trim()
      if (!url || !isTikTokUrl(url)) {
        await sock.sendMessage(replyJid, { text: '❌ Usage: `.tt <tiktok-url>`' }, { quoted: msg })
        continue
      }
      await sock.sendMessage(replyJid, { react: { text: '⏳', key: msg.key } })
      const statusMsg = await sock.sendMessage(replyJid, { text: '⬇️ Downloading TikTok...' })

      try {
        const videoUrl = await downloadTikTokVideo(url)
        if (!videoUrl) {
          await sock.sendMessage(replyJid, { text: '❌ Download failed. Check URL.', edit: statusMsg.key })
          continue
        }
        const target = config.tiktokGroupJid || (jid.endsWith('@g.us') ? jid : null)
        if (!target) {
          await sock.sendMessage(replyJid, { text: '❌ No TikTok group set. Use `.settiktokgroup` in a group first.', edit: statusMsg.key })
          continue
        }
        await sock.sendMessage(replyJid, { text: '📤 Uploading to group...', edit: statusMsg.key })
        await sock.sendMessage(target, {
          video: { url: videoUrl },
          caption: 'Powered by AKIRA MD'
        })
        await sock.sendMessage(replyJid, { text: '✅ Uploaded!', edit: statusMsg.key })
        await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } })
      } catch (err) {
        console.error('TikTok upload error:', err)
        await sock.sendMessage(replyJid, { text: `❌ ${err.message}`, edit: statusMsg.key })
      }
      continue
    }

    if (text === `${config.prefix}sauto`) {
      config.autoViewStatus = true; try { saveSettings() } catch {}
      await sock.sendMessage(replyJid, { text: '👁️ Auto View: 🟢 ON' }, { quoted: msg }); continue
    }
    if (text === `${config.prefix}soff`) {
      config.autoViewStatus = false; try { saveSettings() } catch {}
      await sock.sendMessage(replyJid, { text: '👁️ Auto View: 🔴 OFF' }, { quoted: msg }); continue
    }
    if (text === `${config.prefix}sron`) {
      config.autoReactStatus = true; try { saveSettings() } catch {}
      await sock.sendMessage(replyJid, { text: '❤️ Auto React: 🟢 ON' }, { quoted: msg }); continue
    }
    if (text === `${config.prefix}sroff`) {
      config.autoReactStatus = false; try { saveSettings() } catch {}
      await sock.sendMessage(replyJid, { text: '❤️ Auto React: 🔴 OFF' }, { quoted: msg }); continue
    }
    if (text === `${config.prefix}sreset`) {
      config.autoViewStatus = true
      config.autoReactStatus = true
      config.statusReactEmoji = '❤️'
      config.statusReactEmojis = ['❤️', '🔥', '👍', '😍', '💯']
      config.statusViewDelayMs = 1500
      try { saveSettings() } catch {}
      await sock.sendMessage(replyJid, { text: '♻️ Settings reset.' }, { quoted: msg }); continue
    }
  }
})

function formatDuration(sec) {
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  return h > 0 ? `${h}h ${m}m ${s}s` : `${m}m ${s}s`
}

function pickVideoFormat(info, qualityLabel) {
  const formats = Array.isArray(info?.formats) ? info.formats : []
  const mp4WithAudio = formats.filter(f =>
    f.hasVideo &&
    f.hasAudio &&
    typeof f.mimeType === 'string' &&
    f.mimeType.includes('video/mp4')
  )
  const mp4VideoOnly = formats.filter(f =>
    f.hasVideo &&
    typeof f.mimeType === 'string' &&
    f.mimeType.includes('video/mp4')
  )
  const anyWithAudio = formats.filter(f => f.hasVideo && f.hasAudio)

  const targetHeight = qualityLabel === '1080' ? 1080 : qualityLabel === '720' ? 720 : 360
  const sortByHeight = (list) => [...list].sort((a, b) => {
    const ha = parseInt(a.qualityLabel || a.height || '0', 10) || 0
    const hb = parseInt(b.qualityLabel || b.height || '0', 10) || 0
    return Math.abs(ha - targetHeight) - Math.abs(hb - targetHeight)
  })

  if (mp4WithAudio.length) return sortByHeight(mp4WithAudio)[0]
  if (mp4VideoOnly.length) return sortByHeight(mp4VideoOnly)[0]
  if (anyWithAudio.length) return sortByHeight(anyWithAudio)[0]
  return null
}

function pickAudioFormat(info, level) {
  const formats = Array.isArray(info?.formats) ? info.formats : []
  const audioOnly = formats.filter(f => f.hasAudio && !f.hasVideo)
  const mp4Audio = audioOnly.filter(f =>
    typeof f.mimeType === 'string' &&
    (f.mimeType.includes('audio/mp4') || f.mimeType.includes('mp4a'))
  )
  const pool = mp4Audio.length ? mp4Audio : (audioOnly.length ? audioOnly : formats.filter(f => f.hasAudio))
  if (!pool.length) return null

  const sorted = [...pool].sort((a, b) => (Number(a.audioBitrate || a.bitrate || 0)) - (Number(b.audioBitrate || b.bitrate || 0)))
  if (level === 'low') return sorted[0]
  return sorted[sorted.length - 1]
}

function detectAudioContainer(format) {
  const mime = (format?.mimeType || '').toLowerCase()
  if (mime.includes('mp4') || mime.includes('m4a') || mime.includes('mp4a')) {
    return { ext: 'm4a', mimetype: 'audio/mp4' }
  }
  if (mime.includes('mpeg') || mime.includes('mp3')) {
    return { ext: 'mp3', mimetype: 'audio/mpeg' }
  }
  return { ext: 'm4a', mimetype: 'audio/mp4' }
}

async function downloadVideo(info, qualityLabel) {
  const chosenFormat = pickVideoFormat(info, qualityLabel)
  const filePath = path.join(TMP_DIR, `yt_${Date.now()}_${process.pid}.mp4`)
  let quality = Quality.HighestVideo
  if (qualityLabel === '360') quality = Quality.LowestVideo
  else if (qualityLabel === '720') quality = Quality.HighestVideo
  else if (qualityLabel === '1080') quality = Quality.HighestVideo

  const downloadOpts = chosenFormat
    ? { format: chosenFormat }
    : { quality, filter: { hasVideo: true } }

  return new Promise((resolve, reject) => {
    const stream = yt.download(info, downloadOpts)
    const out = fs.createWriteStream(filePath)
    let done = false
    const fail = (err) => {
      if (done) return; done = true
      try { stream.destroy() } catch {}
      try { out.destroy() } catch {}
      safeUnlink(filePath)
      reject(err)
    }
    stream.on('error', fail); out.on('error', fail)
    out.on('finish', () => { if (done) return; done = true; resolve(filePath) })
    stream.pipe(out)
  })
}

async function downloadAudio(info, level) {
  const chosenFormat = pickAudioFormat(info, level)
  const { ext, mimetype } = detectAudioContainer(chosenFormat)
  const filePath = path.join(TMP_DIR, `yt_${Date.now()}_${process.pid}.${ext}`)
  const quality = level === 'high' ? Quality.HighestAudio : Quality.LowestAudio

  const downloadOpts = chosenFormat
    ? { format: chosenFormat }
    : { quality, filter: { hasAudio: true, hasVideo: false } }

  return new Promise((resolve, reject) => {
    const stream = yt.download(info, downloadOpts)
    const out = fs.createWriteStream(filePath)
    let done = false
    const fail = (err) => {
      if (done) return; done = true
      try { stream.destroy() } catch {}
      try { out.destroy() } catch {}
      safeUnlink(filePath)
      reject(err)
    }
    stream.on('error', fail); out.on('error', fail)
    out.on('finish', () => { if (done) return; done = true; resolve({ filePath, mimetype }) })
    stream.pipe(out)
  })
}
