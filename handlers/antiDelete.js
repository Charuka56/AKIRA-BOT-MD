// handlers/antiDelete.js — ESM version
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { dirname } from "path";
import { downloadMediaMessage } from "@whiskeysockets/baileys";
import { config } from "../config.js";
import { db } from "../utils/db.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const TMP_DIR = "/tmp";
const CACHE_LIMIT = 500;          // max messages kept in memory
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

// msgId -> { msg, jid, sender, senderName, timestamp, type }
const cache = new Map();

// ─── Anti-delete ON/OFF helpers ───
function isEnabled(v) {
    if (v === true || v === 1) return true;
    const s = String(v ?? "").trim().toLowerCase();
    return s === "on" || s === "true" || s === "1";
}

async function getAntiDeleteEnabled() {
    try {
        const v = await db.get("antidelete", config.antiDeleteDefault);
        return isEnabled(v);
    } catch {
        return isEnabled(config.antiDeleteDefault);
    }
}

async function setAntiDeleteEnabled(on) {
    try {
        await db.set("antidelete", on ? "on" : "off");
    } catch (e) {
        console.error("⚠️ antidelete db set fail:", e.message);
    }
}

// ─── Message type detection ───
function detectType(msg) {
    const m = msg?.message || {};
    if (m.conversation || m.extendedTextMessage) return "text";
    if (m.imageMessage) return "image";
    if (m.videoMessage) return "video";
    if (m.audioMessage) return "audio";
    if (m.documentMessage) return "document";
    if (m.stickerMessage) return "sticker";
    if (m.ptvMessage) return "video";
    return "unknown";
}

function getText(msg) {
    const m = msg?.message || {};
    return (
        m.conversation ||
        m.extendedTextMessage?.text ||
        m.imageMessage?.caption ||
        m.videoMessage?.caption ||
        m.documentMessage?.caption ||
        ""
    );
}

// ─── Cache every incoming message ───
function cacheMessage(msg, jid) {
    try {
        if (!msg?.key?.id) return;
        const id = msg.key.id;
        const senderJid = msg.key.participant || msg.key.remoteJid;
        const senderNum = senderJid?.split("@")[0]?.split(":")[0] || "unknown";
        const senderName = msg.pushName || senderNum;
        const type = detectType(msg);

        cache.set(id, {
            msg,
            jid,
            sender: senderNum,
            senderName,
            type,
            timestamp: Date.now()
        });

        // Trim old entries
        if (cache.size > CACHE_LIMIT) {
            const firstKey = cache.keys().next().value;
            cache.delete(firstKey);
        }

        // TTL cleanup
        const now = Date.now();
        for (const [k, v] of cache.entries()) {
            if (now - v.timestamp > CACHE_TTL_MS) cache.delete(k);
        }
    } catch (e) {
        console.error("⚠️ antiDelete cache error:", e.message);
    }
}

// ─── Detect delete (REVOKE) ───
function getRevokedId(msg) {
    try {
        const protocol = msg?.message?.protocolMessage;
        if (!protocol) return null;
        // REVOKE = 0
        if (protocol.type === 0 || protocol.type === "REVOKE") {
            return protocol.key?.id || null;
        }
        return null;
    } catch {
        return null;
    }
}

// ─── Download media to temp file ───
function streamToFile(stream, filePath) {
    return new Promise((resolve, reject) => {
        const ws = fs.createWriteStream(filePath);
        stream.pipe(ws);
        ws.on("finish", resolve);
        ws.on("error", reject);
    });
}

async function downloadMedia(sock, msg, type) {
    try {
        const stream = await downloadMediaMessage(
            msg,
            "stream",
            {},
            { logger: console, reuploadRequest: sock.updateMediaMessage }
        );
        const extMap = {
            image: "jpg",
            video: "mp4",
            audio: "ogg",
            document: "bin",
            sticker: "webp"
        };
        const ext = extMap[type] || "bin";
        const tmpPath = path.join(TMP_DIR, `ad_${Date.now()}.${ext}`);
        await streamToFile(stream, tmpPath);
        return tmpPath;
    } catch (e) {
        console.error("⚠️ antiDelete media download fail:", e.message);
        return null;
    }
}

// ─── Main handler ───
async function handleAntiDelete(sock, msg, jid) {
    try {
        // 1. Cache every incoming message (not fromMe)
        if (!msg?.key?.fromMe) {
            cacheMessage(msg, jid);
        }

        // 2. Check if this message is a delete/revoke event
        const revokedId = getRevokedId(msg);
        if (!revokedId) return false;

        // 3. Check toggle
        const enabled = await getAntiDeleteEnabled();
        if (!enabled) return false;

        // 4. Look up original message
        const original = cache.get(revokedId);
        if (!original) {
            console.log(`🕳️ Anti-delete: original ${revokedId} not in cache`);
            return false;
        }

        const { msg: origMsg, sender, senderName, type } = original;
        const deletedByJid = msg.key.participant || msg.key.remoteJid;
        const deletedBy = deletedByJid?.split("@")[0]?.split(":")[0] || "unknown";

        const forwardJid = config.ownerJid;
        const detailText =
            `🗑️ *Message Deleted*\n` +
            `👤 Sender: ${senderName} (+${sender})\n` +
            `🗑️ Deleted by: +${deletedBy}\n` +
            `📝 Type: ${type}\n` +
            `🕒 Original: ${new Date(original.timestamp).toLocaleString("en-GB")}\n` +
            `🕒 Deleted: ${new Date().toLocaleString("en-GB")}`;

        const text = getText(origMsg);

        if (type === "text") {
            await sock.sendMessage(forwardJid, {
                text: `${detailText}\n\n💬 *Message:*\n${text || "(empty)"}`
            });
        } else {
            // Media types
            const tmpPath = await downloadMedia(sock, origMsg, type);
            const caption = `${detailText}${text ? `\n\n💬 *Caption:*\n${text}` : ""}`;

            if (tmpPath) {
                if (type === "image") {
                    await sock.sendMessage(forwardJid, { image: { url: tmpPath }, caption });
                } else if (type === "video") {
                    await sock.sendMessage(forwardJid, { video: { url: tmpPath }, caption });
                } else if (type === "audio") {
                    await sock.sendMessage(forwardJid, {
                        audio: { url: tmpPath },
                        mimetype: "audio/ogg; codecs=opus",
                        caption
                    });
                } else if (type === "document") {
                    const doc = origMsg.message?.documentMessage;
                    await sock.sendMessage(forwardJid, {
                        document: { url: tmpPath },
                        mimetype: doc?.mimetype || "application/octet-stream",
                        fileName: doc?.fileName || `deleted-${Date.now()}`,
                        caption
                    });
                } else if (type === "sticker") {
                    await sock.sendMessage(forwardJid, { sticker: { url: tmpPath } });
                    await sock.sendMessage(forwardJid, { text: detailText });
                }
                try { fs.unlinkSync(tmpPath); } catch {}
            } else {
                await sock.sendMessage(forwardJid, {
                    text: `${detailText}\n\n⚠️ (media could not be downloaded)`
                });
            }
        }

        console.log(`🗑️ Anti-delete forwarded: ${sender} → ${forwardJid}`);
        return true;
    } catch (e) {
        console.error("⚠️ Anti-delete error:", e.message);
        return false;
    }
}

export { handleAntiDelete, getAntiDeleteEnabled, setAntiDeleteEnabled };
