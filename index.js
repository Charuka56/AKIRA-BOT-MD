import { startBot } from './auth.js'
import { config } from './config.js'
import { getInteractiveResponse } from '@whiskeysockets/baileys'
import { Ytdl, Quality } from '@distube/ytdl-core'
import fs from 'fs'
import path from 'path'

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

function getReplyJid(msg) {
  let jid = msg.key.remoteJid
  if (msg.key.fromMe && jid?.endsWith('@lid') && sock.user?.id) {
    return sock.user.id.split(':')[0] + '@s.whatsapp.net'
  }
  return jid
}

async function sendMenu(jid, quotedMsg) {
  await sock.sendMessage(
    jid,
    {
      image: { url: config.botLogo },
      caption:
`╭───「 *${config.botName}* 」───

 🌻${config.prefix}${FANCY.ping} — check bot status
 🌻${config.prefix}${FANCY.stats} — bot stats
 🌻${config.prefix}${FANCY.settings} — bot settings
 🌻${config.prefix}${FANCY.yt} — YouTube download

╰──────────────────`
    },
    quotedMsg ? { quoted: quotedMsg } : {}
  )
}

// ─── Connect message with Menu button ───
let connectMsgSent = false

sock.ev.on('connection.update', async ({ connection }) => {
  if (connection !== 'open') return
  if (connectMsgSent) return

  let tries = 0
  while (!sock.user?.id && tries < 20) {
    await new Promise(r => setTimeout(r, 500))
    tries++
  }

  if (!sock.user?.id) {
    console.error('❌ sock.user still not available, skipping connect message')
    return
  }

  connectMsgSent = true

  const botJid = sock.user.id.split(':')[0] + '@s.whatsapp.net'
  console.log(`🔗 Resolved bot JID: ${botJid}`)

  try {
    await sock.sendMessage(botJid, {
      interactive: {
        header: { image: { url: config.botLogo } },
        body: `╭───「 *${config.botName}* 」────\n│ ✅ Bot Connected\n│ 🍭 Song Download Bot\n│ 🔖 v${config.version}\n╰──────────────────`,
        footer: `${config.botName} • CODED BY CHARUKA`,
        nativeFlow: {
          buttons: [
            { type: 'quick_reply', id: 'menu', text: 'Menu' }
          ]
        }
      }
    })
    console.log(`📨 Connect message sent to bot's own number: ${botJid}`)
  } catch (err) {
    console.error('❌ Failed to send connect message:', err.message)
    try {
      await sock.sendMessage(botJid, {
        text: `✅ ${config.botName} connected (v${config.version})`
      })
      console.log('📨 Fallback text connect message sent')
    } catch (e2) {
      console.error('❌ Fallback failed:', e2.message)
    }
  }
})

