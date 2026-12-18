import makeWASocket, { DisconnectReason, useMultiFileAuthState, Browsers } from '@whiskeysockets/baileys'
import qrcode from 'qrcode-terminal'
import fs from 'fs'
import { config } from './config.js'

function saveOwnerJid(jid) {
  const file = './config.js'
  let content = fs.readFileSync(file, 'utf8')
  content = content.replace(/ownerJid:\s*'[^']*'/, `ownerJid: '${jid}'`)
  fs.writeFileSync(file, content)
  config.ownerJid = jid
}

export async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState(config.sessionDir)

  const sock = makeWASocket({
    auth: state,
    browser: Browsers.ubuntu('Chrome'),
    syncFullHistory: false,
    markOnlineOnConnect: false,
    connectTimeoutMs: 30000,
    printQRInTerminal: false,
    retryRequestDelayMs: 5000,
    maxRetries: 5,
    defaultQueryTimeoutMs: 60000,
    generateHighQualityLinkPreview: false
  })

  sock.ev.on('creds.update', saveCreds)

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      console.log(`\n📱 Scan this QR to link ${config.botName}:\n`)
      qrcode.generate(qr, { small: true })
    }

    if (connection === 'open') {
      const botJid = sock.user.id.split(':')[0] + '@s.whatsapp.net'
      if (config.ownerJid !== botJid) {
        saveOwnerJid(botJid)
        console.log(`💾 Bot number saved to config.js: ${botJid}`)
      }
      console.log(`✅ ${config.botName} connected as ${botJid}`)

      try {
        await sock.sendPresenceUpdate('unavailable')
        console.log('🎭 Presence set to unavailable (offline)')
      } catch (err) {
        console.error('Presence update failed:', err.message)
      }
    }

    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode
      if (code !== DisconnectReason.loggedOut) {
        console.log('🔄 Reconnecting...')
        startBot()
      } else {
        console.log(`🚪 Logged out. Delete ${config.sessionDir} and re-scan QR.`)
      }
    }
  })

  return sock
}
