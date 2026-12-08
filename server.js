const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// --- DATABASE CONNECTION ---
const dbURI = process.env.MONGO_URI || "mongodb+srv://pankajptl7089_db_user:Pankaj%40123@cluster0.8qgtvpi.mongodb.net/DMS_Database?retryWrites=true&w=majority";

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

let connPromise = null;
async function connectDB() {
    if (mongoose.connection.readyState === 1) return;
    if (!connPromise) {
        connPromise = mongoose.connect(dbURI).catch(err => {
            connPromise = null;
            throw err;
        });
    }
    return connPromise;
}

app.use(async (req, res, next) => {
    try {
        await connectDB();
        next();
    } catch (error) {
        res.status(500).json({ error: "Database Connection Error: " + error.message });
    }
});

// --- SCHEMAS ---
const KeySchema = new mongoose.Schema({
    token: { type: String, required: true, unique: true },
    deviceId: { type: String, default: "" },
    isUsed: { type: Boolean, default: false },
    activatedAt: { type: Date },
    lastSeen: { type: Date },
    expiryDate: { type: Date },
    manualExpire: { type: Boolean, default: false }
});
const Key = mongoose.model('Key', KeySchema, 'keys');

const NoticeSchema = new mongoose.Schema({
    isBlock: { type: Boolean, default: false },
    noticeMsg: { type: String, default: "Your subscription plan end please renew plan" },
    showWarning: { type: Boolean, default: true }
});
const Notice = mongoose.model('Notice', NoticeSchema, 'app_notice');