// ─── Command handler ───
sock.ev.on('messages.upsert', async ({ messages, type }) => {
  if (type !== 'notify') return

  for (const msg of messages) {
    if (!msg.message) continue

    const jid = msg.key.remoteJid
    const replyJid = getReplyJid(msg)

    let response = getInteractiveResponse(msg)

    if (!response && msg.message?.templateButtonReplyMessage) {
      const raw = msg.message.templateButtonReplyMessage
      response = {
        type: 'template',
        id: raw.selectedId,
        text: raw.selectedDisplayText,
        index: raw.selectedIndex
      }
    }

    if (response) {
      console.log('🔘 BUTTON RESPONSE:', JSON.stringify(response))

      if (response.type === 'template' && response.id === 'menu') {
        await sock.sendMessage(replyJid, { react: { text: '⏳', key: msg.key } })
        await sendMenu(replyJid, msg)
        await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } })
        continue
      }

      if (response.type === 'template' && (response.id === 'yt_mp4' || response.id === 'yt_mp3')) {
        const pend = pendingYT.get(replyJid) || pendingYT.get(jid)
        console.log('🔘 Format clicked | pend:', !!pend)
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
        await sock.sendMessage(replyJid, { react: { text: '⬇️', key: msg.key } })

        const statusMsg = await sock.sendMessage(replyJid, {
          text: `⬇️ Downloading ${qualityLabel}p...\n*${pend.info.videoDetails.title}*`
        })

        try {
          const filePath = await downloadVideo(pend.info, qualityLabel)
          await sock.sendMessage(replyJid, { react: { text: '📤', key: msg.key } })
          await sock.sendMessage(replyJid, { text: `📤 Uploading ${qualityLabel}p...`, edit: statusMsg.key })

          await sock.sendMessage(replyJid, {
            video: { url: filePath },
            caption: `✅ *${pend.info.videoDetails.title}*\n🎬 ${qualityLabel}p\n🔖 ${config.botName}`,
            mimetype: 'video/mp4'
          })

          await sock.sendMessage(replyJid, { text: `✅ Done! ${qualityLabel}p uploaded.`, edit: statusMsg.key })
          await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } })
          fs.unlinkSync(filePath)
        } catch (err) {
          console.error('Video download error:', err)
          await sock.sendMessage(replyJid, { text: `❌ Download failed: ${err.message}`, edit: statusMsg.key })
        }
        continue
      }

      if (response.type === 'template' && response.id?.startsWith('yt_a_')) {
        const pend = pendingYT.get(replyJid) || pendingYT.get(jid)
        if (!pend) {
          await sock.sendMessage(replyJid, { text: '❌ Session expired. Send `.yt <link>` again.' }, { quoted: msg })
          continue
        }

        const level = response.id.replace('yt_a_', '')
        await sock.sendMessage(replyJid, { react: { text: '⬇️', key: msg.key } })

        const statusMsg = await sock.sendMessage(replyJid, {
          text: `⬇️ Downloading audio (${level})...\n*${pend.info.videoDetails.title}*`
        })

        try {
          const filePath = await downloadAudio(pend.info, level)
          await sock.sendMessage(replyJid, { react: { text: '📤', key: msg.key } })
          await sock.sendMessage(replyJid, { text: `📤 Uploading audio...`, edit: statusMsg.key })

          await sock.sendMessage(replyJid, { audio: { url: filePath }, mimetype: 'audio/mp4' })

          await sock.sendMessage(replyJid, { text: `✅ Done! Audio uploaded.`, edit: statusMsg.key })
          await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } })
          fs.unlinkSync(filePath)
        } catch (err) {
          console.error('Audio download error:', err)
          await sock.sendMessage(replyJid, { text: `❌ Audio failed: ${err.message}`, edit: statusMsg.key })
        }
        continue
      }

      continue
    }

    const text = msg.message?.conversation || msg.message?.extendedTextMessage?.text || ''
    const senderNumber = jid?.split('@')[0]
    const isOwner = msg.key.fromMe || senderNumber === OWNER_NUMBER
    if (msg.key.fromMe && !isOwner) continue

    if (text === `${config.prefix}menu`) {
      await sock.sendMessage(replyJid, { react: { text: '⏳', key: msg.key } })
      await sendMenu(replyJid, msg)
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
        text: `╭───「 ${config.botName} 」───\n│ 🏓 Pong!\n│ ⚡ Speed: ${latency}ms\n│ 🕒 Uptime: ${h}h ${m}m ${s}s\n│ 🟢 Status: Online\n│ 🔖 v${config.version}\n╰──────────────────`,
        edit: sent.key
      })
      await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } })
      continue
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
      await sock.sendMessage(replyJid, {
        text: `╭───「 ${config.botName} 」───\n│ 📊 Bot Stats\n│\n│ ⚡ Speed: ${latency}ms\n│ 🕒 Uptime: ${h}h ${m}m ${s}s\n│ 🧠 RAM: ${rssMB} MB (heap ${heapMB} MB)\n│ 💻 Platform: ${process.platform} ${process.arch}\n│ 🟢 Node: ${process.version}\n│ 🔖 Version: v${config.version}\n╰──────────────────`,
        edit: sent.key
      })
      await sock.sendMessage(replyJid, { react: { text: '✅', key: msg.key } })
      continue
    }

    if (text.startsWith(`${config.prefix}yt `) || text === `${config.prefix}${FANCY.yt}`) {
      const url = text.replace(`${config.prefix}yt `, '').trim()
      await sock.sendMessage(replyJid, { react: { text: '🔍', key: msg.key } })
      const statusMsg = await sock.sendMessage(replyJid, { text: '🔍 AKIRA MD IS CHECKING YOUR LINK...' })

      if (!url) {
        await sock.sendMessage(replyJid, { text: '❌ Invalid YouTube link. Use: `.yt <youtube-url>`', edit: statusMsg.key })
        continue
      }

      try {
        const info = await yt.getInfo(url)
        const v = info.videoDetails
        pendingYT.set(replyJid, { url, info })
        pendingYT.set(jid, { url, info })

        const duration = formatDuration(Number(v.lengthSeconds))
        const views = Number(v.viewCount).toLocaleString()
        const likes = v.likes ? Number(v.likes).toLocaleString() : 'N/A'
        const uploadDate = v.uploadDate || 'Unknown'

        await sock.sendMessage(replyJid, { text: '✅ Link valid!', edit: statusMsg.key })

        await sock.sendMessage(replyJid, {
          interactive: {
            header: { image: { url: v.thumbnails[v.thumbnails.length - 1].url } },
            body:
`╭───「 *${config.botName}* 」───
│ 🎬 *${v.title}*
│
│ 👤 ${v.author.name}
│ 👁️ ${views} views
│ ⏱️ ${duration}
│ 👍 ${likes} likes
│ 📅 ${uploadDate}
│
│ Choose format:
╰──────────────────`,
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
        await sock.sendMessage(replyJid, { text: `❌ Failed to fetch video: ${err.message}`, edit: statusMsg.key })
      }
      continue
    }
  }
})

function formatDuration(sec) {
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  return h > 0 ? `${h}h ${m}m ${s}s` : `${m}m ${s}s`
}

async function downloadVideo(info, qualityLabel) {
  const filePath = path.join('/tmp', `yt_${Date.now()}.mp4`)
  let quality = Quality.HighestVideo
  if (qualityLabel === '360') quality = Quality.LowestVideo
  else if (qualityLabel === '720') quality = Quality.HighestVideo
  else if (qualityLabel === '1080') quality = Quality.HighestVideo

  return new Promise((resolve, reject) => {
    yt.download(info, {
      quality,
      filter: { hasVideo: true, hasAudio: false }
    })
      .pipe(fs.createWriteStream(filePath))
      .on('finish', () => resolve(filePath))
      .on('error', reject)
  })
}

async function downloadAudio(info, level) {
  const filePath = path.join('/tmp', `yt_${Date.now()}.m4a`)
  const quality = level === 'high' ? Quality.HighestAudio : Quality.LowestAudio

  return new Promise((resolve, reject) => {
    yt.download(info, {
      quality,
      filter: { hasAudio: true, hasVideo: false }
    })
      .pipe(fs.createWriteStream(filePath))
      .on('finish', () => resolve(filePath))
      .on('error', reject)
  })
}
