import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const DB_FILE = path.join(__dirname, 'sent_ids.json')

function load() {
  try {
    if (fs.existsSync(DB_FILE)) {
      return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))
    }
  } catch {}
  return {}
}

function save(data) {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2))
  } catch (e) {
    console.error('db.save error:', e.message)
  }
}

export const db = {
  get(key, fallback) {
    const data = load()
    return key in data ? data[key] : fallback
  },
  set(key, value) {
    const data = load()
    data[key] = value
    save(data)
  }
}
