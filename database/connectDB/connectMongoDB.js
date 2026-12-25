module.exports = async function (uriConnect) {
	const mongoose = require("mongoose");
	mongoose.set('strictQuery', false);

	const threadModel = require("../models/mongodb/thread.js");
	const userModel = require("../models/mongodb/user.js");
	const dashBoardModel = require("../models/mongodb/userDashBoard.js");
	const globalModel = require("../models/mongodb/global.js");

	// --- Fast, diagnosable connect -------------------------------------------------
	// Default Mongoose waits 30s per server-selection attempt and silently retries
	// DNS/SRV lookups, which can stretch startup to ~10 min on a slow network or a
	// paused Atlas cluster. Bound every phase, retry once quickly, and log elapsed
	// time so a slow Atlas/network is obvious instead of a silent hang.
	// Override with env: MONGO_SERVER_SELECTION_MS, MONGO_CONNECT_MS.
	const serverSelectionTimeoutMS = parseInt(process.env.MONGO_SERVER_SELECTION_MS || "20000", 10);
	const connectTimeoutMS = parseInt(process.env.MONGO_CONNECT_MS || "15000", 10);
	const connectOpts = {
		serverSelectionTimeoutMS,
		connectTimeoutMS,
		socketTimeoutMS: 30000,
		maxPoolSize: 10,
		minPoolSize: 2,
		family: 4,
		// Keep command buffering OFF so a dead connection fails fast with a clear
		// error instead of queueing operations for 10s+ and looking "hung".
		bufferCommands: false
	};

	// Surface later drops instead of silently stalling.
	mongoose.connection.on("disconnected", () => {
		console.log("[MONGODB] connection disconnected — driver will reconnect in background");
	});
	mongoose.connection.on("reconnected", () => {
		console.log("[MONGODB] reconnected");
	});

	let lastErr = null;
	for (let attempt = 1; attempt <= 2; attempt++) {
		const t0 = Date.now();
		try {
			await mongoose.connect(uriConnect, connectOpts);
			lastErr = null;
			console.log(`[MONGODB] connected in ${((Date.now() - t0) / 1000).toFixed(2)}s (attempt ${attempt})`);
			break;
		} catch (err) {
			lastErr = err;
			console.log(`[MONGODB] connect attempt ${attempt} failed after ${((Date.now() - t0) / 1000).toFixed(2)}s: ${err && err.message ? err.message : err}`);
			try { await mongoose.disconnect(); } catch (_) {}
			if (attempt < 2) {
				console.log("[MONGODB] retrying in 1.5s... (if this repeats, check Atlas cluster status / network / IP allowlist)");
				await new Promise(r => setTimeout(r, 1500));
			}
		}
	}
	if (lastErr) throw lastErr;

	// Ensure indexes exist in the background (unique threadID/userID/key).
	// autoIndex is on by default; this just logs readiness without blocking.
	try {
		threadModel.init().catch(() => {});
		userModel.init().catch(() => {});
		globalModel.init().catch(() => {});
		dashBoardModel.init().catch(() => {});
	} catch (_) {}

	return {
		threadModel,
		userModel,
		dashBoardModel,
		globalModel
	};
};
