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

// Helper: Calculate 30-day login elapsed & countdown info
function getCycleStats(keyData, now = new Date()) {
    if (!keyData.isUsed && !keyData.expiryDate && !keyData.activatedAt) {
        return {
            hasCycle: false,
            daysSinceLogin: 0,
            daysRemaining: 30,
            countdownText: "30 Days Full"
        };
    }

    const expiry = keyData.expiryDate ? new Date(keyData.expiryDate) : new Date(now.getTime() + THIRTY_DAYS_MS);
    const startDate = keyData.activatedAt
        ? new Date(keyData.activatedAt)
        : new Date(expiry.getTime() - THIRTY_DAYS_MS);

    const msElapsed = Math.max(0, now - startDate);
    const daysSinceLogin = Math.min(30, Math.floor(msElapsed / (1000 * 60 * 60 * 24)));

    const msLeft = expiry - now;
    const daysRemaining = msLeft > 0 ? Math.ceil(msLeft / (1000 * 60 * 60 * 24)) : 0;

    return {
        hasCycle: true,
        daysSinceLogin,
        daysRemaining,
        countdownText: msLeft > 0 ? `${daysRemaining} / 30 Days Left` : `0 / 30 Days Left`
    };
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

        if (keyData.manualExpire === true) {
            return res.status(403).json({
                status: "Expired",
                message: "Your subscription has been manually terminated."
            });
        }

        const now = new Date();

        // First-time activation: set 30-day expiry from current time
        if (!keyData.isUsed || keyData.deviceId === "" || keyData.deviceId === "null") {
            keyData.isUsed = true;
            keyData.deviceId = deviceId;
            keyData.activatedAt = now;
            keyData.expiryDate = new Date(now.getTime() + THIRTY_DAYS_MS);
            keyData.manualExpire = false;
            await keyData.save();
            return res.status(200).json({
                status: "Success",
                message: "Activated Successfully. Valid for 30 days.",
                daysSinceLogin: 0,
                daysRemaining: 30
            });
        }

        if (keyData.deviceId !== deviceId) {
            return res.status(403).json({ status: "Error", message: "Locked to another device!" });
        }

        if (keyData.expiryDate && now > new Date(keyData.expiryDate)) {
            const stats = getCycleStats(keyData, now);
            return res.status(403).json({
                status: "Expired",
                message: "Your subscription plan end please renew plan",
                daysSinceLogin: stats.daysSinceLogin,
                daysRemaining: 0
            });
        }

        // --- LAST 2 DAYS WARNING LOGIC ---
        const stats = getCycleStats(keyData, now);
        const daysLeft = stats.daysRemaining;
        const shouldShowWarning = noticeData ? noticeData.showWarning === true : true;

        let warningMsg = null;
        if (shouldShowWarning && daysLeft <= 2 && daysLeft > 0) {
            warningMsg = `Warning: Your subscription will expire in ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}. Please renew your plan.`;
        }

        return res.status(200).json({
            status: "Success",
            message: warningMsg || "Success",
            daysSinceLogin: stats.daysSinceLogin,
            daysRemaining: daysLeft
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

// --- 3. RENEW TOKEN ROUTE ---
app.get('/renew-token', async (req, res) => {
    const { token } = req.query;
    if (!token) return res.status(400).json({ status: "Error", message: "Token missing!" });

    try {
        const keyData = await Key.findOne({ token: token });
        if (!keyData) return res.status(404).json({ status: "Error", message: "Token not found" });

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

// --- 4. EXPIRE TOKEN ROUTE ---
app.get('/expire-token', async (req, res) => {
    const { token } = req.query;
    if (!token) return res.status(400).json({ status: "Error", message: "Token missing!" });

    try {
        const keyData = await Key.findOne({ token: token });
        if (!keyData) return res.status(404).json({ status: "Error", message: "Token not found" });

        keyData.manualExpire = true;
        await keyData.save();

        res.redirect('/admin');
    } catch (error) {
        res.status(500).send("Error: " + error.message);
    }
});

// --- 5. UPDATE DEVICE ID ROUTE ---
app.post('/update-device', async (req, res) => {
    const { token, deviceId } = req.body;
    if (!token) return res.status(400).send("Token missing!");

    try {
        const keyData = await Key.findOne({ token: token });
        if (!keyData) return res.status(404).send("Token not found");

        const cleanDeviceId = (deviceId || "").trim();
        keyData.deviceId = cleanDeviceId;
        keyData.isUsed = cleanDeviceId.length > 0;
        if (cleanDeviceId.length > 0 && !keyData.activatedAt) {
            keyData.activatedAt = new Date();
        }
        await keyData.save();

        res.redirect('/admin');
    } catch (error) {
        res.status(500).send("Error updating Device ID: " + error.message);
    }
});

// --- 6. UPDATE EXPIRY DATE ROUTE ---
app.post('/update-expiry', async (req, res) => {
    const { token, expiryDate } = req.body;
    if (!token || !expiryDate) return res.status(400).send("Token or Expiry Date missing!");

    try {
        const keyData = await Key.findOne({ token: token });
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

// --- 7. ADMIN DASHBOARD PANEL ---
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
                    .top-bar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; margin: 14px 0; }
                    #searchBox { padding: 9px 12px; width: 320px; max-width: 100%; border: 1px solid #bbb; border-radius: 5px; font-size: 14px; }
                    .table-wrap { overflow-x: auto; }
                    table { width: 100%; border-collapse: collapse; background: white; box-shadow: 0 2px 5px rgba(0,0,0,0.1); }
                    th, td { padding: 10px; border: 1px solid #ddd; text-align: left; vertical-align: middle; font-size: 13px; }
                    th { background-color: #007bff; color: white; }
                    tr:hover { background-color: #f8f9fa; }
                    .inline-form { display: flex; gap: 5px; align-items: center; }
                    .inline-form input { padding: 5px 7px; border: 1px solid #ccc; border-radius: 4px; font-size: 12px; }
                    .btn-save { color: white; background: #17a2b8; border: none; padding: 6px 10px; border-radius: 4px; cursor: pointer; font-size: 12px; }
                    .btn-expire { color: white; background: #dc3545; padding: 6px 10px; text-decoration: none; border-radius: 4px; margin-right: 5px; display: inline-block; font-size: 12px; }
                    .btn-renew { color: white; background: #28a745; padding: 6px 10px; text-decoration: none; border-radius: 4px; display: inline-block; font-size: 12px; }
                    .warn-badge { display: inline-block; margin-top: 4px; padding: 2px 6px; border-radius: 4px; background: #fff3cd; color: #856404; font-weight: bold; font-size: 11px; }
                </style>
            </head>
            <body>
                <h2>🔑 DMS Database - Token Manager</h2>
                <p>Search karein, Device ID ya Expiry Date change karein, 30-day login/countdown dekhein, aur token expire/renew karein.</p>
                <div class="top-bar">
                    <input type="text" id="searchBox" placeholder="🔍 Token, Device ID, Days ya Status search karein..." onkeyup="filterRows()" />
                    <span id="countLabel" style="font-size:13px; color:#555;">Total: ${keys.length}</span>
                </div>
                <div class="table-wrap">
                <table id="keysTable">
                    <tr>
                        <th>Token Name</th>
                        <th>Device ID (Change)</th>
                        <th>30-Day Login & Countdown</th>
                        <th>Current Status</th>
                        <th>Expiry Date (Change)</th>
                        <th>Quick Actions</th>
                    </tr>
        `;

        keys.forEach(k => {
            const stats = getCycleStats(k, now);
            const isTimeExpired = k.expiryDate && now > new Date(k.expiryDate);
            const isLast2Days = !k.manualExpire && !isTimeExpired && stats.hasCycle && stats.daysRemaining <= 2 && stats.daysRemaining > 0;

            let statusText = "Unused (Fresh)";
            if (k.manualExpire) statusText = "❌ Manually Expired";
            else if (isTimeExpired) statusText = "⌛ Time Expired";
            else if (k.isUsed) statusText = "✅ Active";

            const safeToken = escapeHtml(k.token);
            const safeDevice = escapeHtml(k.deviceId || "");
            const dateInputVal = toLocalInputValue(k.expiryDate);

            html += `
                <tr class="key-row">
                    <td><b>${safeToken}</b></td>
                    <td>
                        <form class="inline-form" method="POST" action="/update-device">
                            <input type="hidden" name="token" value="${safeToken}" />
                            <input type="text" name="deviceId" value="${safeDevice}" placeholder="Device ID" />
                            <button type="submit" class="btn-save">Save ID</button>
                        </form>
                    </td>
                    <td>
                        <div><b>Login/Active:</b> ${k.isUsed ? stats.daysSinceLogin + ' din hue' : 'Not started'}</div>
                        <div><b>Countdown:</b> ${stats.countdownText}</div>
                        ${isLast2Days ? `<span class="warn-badge">⚠️ Last ${stats.daysRemaining} ${stats.daysRemaining === 1 ? 'Day' : 'Days'} Warning</span>` : ''}
                    </td>
                    <td>${statusText}<br><small style="color:#666;">${k.expiryDate ? new Date(k.expiryDate).toLocaleString() : 'N/A'}</small></td>
                    <td>
                        <form class="inline-form" method="POST" action="/update-expiry">
                            <input type="hidden" name="token" value="${safeToken}" />
                            <input type="datetime-local" name="expiryDate" value="${dateInputVal}" required />
                            <button type="submit" class="btn-save">Set Date</button>
                        </form>
                    </td>
                    <td>
                        <a href="/expire-token?token=${encodeURIComponent(k.token)}" class="btn-expire" onclick="return confirm('Kya aap sach mein is token ko expire karna chahte hain?');">Expire Now</a>
                        <a href="/renew-token?token=${encodeURIComponent(k.token)}" class="btn-renew">Renew 30 Days</a>
                    </td>
                </tr>
            `;
        });

        html += `
                </table>
                </div>
                <script>
                    function filterRows() {
                        const q = document.getElementById('searchBox').value.toLowerCase().trim();
                        const rows = document.querySelectorAll('#keysTable tr.key-row');
                        let visible = 0;
                        rows.forEach(row => {
                            const text = row.innerText.toLowerCase();
                            const show = !q || text.includes(q);
                            row.style.display = show ? '' : 'none';
                            if (show) visible++;
                        });
                        document.getElementById('countLabel').innerText = 'Showing: ' + visible + ' / ' + rows.length;
                    }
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
