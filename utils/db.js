// utils/db.js — ESM version
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { dirname } from "path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const DB_FILE = path.join(__dirname, "..", "data", "db.json");

let cache = null;

function load() {
    if (cache) return cache;
    try {
        if (fs.existsSync(DB_FILE)) {
            cache = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
        } else {
            cache = {};
        }
    } catch (e) {
        console.error("⚠️ db.json load error:", e.message);
        cache = {};
    }
    return cache;
}

function save() {
    try {
        const dir = path.dirname(DB_FILE);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(DB_FILE, JSON.stringify(cache || {}, null, 2), "utf8");
    } catch (e) {
        console.error("⚠️ db.json save error:", e.message);
    }
}

const db = {
    async get(key, defaultValue = null) {
        const data = load();
        return key in data ? data[key] : defaultValue;
    },
    async set(key, value) {
        const data = load();
        data[key] = value;
        save();
    },
    async del(key) {
        const data = load();
        delete data[key];
        save();
    },
    async all() {
        return load();
    }
};

export { db };
