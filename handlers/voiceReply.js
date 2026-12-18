// handlers/voiceReply.js — ESM version
import fs from "fs";
import path from "path";
import axios from "axios";
import { fileURLToPath } from "url";
import { dirname } from "path";
import { config } from "../config.js";
import { db } from "../utils/db.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

let replies = null;

function loadReplies() {
    if (replies) return replies;
    try {
        const file = path.join(__dirname, "..", "data", "voice-replies.json");
        const raw = fs.readFileSync(file, "utf8");
        const parsed = JSON.parse(raw);
        const rawReplies = parsed.replies || {};
        replies = {};
        for (const [k, v] of Object.entries(rawReplies)) {
            if (typeof v === "string" && v.trim()) {
                replies[k.trim().toLowerCase()] = v.trim();
            }
        }
    } catch (e) {
        console.error("⚠️ voice-replies.json load error:", e.message);
        replies = {};
    }
    return replies;
}

const audioCache = new Map();

async function fetchAudio(url) {
    if (audioCache.has(url)) return audioCache.get(url);
    try {
        const res = await axios.get(url, {
            responseType: "arraybuffer",
            timeout: 20000,
            headers: { "User-Agent": "Mozilla/5.0" }
        });
        const buf = Buffer.from(res.data);
        if (!buf.length) return null;

        audioCache.set(url, buf);
        if (audioCache.size > 50) {
            const first = audioCache.keys().next().value;
            audioCache.delete(first);
        }
        return buf;
    } catch (e) {
        console.error("⚠️ voice fetch fail:", e.message);
        return null;
    }
}

function isOwnerNumber(senderNum) {
    const configured = config.ownerNumber || [];
    const owners = Array.isArray(configured) ? configured : [configured];
    return owners
        .filter(Boolean)
        .map(n => String(n).replace(/\D/g, ""))
        .includes(senderNum);
}

function isEnabled(v) {
    if (v === true || v === 1) return true;
    const s = String(v ?? "").trim().toLowerCase();
    return s === "on" || s === "true" || s === "1";
}

// ─── Voice ON/OFF helpers (owner-only commands) ───
async function getVoiceEnabled() {
    try {
        const v = await db.get("voice", config.voiceDefault);
        return isEnabled(v);
    } catch {
        return isEnabled(config.voiceDefault);
    }
}

async function setVoiceEnabled(on) {
    try {
        await db.set("voice", on ? "on" : "off");
    } catch (e) {
        console.error("⚠️ voice db set fail:", e.message);
    }
}

async function maybeVoiceReply(sock, msg, jid) {
    try {
        if (!msg || !msg.message || !jid) return false;
        if (msg.key?.fromMe) return false;

        // Voice toggle check ("voice" key in db)
        const enabled = await getVoiceEnabled();
        if (!enabled) return false;

        // Skip owner messages — owner should NOT get voice replies
        const rawSender = msg.key?.participant || jid;
        const senderNum = String(rawSender).split("@")[0].split(":")[0].replace(/\D/g, "");
        if (isOwnerNumber(senderNum)) return false;

        const text = (
            msg.message?.conversation ||
            msg.message?.extendedTextMessage?.text ||
            ""
        ).trim().toLowerCase();
        if (!text) return false;

        const map = loadReplies();
        let url = map[text];

        if (!url) {
            for (const key of Object.keys(map)) {
                if (text === key || text.startsWith(key + " ") || text === key + "?") {
                    url = map[key];
                    break;
                }
            }
        }
        if (!url) return false;

        const audio = await fetchAudio(url);
        if (!audio) return false;

        await sock.sendMessage(jid, {
            audio,
            mimetype: "audio/mpeg",
            ptt: true
        }, { quoted: msg });

        console.log(`🔊 Voice reply: "${text}" → ${senderNum}`);
        return true;
    } catch (e) {
        console.error("⚠️ Voice reply error:", e.message);
        return false;
    }
}

export { maybeVoiceReply, getVoiceEnabled, setVoiceEnabled };
