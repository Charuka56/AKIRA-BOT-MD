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
  const sock = makeWASocket({ auth: state, browser: Browsers.ubuntu('Chrome'), syncFullHistory: false })
  sock.ev.on('creds.update', saveCreds)

  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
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
    }

    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode
      if (code !== DisconnectReason.loggedOut) { console.log('🔄 Reconnecting...'); startBot() }
      else console.log(`🚪 Logged out. Delete ${config.sessionDir} and re-scan QR.`)
    }
  })
  return sock
}
