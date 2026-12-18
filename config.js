import fs from 'fs'
import path from 'path'

const SETTINGS_FILE = path.join(process.cwd(), 'settings.json')

export const config = {
  botName: 'AKIRA MD',
  botLogo: 'https://raw.githubusercontent.com/charukamahesh922-collab/Queen-Rei/refs/heads/main/img/Gemini_Generated_Image.jpeg',
  ownerJid: '94773915764@s.whatsapp.net',
  sessionDir: './session',
  version: '1.0.0',
  prefix: '.',

  // ─── Status features ───
  autoViewStatus: true,
  autoReactStatus: true,
  statusReactEmoji: '❤️',
  statusReactEmojis: ['❤️', '🔥', '👍', '😍', '💯'],
  statusViewDelayMs: 1500,
  voiceDefault: true,
  groupWelcome: true,
  welcomeGroups: [],

  // ─── Auto-news ───
  newsGroupJid: '',
  newsIntervalMs: 5 * 60 * 1000,
  newsLimitPerSend: 3,
  newsAutoEnabled: true,
  antiDeleteDefault: false,

  // ─── TikTok ───
  tiktokGroupJid: '',

  // ─── Presence ───
  botPresence: 'unavailable',
  presenceAutoExpire: true,
  presenceExpireMs: 30 * 1000,
  presenceTypingMs: 5000,
  presenceOnlineIntervalMs: 8000,

  // ─── Auto-typing / recording ───
  autoTypingIndicator: true,
  autoRecordingIndicator: false,
  autoTypingDurationMs: 5000,

  // ─── Auto-react ───
  autoReactEnabled: true,
  ownerReactEmoji: '👑',
  reactPools: ['animals', 'flowers', 'food'],

  // ─── View-once ───
  viewOnceCapture: true,
  viewOnceForwardTo: 'owner'
}

try {
  if (fs.existsSync(SETTINGS_FILE)) {
    const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'))
    Object.assign(config, saved)
  }
} catch (err) {
  console.error('Failed to load settings.json:', err.message)
}

export function saveSettings() {
  const toSave = {
    autoViewStatus: config.autoViewStatus,
    autoReactStatus: config.autoReactStatus,
    statusReactEmoji: config.statusReactEmoji,
    statusReactEmojis: config.statusReactEmojis,
    statusViewDelayMs: config.statusViewDelayMs,
    newsGroupJid: config.newsGroupJid,
    newsAutoEnabled: config.newsAutoEnabled,
    tiktokGroupJid: config.tiktokGroupJid,
    botPresence: config.botPresence,
    presenceAutoExpire: config.presenceAutoExpire,
    presenceExpireMs: config.presenceExpireMs,
    presenceTypingMs: config.presenceTypingMs,
    presenceOnlineIntervalMs: config.presenceOnlineIntervalMs,
    autoTypingIndicator: config.autoTypingIndicator,
    autoRecordingIndicator: config.autoRecordingIndicator,
    autoTypingDurationMs: config.autoTypingDurationMs,
    autoReactEnabled: config.autoReactEnabled,
    ownerReactEmoji: config.ownerReactEmoji,
    reactPools: config.reactPools,
    viewOnceCapture: config.viewOnceCapture,
    viewOnceForwardTo: config.viewOnceForwardTo,
    welcomeGroups: config.welcomeGroups
  }
  try {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(toSave, null, 2))
  } catch (err) {
    console.error('Failed to save settings.json:', err.message)
  }
}