function toLocalInputValue(dateVal) {
    if (!dateVal) return "";
    const d = new Date(dateVal);
    if (isNaN(d.getTime())) return "";
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function escapeHtml(str = "") {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function getKeyMetrics(k, now = new Date()) {
    const startRef = k.activatedAt
        ? new Date(k.activatedAt)
        : (k.expiryDate ? new Date(new Date(k.expiryDate).getTime() - THIRTY_DAYS_MS) : null);

    const usedDays = (k.isUsed && startRef)
        ? Math.min(30, Math.max(0, Math.floor((now - startRef) / DAY_MS)))
        : 0;

    const msLeft = k.expiryDate ? (new Date(k.expiryDate) - now) : 0;
    const daysLeft = msLeft > 0 ? Math.ceil(msLeft / DAY_MS) : 0;
    const planProgress = `${usedDays} days out of 30`;

    return { usedDays, daysLeft, planProgress };
}

// --- HELPER: VERIFY TOKEN HANDLER (GET & POST) ---
async function handleVerifyToken(req, res) {
    const token = req.query.token || (req.body && req.body.token);
    const deviceId = req.query.deviceId || (req.body && req.body.deviceId);

    if (!token || !deviceId) {
        return res.status(400).json({ status: "Error", message: "Parameters missing!" });
    }

    try {
        const keyData = await Key.findOne({ token: token });
        const noticeData = await Notice.findOne();

        if (!keyData) {
            return res.status(404).json({ status: "Error", message: "Invalid Token" });
        }

        const now = new Date();
        keyData.lastSeen = now;

        if (keyData.manualExpire === true) {
            await keyData.save();
            return res.status(403).json({
                status: "Expired",
                message: "Your subscription has been manually terminated."
            });
        }

        // First-time activation: 30 days
        if (!keyData.isUsed || keyData.deviceId === "" || keyData.deviceId === "null") {
            keyData.isUsed = true;
            keyData.deviceId = deviceId;
            keyData.activatedAt = now;
            keyData.expiryDate = new Date(now.getTime() + THIRTY_DAYS_MS);
            keyData.manualExpire = false;
            await keyData.save();
            return res.status(200).json({
                status: "Success",
                message: "Activated Successfully. Valid for 30 days (0 days out of 30).",
                usedDays: 0,
                daysRemaining: 30,
                planProgress: "0 days out of 30"
            });
        }

        if (keyData.deviceId !== deviceId) {
            await keyData.save();
            return res.status(403).json({ status: "Error", message: "Locked to another device!" });
        }

        if (keyData.expiryDate && now > new Date(keyData.expiryDate)) {
            await keyData.save();
            const metrics = getKeyMetrics(keyData, now);
            return res.status(403).json({
                status: "Expired",
                message: `Your subscription plan end please renew plan (${metrics.planProgress})`,
                usedDays: metrics.usedDays,
                daysRemaining: 0,
                planProgress: metrics.planProgress
            });
        }

        await keyData.save();

        // --- LAST 2 DAYS WARNING LOGIC ---
        const metrics = getKeyMetrics(keyData, now);
        const daysLeft = metrics.daysLeft;
        const shouldShowWarning = noticeData ? noticeData.showWarning === true : true;

        let responseMessage = `Active (${metrics.planProgress})`;
        if (shouldShowWarning && daysLeft <= 2 && daysLeft > 0) {
            responseMessage = `Warning: Your subscription will expire in ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} (${metrics.planProgress}). Please renew your plan.`;
        }

        return res.status(200).json({
            status: "Success",
            message: responseMessage,
            usedDays: metrics.usedDays,
            daysRemaining: daysLeft,
            planProgress: metrics.planProgress
        });

    } catch (error) {
        return res.status(500).json({ status: "Error", message: "Server Error: " + error.message });
    }
}

// --- 1. CHECK APP STATUS ---
app.get('/check-status', async (req, res) => {
    try {
        let statusData = await Notice.findOne();
        if (!statusData) return res.json({ isBlock: false, noticeMsg: "", showWarning: true });
        res.json(statusData);
    } catch (error) {
        res.status(500).json({ error: "Database Error" });
    }
});

// --- 2. VERIFY TOKEN (GET & POST) ---
app.get('/verify-token', handleVerifyToken);
app.post('/verify-token', handleVerifyToken);

// --- 3. ADD KEY ---
app.post('/add-key', async (req, res) => {
    const newToken = (req.body.newToken || "").trim();
    if (!newToken) return res.status(400).send("Key name required!");

    try {
        const exists = await Key.findOne({ token: newToken });
        if (exists) return res.status(400).send("Key already exists!");

        await Key.create({ token: newToken });
        res.redirect('/admin');
    } catch (error) {
        res.status(500).send("Error adding key: " + error.message);
    }
});

// --- 4. RENAME TOKEN ---
app.post('/rename-token', async (req, res) => {
    const oldToken = (req.body.oldToken || "").trim();
    const newToken = (req.body.newToken || "").trim();
    if (!oldToken || !newToken) return res.status(400).send("Old and new token names required!");

    try {
        if (oldToken !== newToken) {
            const duplicate = await Key.findOne({ token: newToken });
            if (duplicate) return res.status(400).send("New key name already exists!");
        }

        const keyData = await Key.findOne({ token: oldToken });
        if (!keyData) return res.status(404).send("Token not found");

        keyData.token = newToken;
        await keyData.save();
        res.redirect('/admin');
    } catch (error) {
        res.status(500).send("Error renaming token: " + error.message);
    }
});

// --- 5. RENEW TOKEN (30 DAYS) ---
app.get('/renew-token', async (req, res) => {
    const { token } = req.query;
    if (!token) return res.status(400).send("Token missing!");

    try {
        const keyData = await Key.findOne({ token });
        if (!keyData) return res.status(404).send("Token not found");

        const now = new Date();
        keyData.activatedAt = now;
        keyData.expiryDate = new Date(now.getTime() + THIRTY_DAYS_MS);
        keyData.manualExpire = false;
        await keyData.save();

        res.redirect('/admin');
    } catch (error) {
        res.status(500).send("Error: " + error.message);
    }
});

// --- 6. EXPIRE TOKEN NOW ---
app.get('/expire-token', async (req, res) => {
    const { token } = req.query;
    if (!token) return res.status(400).send("Token missing!");

    try {
        const keyData = await Key.findOne({ token });
        if (!keyData) return res.status(404).send("Token not found");

        keyData.manualExpire = true;
        await keyData.save();

        res.redirect('/admin');
    } catch (error) {
        res.status(500).send("Error: " + error.message);
    }
});

// --- 6B. ENABLE / UNEXPIRE TOKEN IMMEDIATELY ---
app.get('/enable-token', async (req, res) => {
    const { token } = req.query;
    if (!token) return res.status(400).send("Token missing!");

    try {
        const keyData = await Key.findOne({ token });
        if (!keyData) return res.status(404).send("Token not found");

        const now = new Date();
        keyData.manualExpire = false;
        if (!keyData.expiryDate || new Date(keyData.expiryDate) <= now) {
            keyData.expiryDate = new Date(now.getTime() + THIRTY_DAYS_MS);
            if (!keyData.activatedAt) {
                keyData.activatedAt = now;
            }
        }
        await keyData.save();

        res.redirect('/admin');
    } catch (error) {
        res.status(500).send("Error enabling token: " + error.message);
    }
});

// --- 7. UPDATE DEVICE ID (EMPTY = RESET) ---
app.post('/update-device', async (req, res) => {
    const { token, deviceId } = req.body;
    if (!token) return res.status(400).send("Token missing!");

    try {
        const keyData = await Key.findOne({ token });
        if (!keyData) return res.status(404).send("Token not found");

        const cleanId = (deviceId || "").trim();
        keyData.deviceId = cleanId;
        keyData.isUsed = cleanId.length > 0;
        if (cleanId.length > 0 && !keyData.activatedAt) {
            keyData.activatedAt = new Date();
        }
        if (cleanId.length === 0) {
            keyData.activatedAt = undefined;
        }
        await keyData.save();

        res.redirect('/admin');
    } catch (error) {
        res.status(500).send("Error updating Device ID: " + error.message);
    }
});

// --- 8. SET EXPIRY BY DAYS ---
app.post('/set-days', async (req, res) => {
    const { token, days } = req.body;
    const numDays = Number(days);
    if (!token || Number.isNaN(numDays)) return res.status(400).send("Valid token and days required!");

    try {
        const keyData = await Key.findOne({ token });
        if (!keyData) return res.status(404).send("Token not found");

        const now = new Date();
        const newExpiry = new Date(now.getTime() + numDays * DAY_MS);
        keyData.expiryDate = newExpiry;
        if (!keyData.activatedAt) {
            keyData.activatedAt = now;
        }
        keyData.manualExpire = newExpiry <= now ? keyData.manualExpire : false;
        await keyData.save();

        res.redirect('/admin');
    } catch (error) {
        res.status(500).send("Error setting days: " + error.message);
    }
});

// --- 9. UPDATE EXPIRY BY DATE/TIME ---
app.post('/update-expiry', async (req, res) => {
    const { token, expiryDate } = req.body;
    if (!token || !expiryDate) return res.status(400).send("Token or Expiry Date missing!");

    try {
        const keyData = await Key.findOne({ token });
        if (!keyData) return res.status(404).send("Token not found");

        const parsedDate = new Date(expiryDate);
        if (isNaN(parsedDate.getTime())) return res.status(400).send("Invalid date format!");

        keyData.expiryDate = parsedDate;
        if (!keyData.activatedAt) {
            keyData.activatedAt = new Date(parsedDate.getTime() - THIRTY_DAYS_MS);
        }
        if (parsedDate > new Date()) {
            keyData.manualExpire = false;
        }
        await keyData.save();

        res.redirect('/admin');
    } catch (error) {
        res.status(500).send("Error updating Expiry Date: " + error.message);
    }
});

// --- 10. ADMIN DASHBOARD PANEL ---
app.get('/admin', async (req, res) => {
    try {
        const keys = await Key.find({});
        const now = new Date();

        let html = `
            <html>
            <head>
                <title>DMS Admin Panel</title>
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <style>
                    body { font-family: Arial, sans-serif; margin: 16px; background: #f4f4f9; color: #222; }
                    h2 { color: #333; margin-bottom: 6px; }
                    .toolbar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; margin: 12px 0; }
                    .add-form { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
                    .add-form input, #searchBox { padding: 8px 10px; border: 1px solid #bbb; border-radius: 5px; font-size: 13px; }
                    #searchBox { width: 280px; max-width: 100%; }
                    .btn-add { background: #0d6efd; color: white; border: none; padding: 8px 14px; border-radius: 5px; cursor: pointer; font-weight: bold; }
                    .table-wrap { overflow-x: auto; }
                    table { width: 100%; border-collapse: collapse; background: white; box-shadow: 0 2px 5px rgba(0,0,0,0.1); }
                    th, td { padding: 9px; border: 1px solid #ddd; text-align: left; vertical-align: middle; font-size: 12.5px; }
                    th { background-color: #007bff; color: white; }
                    tr:hover { background-color: #f8f9fa; }
                    .row-form { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; margin-bottom: 4px; }
                    .row-form input[type="text"], .row-form input[type="number"], .row-form input[type="datetime-local"] { padding: 4px 6px; border: 1px solid #ccc; border-radius: 4px; font-size: 12px; }
                    .btn-sm { border: none; color: white; padding: 5px 8px; border-radius: 4px; cursor: pointer; text-decoration: none; font-size: 11.5px; display: inline-block; }
                    .btn-blue { background: #0d6efd; }
                    .btn-teal { background: #17a2b8; }
                    .btn-red { background: #dc3545; }
                    .btn-green { background: #28a745; }
                    .btn-amber { background: #d97706; }
                    .warn-badge { display: inline-block; margin-top: 3px; padding: 2px 6px; border-radius: 4px; background: #fff3cd; color: #856404; font-weight: bold; font-size: 11px; }
                </style>
            </head>
            <body>
                <h2>🔑 DMS Database - Token Manager</h2>
                <p>Yahan se aap nayi key add kar sakte hain, token ya device ID rename/update kar sakte hain, used days aur last seen dekh sakte hain, aur days ya date/time se expiry badal sakte hain.</p>

                <div class="toolbar">
                    <form class="add-form" method="POST" action="/add-key">
                        <input type="text" name="newToken" placeholder="New key name (e.g. UserKey_01)" required />
                        <button type="submit" class="btn-add">+ Add Key</button>
                    </form>
                    <div style="display:flex; gap:10px; align-items:center;">
                        <input type="text" id="searchBox" placeholder="🔍 Token, Device ID ya Status search..." oninput="filterRows()" onkeyup="filterRows()" />
                        <span id="countLabel" style="font-size:12.5px; color:#555;">Total: ${keys.length}</span>
                    </div>
                </div>

                <div class="table-wrap">
                <table id="keysTable">
                    <tr>
                        <th>Token Name</th>
                        <th>Device ID</th>
                        <th>Current Status</th>
                        <th>Used Days</th>
                        <th>Last Seen</th>
                        <th>Expiry Date</th>
                        <th>Actions</th>
                    </tr>
        `;

        keys.forEach(k => {
            const isDateExpired = k.expiryDate && now > new Date(k.expiryDate);
            const metrics = getKeyMetrics(k, now);
            const isLast2Days = !k.manualExpire && !isDateExpired && k.isUsed && metrics.daysLeft <= 2 && metrics.daysLeft > 0;

            let statusText = "Unused (Fresh)";
            if (k.manualExpire) statusText = "❌ Manually Expired";
            else if (isDateExpired) statusText = "⌛ Date Expired";
            else if (k.isUsed) statusText = "✅ Active";

            const safeToken = escapeHtml(k.token);
            const safeDevice = escapeHtml(k.deviceId || "");
            const dateInputVal = toLocalInputValue(k.expiryDate);
            const lastSeenText = k.lastSeen ? new Date(k.lastSeen).toLocaleString() : "Never";
            const expiryText = k.expiryDate ? new Date(k.expiryDate).toLocaleString() : "N/A";

            const toggleActionBtn = k.manualExpire
                ? `<a href="/enable-token?token=${encodeURIComponent(k.token)}" class="btn-sm btn-amber" onclick="return confirm('Kya aap is token ko turant dobara chalu karna chahte hain?');">Enable Now</a>`
                : `<a href="/expire-token?token=${encodeURIComponent(k.token)}" class="btn-sm btn-red" onclick="return confirm('Kya aap sach mein is token ko expire karna chahte hain?');">Expire Now</a>`;

            html += `
                <tr class="key-row">
                    <td>
                        <form class="row-form" method="POST" action="/rename-token">
                            <input type="hidden" name="oldToken" value="${safeToken}" />
                            <input type="text" name="newToken" value="${safeToken}" style="width:110px;" required />
                            <button type="submit" class="btn-sm btn-blue">Rename</button>
                        </form>
                    </td>
                    <td>
                        <form class="row-form" method="POST" action="/update-device">
                            <input type="hidden" name="token" value="${safeToken}" />
                            <input type="text" name="deviceId" value="${safeDevice}" placeholder="Device ID (empty = reset)" style="width:155px;" />
                            <button type="submit" class="btn-sm btn-teal">Save ID</button>
                        </form>
                    </td>
                    <td>
                        ${statusText}
                        ${isLast2Days ? `<br><span class="warn-badge">⚠️ Last ${metrics.daysLeft} ${metrics.daysLeft === 1 ? 'Day' : 'Days'} Warning</span>` : ''}
                    </td>
                    <td>${metrics.usedDays} din (${escapeHtml(metrics.planProgress)})</td>
                    <td>${escapeHtml(lastSeenText)}</td>
                    <td>${escapeHtml(expiryText)}</td>
                    <td>
                        <div class="row-form">
                            ${toggleActionBtn}
                            <a href="/renew-token?token=${encodeURIComponent(k.token)}" class="btn-sm btn-green">Renew 30 Days</a>
                        </div>
                        <form class="row-form" method="POST" action="/set-days">
                            <input type="hidden" name="token" value="${safeToken}" />
                            <input type="number" name="days" value="${metrics.daysLeft}" style="width:52px;" />
                            <button type="submit" class="btn-sm btn-teal">Set</button>
                        </form>
                        <form class="row-form" method="POST" action="/update-expiry">
                            <input type="hidden" name="token" value="${safeToken}" />
                            <input type="datetime-local" name="expiryDate" value="${dateInputVal}" required />
                            <button type="submit" class="btn-sm btn-teal">Save Date</button>
                        </form>
                    </td>
                </tr>
            `;
        });

        html += `
                </table>
                </div>
                <script>
                    function filterRows() {
                        const inputEl = document.getElementById('searchBox');
                        if (!inputEl) return;
                        const q = inputEl.value.toLowerCase().trim();
                        const rows = document.querySelectorAll('#keysTable tr.key-row');
                        let visible = 0;

                        rows.forEach(row => {
                            let rowText = (row.innerText || "").toLowerCase();
                            row.querySelectorAll('input').forEach(inp => {
                                if (inp.type !== 'hidden' && inp.value) {
                                    rowText += " " + inp.value.toLowerCase();
                                }
                            });

                            const show = !q || rowText.includes(q);
                            row.style.display = show ? '' : 'none';
                            if (show) visible++;
                        });

                        const countEl = document.getElementById('countLabel');
                        if (countEl) {
                            countEl.innerText = 'Showing: ' + visible + ' / ' + rows.length;
                        }
                    }

                    document.addEventListener('DOMContentLoaded', () => {
                        const box = document.getElementById('searchBox');
                        if (box) {
                            box.addEventListener('input', filterRows);
                            box.addEventListener('keyup', filterRows);
                        }
                    });
                </script>
            </body>
            </html>
        `;
        res.send(html);
    } catch (error) {
        res.status(500).send("Admin Panel Error: " + error.message);
    }
});

app.get('/', (req, res) => {
    res.send("Auth Server is Live!");
});

const PORT = process.env.PORT || 10000;
app.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));
