const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json());

// --- DATABASE CONNECTION ---
const dbURI = process.env.MONGO_URI || "mongodb+srv://pankajptl7089_db_user:Pankaj%40123@cluster0.8qgtvpi.mongodb.net/DMS_Database?retryWrites=true&w=majority";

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

        // First-time activation: set 30-day expiry from current time
        if (!keyData.isUsed || keyData.deviceId === "" || keyData.deviceId === "null") {
            keyData.isUsed = true;
            keyData.deviceId = deviceId;
            keyData.expiryDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
            keyData.manualExpire = false;
            await keyData.save();
            return res.status(200).json({
                status: "Success",
                message: "Activated Successfully. Valid for 30 days."
            });
        }

        if (keyData.deviceId !== deviceId) {
            return res.status(403).json({ status: "Error", message: "Locked to another device!" });
        }

        const now = new Date();
        if (keyData.expiryDate && now > new Date(keyData.expiryDate)) {
            return res.status(403).json({
                status: "Expired",
                message: "Your subscription plan end please renew plan"
            });
        }

        // --- WARNING LOGIC (3 Days or Less) ---
        const timeLeft = new Date(keyData.expiryDate) - now;
        const daysLeft = Math.ceil(timeLeft / (1000 * 60 * 60 * 24));
        const shouldShowWarning = noticeData ? noticeData.showWarning === true : true;

        let warningMsg = null;
        if (shouldShowWarning && daysLeft <= 3 && daysLeft > 0) {
            warningMsg = `Warning: Your subscription will expire in ${daysLeft} days. Please renew your plan.`;
        }

        return res.status(200).json({
            status: "Success",
            message: warningMsg || "Success",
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

        keyData.expiryDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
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

// --- 5. ADMIN DASHBOARD PANEL ---
app.get('/admin', async (req, res) => {
    try {
        const keys = await Key.find({});
        let html = `
            <html>
            <head>
                <title>DMS Admin Panel</title>
                <style>
                    body { font-family: Arial, sans-serif; margin: 20px; background: #f4f4f9; }
                    h2 { color: #333; }
                    table { width: 100%; border-collapse: collapse; background: white; margin-top: 20px; box-shadow: 0 2px 5px rgba(0,0,0,0.1); }
                    th, td { padding: 12px; border: 1px solid #ddd; text-align: left; }
                    th { background-color: #007bff; color: white; }
                    tr:hover { background-color: #f1f1f1; }
                    .btn-expire { color: white; background: #dc3545; padding: 6px 12px; text-decoration: none; border-radius: 4px; margin-right: 5px; display: inline-block; }
                    .btn-renew { color: white; background: #28a745; padding: 6px 12px; text-decoration: none; border-radius: 4px; display: inline-block; }
                </style>
            </head>
            <body>
                <h2>🔑 DMS Database - Token Manager</h2>
                <p>Yahan se aap apne saare tokens manage kar sakte hain, bina MongoDB khole.</p>
                <table>
                    <tr>
                        <th>Token Name</th>
                        <th>Device ID</th>
                        <th>Current Status</th>
                        <th>Expiry Date</th>
                        <th>Actions</th>
                    </tr>
        `;

        keys.forEach(k => {
            let statusText = "Unused (Fresh)";
            if (k.manualExpire) statusText = "❌ Manually Expired";
            else if (k.isUsed) statusText = "✅ Active";

            html += `
                <tr>
                    <td><b>${k.token}</b></td>
                    <td>${k.deviceId || '<span style="color:gray;">Not connected yet</span>'}</td>
                    <td>${statusText}</td>
                    <td>${k.expiryDate ? new Date(k.expiryDate).toLocaleString() : 'N/A'}</td>
                    <td>
                        <a href="/expire-token?token=${k.token}" class="btn-expire" onclick="return confirm('Kya aap sach mein is token ko expire karna chahte hain?');">Expire Now</a>
                        <a href="/renew-token?token=${k.token}" class="btn-renew">Renew 30 Days</a>
                    </td>
                </tr>
            `;
        });

        html += `
                </table>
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
