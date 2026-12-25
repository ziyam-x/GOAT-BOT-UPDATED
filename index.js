/**
 * Created by xalman
 *repository: https://github.com/maybe-nx/GOAT-BOT-UPDATED
 * NX GOAT-BOT-UPDATED - Web Control Panel
 * Configure dashboard access in local config.json; no .env file is required.
 */

const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");
const vm = require("vm");
const crypto = require("crypto");
const express = require("express");
const log = require("./logger/log.js");
const { loadRuntimeConfig, applyRuntimeConfigToEnv } = require("./func/runtimeConfig");

const runtimeConfig = loadRuntimeConfig();
applyRuntimeConfigToEnv(runtimeConfig);
const ROOT = __dirname;
const PORT = Number(process.env.PORT || runtimeConfig.dashBoard?.port || 3000);
// Dashboard editing stays read-only until a strong password is set in config.json.
const PANEL_PASSWORD = process.env.DASHBOARD_PANEL_PASSWORD || runtimeConfig.dashBoard?.adminKey || "";
const HOT_FILE = ".dashboard-hot.js";
const LOG_LIMIT = 1500;
const MAX_FILE_SIZE = 2 * 1024 * 1024;
const ACCOUNT_FILES = ["account.txt", "account2.txt"];

/* =========================================================
 * LOG BUFFER
 * ======================================================= */

const logBuffer = [];
const sseClients = new Set();
let logId = 0;

const stripAnsi = s => String(s).replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, "");

function classify(plain, isErr) {
	if (/\bERROR\b|\bERR\b|FATAL|Unhandled|Uncaught|TypeError|ReferenceError|SyntaxError|EADDRINUSE|❌|✖/i.test(plain))
		return "err";
	if (/\bWARN\b|WARNING|⚠/i.test(plain))
		return "warn";
	return isErr ? "err" : "info";
}

const failedAccounts = new Set();

function pushLog(line, isErr) {
	if (line.length > 4000)
		line = line.slice(0, 4000) + " ...";
	const plain = stripAnsi(line);
	const entry = { id: ++logId, t: Date.now(), lv: classify(plain, isErr), line };
	logBuffer.push(entry);
	if (logBuffer.length > LOG_LIMIT)
		logBuffer.shift();

	const m = plain.match(/Marked (account2?\.txt) as failed/i);
	if (m)
		failedAccounts.add(m[1].toLowerCase());

	const payload = "id: " + entry.id + "\nevent: log\ndata: " + JSON.stringify(entry) + "\n\n";
	for (const res of sseClients) {
		try { res.write(payload); }
		catch (e) { sseClients.delete(res); }
	}
}

function webLog(msg) {
	console.log(msg);
	pushLog("[WEB] " + msg, false);
}

function pipeLines(stream, isErr) {
	let rest = "";
	stream.setEncoding("utf8");
	stream.on("data", chunk => {
		(isErr ? process.stderr : process.stdout).write(chunk);
		rest += chunk;
		const parts = rest.split("\n");
		rest = parts.pop();
		if (rest.length > 20000)
			rest = rest.slice(-20000);
		for (let p of parts) {
			p = p.replace(/\r+$/, "");
			const i = p.lastIndexOf("\r");
			if (i !== -1)
				p = p.slice(i + 1);
			if (p.trim() !== "")
				pushLog(p, isErr);
		}
	});
	stream.on("end", () => {
		if (rest.trim() !== "")
			pushLog(rest, isErr);
		rest = "";
	});
}

/* =========================================================
 * HOT-RELOAD AGENT
 * ======================================================= */

function hotPreload() {
	if (typeof process.send !== "function")
		return;
	const path = require("path");
	const fs = require("fs");
	const ROOT = process.cwd();

	const reply = (id, data) => {
		try { process.send(Object.assign({ type: "hot-result", id }, data)); }
		catch (e) { }
	};
	const removeAll = (arr, value) => {
		for (let i = arr.length - 1; i >= 0; i--)
			if (arr[i] === value) arr.splice(i, 1);
	};
	const replaceInPlace = (target, src) => {
		for (const k of Object.keys(target)) delete target[k];
		Object.assign(target, src);
	};

	async function reloadScript(rel) {
		const GoatBot = global.GoatBot;
		if (!GoatBot || !global.db || !GoatBot.commands)
			return { ok: false, notReady: true, error: "Bot is still starting up" };

		const norm = String(rel).split("\\").join("/");
		const m = norm.match(/^scripts\/(cmds|events)\/([^/]+\.js)$/);
		if (!m)
			return { ok: false, error: "Not a command/event file" };

		const folder = m[1], file = m[2];
		const isCmd = folder === "cmds";
		const text = isCmd ? "command" : "event command";
		const setMap = isCmd ? "commands" : "eventCommands";
		const filesKey = isCmd ? "commandFilesPath" : "eventCommandsFilesPath";
		const unloadKey = isCmd ? "commandUnload" : "commandEventUnload";
		const typeEnv = isCmd ? "envCommands" : "envEvents";
		const configCommands = GoatBot.configCommands || {};
		const fullPath = path.normalize(path.join(ROOT, norm));

		if (file.endsWith("eg.js"))
			return { ok: true, message: "Example file - the bot never loads these" };
		if (/dev\.js$/.test(file) && process.env.NODE_ENV !== "development")
			return { ok: true, message: "dev.js files only load in development mode" };
		if (Array.isArray(configCommands[unloadKey]) && configCommands[unloadKey].includes(file))
			return { ok: true, message: file + " is in the unload list, so it was saved but not loaded" };

		const list = GoatBot[filesKey];
		const oldEntry = list.find(x => path.normalize(x.filePath) === fullPath) || null;
		const oldName = oldEntry ? oldEntry.commandName[0] : null;

		const key = require.resolve(fullPath);
		const oldCache = require.cache[key];
		const restoreCache = () => { if (oldCache) require.cache[key] = oldCache; else delete require.cache[key]; };
		const fail = msg => { restoreCache(); return { ok: false, error: msg }; };

		delete require.cache[key];
		let command;
		try { command = require(fullPath); }
		catch (err) {
			restoreCache();
			let msg = err && err.message ? err.message : String(err);
			if (err && err.code === "MODULE_NOT_FOUND")
				msg += " (missing package? add it to package.json and redeploy)";
			return { ok: false, error: msg };
		}

		const cfg = command && command.config;
		if (!cfg) return fail("config of " + text + " is undefined");
		if (!cfg.category) return fail("category of " + text + " is undefined");
		if (!cfg.name) return fail("name of " + text + " is undefined");
		if (typeof command.onStart !== "function") return fail("onStart of " + text + " must be a function");

		const name = cfg.name;
		const lname = name.toLowerCase();
		const sameFile = oldName && oldName.toLowerCase() === lname;
		if (GoatBot[setMap].has(lname) && !sameFile)
			return fail(text + ' "' + name + '" already exists in another file');

		const validAliases = [];
		if (cfg.aliases) {
			if (!Array.isArray(cfg.aliases)) return fail('"config.aliases" must be an array');
			for (const alias of cfg.aliases) {
				if (cfg.aliases.filter(x => x === alias).length > 1)
					return fail('alias "' + alias + '" is duplicated');
				const owner = GoatBot.aliases.get(alias);
				if (owner && owner !== oldName)
					return fail('alias "' + alias + '" is already used by "' + owner + '"');
				validAliases.push(alias);
			}
		}

		if (cfg.envGlobal && typeof cfg.envGlobal === "object" && !Array.isArray(cfg.envGlobal)) {
			if (!configCommands.envGlobal) configCommands.envGlobal = {};
			for (const k of Object.keys(cfg.envGlobal))
				if (configCommands.envGlobal[k] === undefined) configCommands.envGlobal[k] = cfg.envGlobal[k];
		}
		if (cfg.envConfig && typeof cfg.envConfig === "object" && !Array.isArray(cfg.envConfig)) {
			if (!configCommands[typeEnv]) configCommands[typeEnv] = {};
			if (!configCommands[typeEnv][name]) configCommands[typeEnv][name] = {};
			for (const [k, v] of Object.entries(cfg.envConfig))
				if (configCommands[typeEnv][name][k] === undefined) configCommands[typeEnv][name][k] = v;
		}

		if (command.onLoad) {
			if (typeof command.onLoad !== "function") return fail('"onLoad" must be a function');
			try {
				await command.onLoad({
					api: GoatBot.fcaApi,
					threadModel: global.db.threadModel,
					userModel: global.db.userModel,
					dashBoardModel: global.db.dashBoardModel,
					globalModel: global.db.globalModel,
					threadsData: global.db.threadsData,
					usersData: global.db.usersData,
					dashBoardData: global.db.dashBoardData,
					globalData: global.db.globalData
				});
			}
			catch (err) { return fail("onLoad failed: " + (err && err.message ? err.message : String(err))); }
		}

		if (oldEntry) {
			GoatBot[setMap].delete(oldName.toLowerCase());
			for (const a of oldEntry.commandName.slice(1))
				if (GoatBot.aliases.get(a) === oldName) GoatBot.aliases.delete(a);
			for (const k of ["onChat", "onEvent", "onAnyEvent"])
				if (Array.isArray(GoatBot[k])) removeAll(GoatBot[k], oldName);
			GoatBot.onFirstChat = (GoatBot.onFirstChat || []).filter(i => i.commandName !== oldName);
			const idx = list.indexOf(oldEntry);
			if (idx !== -1) list.splice(idx, 1);
		}

		command.location = fullPath;
		for (const alias of validAliases) GoatBot.aliases.set(alias, name);
		if (command.onChat) GoatBot.onChat.push(name);
		if (command.onFirstChat) GoatBot.onFirstChat.push({ commandName: name, threadIDsChattedFirstTime: [] });
		if (command.onEvent) GoatBot.onEvent.push(name);
		if (command.onAnyEvent) GoatBot.onAnyEvent.push(name);
		GoatBot[setMap].set(lname, command);
		list.push({ filePath: fullPath, commandName: [name, ...validAliases] });
		try {
			if (global.temp && global.temp.contentScripts && global.temp.contentScripts[folder])
				global.temp.contentScripts[folder][file] = fs.readFileSync(fullPath, "utf8");
		} catch (e) { }

		return { ok: true, message: (isCmd ? "Command" : "Event") + ' "' + name + '" ' + (oldEntry ? "reloaded" : "loaded") + " instantly" };
	}

	function reloadJson(kind) {
		const GoatBot = global.GoatBot;
		if (!GoatBot || !GoatBot.config || !GoatBot.configCommands)
			return { ok: false, notReady: true, error: "Bot is still starting up" };
		const isMain = kind === "config";
		const file = isMain ? "config.json" : "configCommands.json";
		const parsed = JSON.parse(fs.readFileSync(path.join(ROOT, file), "utf8"));
		if (isMain) {
			if (parsed.whiteListMode && Array.isArray(parsed.whiteListMode.whiteListIds))
				parsed.whiteListMode.whiteListIds = parsed.whiteListMode.whiteListIds.map(x => String(x));
			replaceInPlace(GoatBot.config, parsed);
			return { ok: true, message: "config.json reloaded instantly" };
		}
		replaceInPlace(GoatBot.configCommands, parsed);
		GoatBot.envGlobal = GoatBot.configCommands.envGlobal;
		GoatBot.envCommands = GoatBot.configCommands.envCommands;
		GoatBot.envEvents = GoatBot.configCommands.envEvents;
		if (global.client) global.client.commandBanned = GoatBot.configCommands.commandBanned;
		return { ok: true, message: "configCommands.json reloaded instantly" };
	}

	const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

	async function switchAccount(n) {
		const GoatBot = global.GoatBot;
		if (!GoatBot || typeof GoatBot.switchAccount !== "function" || typeof GoatBot.getCurrentAccount !== "function")
			return { ok: false, notReady: true, error: "Bot is still starting up" };

		const number = Number(n);
		if (number !== 1 && number !== 2)
			return { ok: false, error: "Invalid account number" };

		const expected = number === 2 ? "account2.txt" : "account.txt";
		try {
			await GoatBot.switchAccount(number);
		}
		catch (err) {
			return { ok: false, error: err && err.message ? err.message : String(err) };
		}

		const deadline = Date.now() + 90000;
		while (Date.now() < deadline) {
			const cur = GoatBot.getCurrentAccount();
			if (cur && cur.file === expected && GoatBot.Listening)
				return { ok: true, message: "Switched to account " + number + " (" + expected + ") without restarting", accountId: cur.accountId || null };
			await sleep(1000);
		}
		const now = GoatBot.getCurrentAccount();
		return { ok: false, error: "Login with " + expected + " did not finish - the bot is on " + (now && now.file ? now.file : "an unknown account") + ". Check the logs." };
	}

	process.on("message", async msg => {
		if (!msg || msg.type !== "hot") return;
		try {
			let r;
			if (msg.kind === "script") r = await reloadScript(msg.rel);
			else if (msg.kind === "switch-account") r = await switchAccount(msg.number);
			else r = reloadJson(msg.kind);
			reply(msg.id, r);
		}
		catch (err) {
			reply(msg.id, { ok: false, error: err && err.message ? err.message : String(err) });
		}
	});
}

function writeHotAgent() {
	const code = "// Auto-generated by index.js\n(" + hotPreload.toString() + ")();\n";
	const file = path.join(ROOT, HOT_FILE);
	try {
		if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== code)
			fs.writeFileSync(file, code, "utf8");
		return true;
	}
	catch (e) {
		console.log("[WEB] Could not write hot-reload agent: " + e.message);
		return false;
	}
}

/* =========================================================
 * BOT PROCESS MANAGER
 * ======================================================= */

const switchJob = { running: false, number: null, startedAt: null, last: null };

const bot = {
	child: null,
	state: "stopped",
	startedAt: null,
	restarts: 0,
	lastExit: null,
	restartRequested: false
};

function startProject() {
	bot.restartRequested = false;
	const hotOk = writeHotAgent();
	const args = hotOk ? ["-r", "./" + HOT_FILE, "Goat.js"] : ["Goat.js"];
	const child = spawn(process.execPath, args, {
		cwd: __dirname,
		env: { ...process.env, FORCE_COLOR: process.env.FORCE_COLOR || "3" },
		stdio: ["inherit", "pipe", "pipe", "ipc"]
	});
	bot.child = child;
	bot.state = "running";
	bot.startedAt = Date.now();
	pipeLines(child.stdout, false);
	pipeLines(child.stderr, true);

	child.on("error", err => {
		pushLog("[WEB] Failed to start Goat.js: " + err.message, true);
	});

	child.on("message", m => {
		if (m && m.type === "hot-result") {
			const w = hotWaiters.get(m.id);
			if (w) {
				clearTimeout(w.timer);
				hotWaiters.delete(m.id);
				w.resolve(m);
			}
		}
	});

	child.on("close", (code, signal) => {
		if (bot.child !== child)
			return;
		bot.child = null;
		for (const [id, w] of hotWaiters) {
			clearTimeout(w.timer);
			w.resolve({ ok: false, notReady: true, error: "Bot process stopped" });
		}
		hotWaiters.clear();
		bot.lastExit = { code, signal, at: Date.now() };
		bot.startedAt = null;

		if (code == 2 || bot.restartRequested) {
			bot.state = "restarting";
			bot.restarts++;
			log.info("Restarting Project...");
			pushLog("[WEB] Restarting project...", false);
			setTimeout(startProject, 800);
		}
		else {
			bot.state = "stopped";
			pushLog("[WEB] Bot process stopped (code " + code + (signal ? ", signal " + signal : "") + ")", true);
		}
	});
}

const hotWaiters = new Map();
let hotSeq = 0;

function hotApply(payload, timeoutMs) {
	return new Promise(resolve => {
		const child = bot.child;
		if (!child || !child.connected || bot.state !== "running")
			return resolve({ ok: false, notReady: true, error: "Bot is not running" });
		const id = ++hotSeq;
		const timer = setTimeout(() => {
			hotWaiters.delete(id);
			resolve({ ok: false, notReady: true, error: "The bot did not answer in time" });
		}, timeoutMs || 15000);
		hotWaiters.set(id, { resolve, timer });
		try { child.send(Object.assign({ type: "hot", id }, payload)); }
		catch (e) {
			clearTimeout(timer);
			hotWaiters.delete(id);
			resolve({ ok: false, notReady: true, error: e.message });
		}
	});
}

let restartTimer = null;
function scheduleRestart() {
	clearTimeout(restartTimer);
	restartTimer = setTimeout(() => { restartTimer = null; restartBot(); }, 1200);
}

function restartBot() {
	if (bot.child) {
		bot.restartRequested = true;
		bot.state = "restarting";
		bot.child.kill("SIGTERM");
		const c = bot.child;
		setTimeout(() => { try { if (bot.child === c) c.kill("SIGKILL"); } catch (e) { } }, 8000);
	}
	else if (bot.state !== "restarting") {
		bot.restarts++;
		startProject();
	}
}

for (const sig of ["SIGTERM", "SIGINT"]) {
	process.on(sig, () => {
		try { if (bot.child) bot.child.kill(sig); } catch (e) { }
		setTimeout(() => process.exit(0), 300);
	});
}

/* =========================================================
 * AUTH
 * ======================================================= */

function getPanelKey() {
	return String(PANEL_PASSWORD);
}

function editorEnabled() {
	return getPanelKey().length >= 8;
}

const sha = v => crypto.createHash("sha256").update(String(v)).digest();
const sessions = new Map();
const SESSION_MS = 12 * 60 * 60 * 1000;
const attempts = new Map();

setInterval(() => {
	const now = Date.now();
	for (const [t, exp] of sessions) if (exp < now) sessions.delete(t);
	for (const [ip, a] of attempts) if (a.reset < now) attempts.delete(ip);
}, 60 * 1000).unref();

function getCookie(req, name) {
	const header = req.headers.cookie || "";
	for (const part of header.split(";")) {
		const i = part.indexOf("=");
		if (i > 0 && part.slice(0, i).trim() === name) {
			try { return decodeURIComponent(part.slice(i + 1).trim()); }
			catch (e) { return null; }
		}
	}
	return null;
}

function isAuthed(req) {
	const token = getCookie(req, "gb_sid");
	const exp = token && sessions.get(token);
	if (!exp || exp < Date.now())
		return false;
	return true;
}

function requireAuth(req, res, next) {
	if (!isAuthed(req))
		return res.status(401).json({ error: "Unauthorized" });
	next();
}

function requireEditor(req, res, next) {
	if (!editorEnabled())
		return res.status(403).json({
			error: "Read-only mode: PANEL_PASSWORD in index.js must be at least 8 characters to enable this.",
			readOnly: true
		});
	next();
}

/* =========================================================
 * STATUS
 * ======================================================= */

function readActive() {
	try { return JSON.parse(fs.readFileSync(path.join(ROOT, "active_account.json"), "utf8")); }
	catch (e) { return null; }
}

function isConfigured(file) {
	try {
		const text = fs.readFileSync(path.join(ROOT, file), "utf8").trim();
		return text.length > 0 && !/^paste/i.test(text);
	}
	catch (e) { return false; }
}

function getStatus() {
	const active = readActive();
	const botRunning = bot.state === "running";
	const accounts = ACCOUNT_FILES.map((file, i) => {
		const configured = isConfigured(file);
		const isActive = botRunning && !!active && active.file === file;
		if (isActive)
			failedAccounts.delete(file);
		let state = "rest";
		if (!configured) state = "empty";
		else if (isActive) state = "running";
		else if (failedAccounts.has(file)) state = "failed";
		return {
			number: i + 1,
			file,
			state,
			accountId: isActive ? (active.accountId || null) : null,
			since: isActive ? (active.updatedAt || null) : null
		};
	});

	const total = os.totalmem();
	const free = os.freemem();
	const mem = process.memoryUsage();
	return {
		now: Date.now(),
		editorEnabled: editorEnabled(),
		bot: {
			state: bot.state,
			pid: bot.child ? bot.child.pid : null,
			startedAt: bot.startedAt,
			restarts: bot.restarts,
			lastExit: bot.lastExit
		},
		accounts,
		switching: switchJob.running ? { number: switchJob.number, startedAt: switchJob.startedAt } : null,
		lastSwitch: switchJob.last,
		server: {
			osUptimeMs: Math.round(os.uptime() * 1000),
			processUptimeMs: Math.round(process.uptime() * 1000),
			platform: os.platform() + " " + os.arch(),
			node: process.version,
			cpus: os.cpus().length,
			load: os.loadavg(),
			memTotal: total,
			memUsed: total - free,
			rss: mem.rss,
			heapUsed: mem.heapUsed
		}
	};
}

/* =========================================================
 * FILE HELPERS
 * ======================================================= */

const DENY_DIRS = new Set([".git", "node_modules", ".dashboard-backups"]);
const DENY_FILES = new Set([HOT_FILE]);
const HIDE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".mp3", ".mp4", ".wav", ".ogg", ".mov", ".ttf", ".otf", ".woff", ".woff2", ".zip", ".gz", ".sqlite", ".sqlite3", ".db"]);

function safePath(rel) {
	if (typeof rel !== "string" || !rel || rel.includes("\0"))
		return null;
	const abs = path.resolve(ROOT, rel.replace(/^[\\/]+/, ""));
	if (abs !== ROOT && !abs.startsWith(ROOT + path.sep))
		return null;
	const parts = path.relative(ROOT, abs).split(path.sep);
	if (parts.some(p => DENY_DIRS.has(p)))
		return null;
	if (DENY_FILES.has(parts[parts.length - 1]) && parts.length === 1)
		return null;
	try {
		let probe = abs;
		while (!fs.existsSync(probe) && probe !== ROOT)
			probe = path.dirname(probe);
		const real = fs.realpathSync(probe);
		const realRoot = fs.realpathSync(ROOT);
		if (real !== realRoot && !real.startsWith(realRoot + path.sep))
			return null;
	}
	catch (e) { return null; }
	return abs;
}

function listFiles() {
	const out = [];
	(function walk(dir, depth) {
		if (depth > 8 || out.length > 4000)
			return;
		let entries = [];
		try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
		catch (e) { return; }
		for (const ent of entries) {
			if (ent.isDirectory()) {
				if (!DENY_DIRS.has(ent.name))
					walk(path.join(dir, ent.name), depth + 1);
			}
			else if (ent.isFile()) {
				if (HIDE_EXT.has(path.extname(ent.name).toLowerCase()))
					continue;
				if (dir === ROOT && DENY_FILES.has(ent.name))
					continue;
				let size = 0;
				try { size = fs.statSync(path.join(dir, ent.name)).size; } catch (e) { }
				out.push({ path: path.relative(ROOT, path.join(dir, ent.name)).split(path.sep).join("/"), size });
			}
		}
	})(ROOT, 0);
	out.sort((a, b) => a.path.localeCompare(b.path));
	return out;
}



/*created by xalman*/



function validateContent(rel, content) {
	const ext = path.extname(rel).toLowerCase();
	if (ext === ".js" || ext === ".cjs") {
		try {
			new vm.Script("(function (exports, require, module, __filename, __dirname) {" + content + "\n})", { filename: rel });
		}
		catch (e) {
			return "Syntax error: " + e.message;
		}
	}
	else if (ext === ".json") {
		try { JSON.parse(content); }
		catch (e) { return "Invalid JSON: " + e.message; }
	}
	return null;
}

/* =========================================================
 * WEB SERVER
 * ======================================================= */

const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");

app.use((req, res, next) => {
	res.setHeader("X-Frame-Options", "DENY");
	res.setHeader("X-Content-Type-Options", "nosniff");
	res.setHeader("Referrer-Policy", "no-referrer");
	res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'");
	next();
});
app.use(express.json({ limit: "5mb" }));

app.get("/uptime", (req, res) => res.json({ status: "ok", uptime: Math.round(process.uptime()) }));
app.get("/health", (req, res) => res.json({ status: "ok", bot: bot.state }));

app.get("/", (req, res) => {
	res.setHeader("Content-Type", "text/html; charset=utf-8");
	res.setHeader("Cache-Control", "no-store");
	res.send(PAGE);
});

app.post("/api/login", (req, res) => {
	const ip = req.ip || "unknown";
	const now = Date.now();
	let a = attempts.get(ip);
	if (!a || a.reset < now)
		a = { n: 0, reset: now + 10 * 60 * 1000 };
	if (a.n >= 8) {
		attempts.set(ip, a);
		return res.status(429).json({ error: "Too many attempts. Try again in a few minutes." });
	}
	const given = req.body && req.body.key;
	const ok = typeof given === "string" && crypto.timingSafeEqual(sha(given), sha(getPanelKey()));
	if (!ok) {
		a.n++;
		attempts.set(ip, a);
		return res.status(401).json({ error: "Wrong password" });
	}
	attempts.delete(ip);
	const token = crypto.randomBytes(32).toString("hex");
	sessions.set(token, now + SESSION_MS);
	res.setHeader("Set-Cookie", "gb_sid=" + token + "; HttpOnly; SameSite=Strict; Path=/; Max-Age=" + (SESSION_MS / 1000) + (req.secure ? "; Secure" : ""));
	res.json({ ok: true });
});

app.post("/api/logout", (req, res) => {
	const token = getCookie(req, "gb_sid");
	if (token) sessions.delete(token);
	res.setHeader("Set-Cookie", "gb_sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
	res.json({ ok: true });
});

app.get("/api/me", (req, res) => res.json({ authed: isAuthed(req) }));

app.get("/api/status", requireAuth, (req, res) => {
	res.setHeader("Cache-Control", "no-store");
	res.json(getStatus());
});

app.get("/api/logs/stream", requireAuth, (req, res) => {
	res.writeHead(200, {
		"Content-Type": "text/event-stream",
		"Cache-Control": "no-cache, no-transform",
		"Connection": "keep-alive",
		"X-Accel-Buffering": "no"
	});
	res.write("retry: 2000\n\n");
	res.write("event: backlog\ndata: " + JSON.stringify(logBuffer) + "\n\n");
	sseClients.add(res);
	const hb = setInterval(() => { try { res.write(": hb\n\n"); } catch (e) { } }, 15000);
	req.on("close", () => { clearInterval(hb); sseClients.delete(res); });
});

app.post("/api/restart", requireAuth, requireEditor, (req, res) => {
	pushLog("[WEB] Restart requested from dashboard", false);
	restartBot();
	res.json({ ok: true });
});

app.post("/api/account/switch", requireAuth, requireEditor, (req, res) => {
	const number = Number(req.body && req.body.number);
	if (number !== 1 && number !== 2)
		return res.status(400).json({ error: "Invalid account number" });

	const file = ACCOUNT_FILES[number - 1];
	if (!isConfigured(file))
		return res.status(400).json({ error: file + " has no cookie saved yet" });
	if (bot.state !== "running")
		return res.status(409).json({ error: "The bot is not running. Wait for it to start or restart it first." });
	if (switchJob.running)
		return res.status(409).json({ error: "An account switch is already in progress" });

	const active = readActive();
	if (active && active.file === file)
		return res.json({ ok: true, already: true });

	switchJob.running = true;
	switchJob.number = number;
	switchJob.startedAt = Date.now();
	pushLog("[WEB] Switching to account " + number + " (" + file + ") from dashboard - no restart", false);

	hotApply({ kind: "switch-account", number }, 120000).then(r => {
		switchJob.running = false;
		const ok = !!(r && r.ok);
		const message = ok ? r.message : ((r && r.error) || "Account switch failed");
		switchJob.last = { number, ok, message, at: Date.now() };
		if (ok)
			failedAccounts.delete(file);
		pushLog("[WEB] " + message, !ok);
	});

	res.json({ ok: true, started: true });
});

app.get("/api/files", requireAuth, requireEditor, (req, res) => {
	res.json({ files: listFiles() });
});

app.get("/api/file", requireAuth, requireEditor, (req, res) => {
	const abs = safePath(String(req.query.path || ""));
	if (!abs)
		return res.status(400).json({ error: "Invalid path" });
	try {
		const st = fs.statSync(abs);
		if (!st.isFile()) return res.status(400).json({ error: "Not a file" });
		if (st.size > MAX_FILE_SIZE) return res.status(413).json({ error: "File is larger than 2 MB" });
		const buf = fs.readFileSync(abs);
		if (buf.subarray(0, 8000).includes(0))
			return res.status(415).json({ error: "Binary file, can't edit here" });
		res.json({ path: path.relative(ROOT, abs).split(path.sep).join("/"), content: buf.toString("utf8"), size: st.size, mtime: st.mtimeMs });
	}
	catch (e) {
		res.status(404).json({ error: "File not found" });
	}
});

const relOf = abs => path.relative(ROOT, abs).split(path.sep).join("/");
const backupName = rel => rel.split("/").join("__") + ".bak";

function classifyChange(rel) {
	if (/^scripts\/(cmds|events)\/[^/]+\.js$/.test(rel)) return { mode: "hot", kind: "script" };
	if (rel === "config.json") return { mode: "hot", kind: "config" };
	if (rel === "configCommands.json") return { mode: "hot", kind: "configCommands" };
	if (ACCOUNT_FILES.includes(rel)) {
		const a = readActive();
		if (bot.state === "running" && a && a.file === rel)
			return { mode: "restart", why: "the active account cookie changed" };
		return { mode: "none", note: "Standby account saved - it is used automatically when the bot switches to it" };
	}
	if (rel === "index.js")
		return { mode: "manual", note: "index.js is the dashboard itself - saved, it takes effect on the next deploy/restart of the whole service" };
	if (rel === "package.json" || rel === "package-lock.json" || rel === "Dockerfile")
		return { mode: "manual", note: "Saved - dependency/build files take effect on the next deploy" };
	if (/\.(js|cjs|mjs)$/i.test(rel))
		return { mode: "restart", why: "a core/helper file changed" };
	return { mode: "none", note: "Saved - no restart needed" };
}

class ApiError extends Error {
	constructor(status, message) { super(message); this.status = status; }
}

async function saveAndApply(rel, content) {
	const abs = safePath(rel);
	if (!abs || abs === ROOT)
		throw new ApiError(400, "Invalid path");
	if (typeof content !== "string")
		throw new ApiError(400, "Missing content");
	if (!content.trim())
		throw new ApiError(400, "Empty content");
	if (Buffer.byteLength(content) > MAX_FILE_SIZE)
		throw new ApiError(413, "Content is larger than 2 MB");

	const problem = validateContent(rel, content);
	if (problem)
		throw new ApiError(422, problem);

	let backup = null, prev = null;
	try {
		if (fs.existsSync(abs)) {
			if (!fs.statSync(abs).isFile())
				throw new ApiError(400, "Path is a directory");
			prev = fs.readFileSync(abs);
			const dir = path.join(ROOT, ".dashboard-backups");
			fs.mkdirSync(dir, { recursive: true });
			backup = backupName(relOf(abs));
			fs.writeFileSync(path.join(dir, backup), prev);
		}
		fs.mkdirSync(path.dirname(abs), { recursive: true });
		fs.writeFileSync(abs, content, "utf8");
	}
	catch (e) {
		if (e instanceof ApiError) throw e;
		throw new ApiError(500, "Write failed: " + e.message);
	}

	const relOut = relOf(abs);
	const rollback = () => {
		try {
			if (prev !== null) fs.writeFileSync(abs, prev);
			else fs.unlinkSync(abs);
		} catch (e) { }
	};

	const cls = classifyChange(relOut);
	let apply;

	if (cls.mode === "hot") {
		const r = await hotApply({ kind: cls.kind, rel: relOut });
		if (r.ok) {
			apply = { mode: "hot", message: r.message };
		}
		else if (r.notReady) {
			apply = { mode: "pending", message: "Saved. The bot is not ready right now, it will load this change by itself when it starts." };
			if (bot.state === "stopped") { scheduleRestart(); apply.message = "Saved. The bot was stopped, starting it now with your change."; }
		}
		else {
			rollback();
			webLog("Change rejected for " + relOut + ": " + r.error + " (file restored)");
			throw new ApiError(422, "Not applied: " + r.error + ". Your old version was restored and is still running.");
		}
	}
	else if (cls.mode === "restart") {
		scheduleRestart();
		apply = { mode: "restart", message: "Saved. Restarting the bot automatically (" + cls.why + ")..." };
	}
	else if (cls.mode === "manual") {
		apply = { mode: "manual", message: cls.note };
	}
	else {
		apply = { mode: "none", message: cls.note };
	}

	webLog("Saved " + relOut + " -> " + apply.message);
	return { ok: true, path: relOut, size: Buffer.byteLength(content), backup: backup ? ".dashboard-backups/" + backup : null, apply };
}

function sendErr(res, e) {
	res.status(e.status || 500).json({ error: e.message || "Error" });
}

app.post("/api/file", requireAuth, requireEditor, async (req, res) => {
	try {
		res.json(await saveAndApply(req.body && req.body.path, req.body && req.body.content));
	}
	catch (e) { sendErr(res, e); }
});

app.post("/api/file/restore", requireAuth, requireEditor, async (req, res) => {
	try {
		const abs = safePath(req.body && req.body.path);
		if (!abs || abs === ROOT)
			throw new ApiError(400, "Invalid path");
		const bak = path.join(ROOT, ".dashboard-backups", backupName(relOf(abs)));
		if (!fs.existsSync(bak))
			throw new ApiError(404, "No previous version saved for this file yet");
		const content = fs.readFileSync(bak, "utf8");
		const out = await saveAndApply(relOf(abs), content);
		out.content = content;
		res.json(out);
	}
	catch (e) { sendErr(res, e); }
});

app.post("/api/fetch-url", requireAuth, requireEditor, async (req, res) => {
	const url = req.body && req.body.url;
	if (typeof url !== "string" || !/^https?:\/\//i.test(url))
		return res.status(400).json({ error: "URL must start with http:// or https://" });
	try {
		const r = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: "follow" });
		if (!r.ok)
			return res.status(502).json({ error: "Remote server answered " + r.status });
		const text = await r.text();
		if (text.length > MAX_FILE_SIZE)
			return res.status(413).json({ error: "Remote file is larger than 2 MB" });
		res.json({ content: text });
	}
	catch (e) {
		res.status(502).json({ error: "Failed to fetch url: " + e.message });
	}
});

app.use((req, res) => res.status(404).json({ error: "Not found" }));

app.listen(PORT, () => {
	webLog("Web service running on port: " + PORT);
	if (!editorEnabled())
		webLog("Dashboard is READ-ONLY. PANEL_PASSWORD in index.js must be 8+ characters to enable the file editor.");
});

/* =========================================================
 * DASHBOARD PAGE
 * ======================================================= */

const PAGE = String.raw`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#1c5cff">
<title>NX GOAT-BOT-UPDATED Control Panel</title>
<style>
:root{
  --bg:#eaf2ff; --ink:#0a1f55; --ink2:#2b3f78; --muted:#60709a; --blue:#1c5cff; --blue2:#2b8bff; --cyan:#27d3f5;
  --card:rgba(255,255,255,.82); --line:rgba(37,99,255,.15); --ok:#13b955; --warn:#f59e0b; --err:#ef4444;
  --shadow:0 12px 30px -14px rgba(28,92,255,.3); --glow:0 0 0 1px rgba(28,92,255,.14),0 16px 36px -14px rgba(28,92,255,.5);
  --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace; --r:20px;
}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html{-webkit-text-size-adjust:100%}
html,body{margin:0;min-height:100%}
body{color:var(--ink);font:14px/1.5 "Segoe UI",system-ui,-apple-system,Roboto,"Noto Sans Bengali",sans-serif;overflow-x:clip;
  background:radial-gradient(900px 520px at 10% -8%,rgba(60,130,255,.28),transparent 60%),radial-gradient(800px 520px at 100% 0,rgba(39,211,245,.2),transparent 55%),linear-gradient(180deg,#f5f9ff,#e5efff);background-attachment:fixed}
button,input,textarea{font:inherit;color:inherit}
button{cursor:pointer}
.hidden{display:none!important}
:focus-visible{outline:2px solid var(--blue2);outline-offset:2px}
.ic{width:1em;height:1em;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;display:block}
.ic.fill{fill:currentColor;stroke:none}
.ico-i{display:inline-grid;place-items:center;flex:none;font-size:18px}

/* ---------- buttons & fields ---------- */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;border:1px solid var(--line);background:#fff;color:var(--ink);padding:8px 16px;border-radius:12px;font-weight:600;min-height:38px;white-space:nowrap;transition:transform .15s,box-shadow .2s,background .2s,filter .2s}
.btn:hover{transform:translateY(-1px);box-shadow:var(--shadow)}
.btn:active{transform:scale(.97);box-shadow:none}
.btn:disabled{opacity:.5;cursor:not-allowed;transform:none;box-shadow:none}
.btn.primary{background:linear-gradient(135deg,#1c5cff,#2b8bff);color:#fff;border-color:transparent;box-shadow:0 10px 22px -10px rgba(28,92,255,.85)}
.btn.primary:hover{filter:brightness(1.07)}
.btn.soft{background:linear-gradient(135deg,#f1ecff,#e3ecff);color:#4a3bc7;border-color:rgba(110,90,255,.2)}
.btn.sm{padding:5px 12px;min-height:32px;font-size:12.5px;border-radius:10px}
.field{width:100%;background:rgba(255,255,255,.9);border:1px solid var(--line);border-radius:12px;padding:10px 14px;outline:none;color:var(--ink);transition:border-color .2s,box-shadow .2s}
.field::placeholder{color:#7c8db5}
.field:focus{border-color:var(--blue2);box-shadow:0 0 0 3px rgba(43,139,255,.2)}

/* ---------- status dots, pills, badges ---------- */
.dot{width:10px;height:10px;border-radius:50%;background:#9aa8c7;flex:none}
.dot.ok{background:var(--ok);animation:pulse 1.8s infinite}
.dot.warn{background:var(--warn);animation:pulseW 1.4s infinite}
.dot.err{background:var(--err)}
@keyframes pulse{0%{box-shadow:0 0 0 0 rgba(19,185,85,.55)}70%{box-shadow:0 0 0 8px rgba(19,185,85,0)}100%{box-shadow:0 0 0 0 rgba(19,185,85,0)}}
@keyframes pulseW{0%{box-shadow:0 0 0 0 rgba(245,158,11,.55)}70%{box-shadow:0 0 0 8px rgba(245,158,11,0)}100%{box-shadow:0 0 0 0 rgba(245,158,11,0)}}
.pill{display:inline-flex;align-items:center;gap:9px;padding:9px 16px;border-radius:99px;font-weight:700;border:1px solid rgba(37,99,255,.15);background:#fff;min-height:38px;white-space:nowrap}
.pill.ok{background:rgba(19,185,85,.13);border-color:rgba(19,185,85,.32);color:#0b7d3a}
.pill.warn{background:rgba(245,158,11,.14);border-color:rgba(245,158,11,.35);color:#9a5b00}
.pill.err{background:rgba(239,68,68,.12);border-color:rgba(239,68,68,.32);color:#b42323}
.badge{display:inline-flex;align-items:center;gap:7px;font-size:11.5px;font-weight:800;padding:4px 12px;border-radius:99px;letter-spacing:.4px;white-space:nowrap}
.badge.running{background:rgba(19,185,85,.15);color:#0b7d3a}
.badge.rest{background:rgba(245,158,11,.16);color:#9a5b00}
.badge.failed{background:rgba(239,68,68,.14);color:#b42323}
.badge.empty{background:rgba(96,112,154,.13);color:var(--muted)}
.badge .dot{width:8px;height:8px}

/* ---------- login ---------- */
.login{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
.login-box{width:100%;max-width:390px;background:var(--card);border:1px solid var(--line);border-radius:28px;padding:30px 26px;backdrop-filter:blur(16px);box-shadow:0 30px 70px -26px rgba(28,92,255,.5);text-align:center;animation:rise .5s ease both}
.login-box .big-logo{width:92px;height:92px;margin:0 auto 10px;filter:drop-shadow(0 12px 20px rgba(28,92,255,.45))}
.login-box h1{margin:0 0 4px;font-size:23px;color:var(--ink)}
.login-box p{margin:0 0 18px;color:var(--muted)}
.err-text{color:#c62828;min-height:20px;margin:10px 0 0;font-size:13px}

/* ---------- shell layout ---------- */
.shell{display:grid;gap:16px;padding:16px;max-width:1800px;margin:0 auto;grid-template-columns:minmax(0,1fr);grid-template-areas:"main" "rail"}
.enter{animation:rise .5s ease both}
@keyframes rise{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
.main{grid-area:main;min-width:0;container-type:inline-size;container-name:main;display:flex;flex-direction:column;gap:14px}
.rail{grid-area:rail;min-width:0;display:grid;gap:12px;align-content:start;grid-template-columns:repeat(auto-fit,minmax(250px,1fr))}
@media(min-width:900px){.shell{grid-template-columns:236px minmax(0,1fr);grid-template-areas:"side main" "side rail"}}
@media(min-width:1320px){.shell{grid-template-columns:236px minmax(0,1fr) 300px;grid-template-areas:"side main rail"}.rail{grid-template-columns:minmax(0,1fr)}}

/* ---------- sidebar ---------- */
.side{grid-area:side;display:flex;flex-direction:column;background:var(--card);border:1px solid var(--line);border-radius:26px;padding:18px 14px 14px;box-shadow:var(--shadow);backdrop-filter:blur(14px);overflow:hidden;
  position:fixed;z-index:60;left:0;top:0;bottom:0;width:272px;max-width:86vw;border-radius:0 26px 26px 0;transform:translateX(-105%);transition:transform .3s ease;overflow-y:auto}
.side.open{transform:none;box-shadow:30px 0 60px -20px rgba(10,31,85,.45)}
@media(min-width:900px){.side{position:sticky;top:16px;height:calc(100vh - 32px);width:auto;max-width:none;transform:none;border-radius:26px;z-index:1}}
.scrim{position:fixed;inset:0;background:rgba(10,31,85,.4);backdrop-filter:blur(2px);z-index:55;opacity:0;pointer-events:none;transition:opacity .3s}
.scrim.on{opacity:1;pointer-events:auto}
.side-brand{text-align:center;margin-bottom:12px}
.side-logo{width:88px;height:88px;margin:0 auto 6px;filter:drop-shadow(0 10px 18px rgba(28,92,255,.5))}
.side-brand b{display:block;font-size:17px;line-height:1.2;color:var(--ink)}
.side-brand small{color:var(--muted);font-size:11.5px}
.nav{display:flex;flex-direction:column;gap:4px;margin-top:8px}
.navb{display:flex;align-items:center;gap:12px;width:100%;text-align:left;border:0;background:transparent;padding:11px 14px;border-radius:14px;color:var(--ink2);font-weight:600;transition:background .2s,color .2s,transform .15s,box-shadow .2s}
.navb .ico-i{font-size:20px}
.navb:hover{background:rgba(28,92,255,.09)}
.navb:active{transform:scale(.98)}
.navb.on{background:linear-gradient(135deg,#1c5cff,#2b9bff);color:#fff;box-shadow:0 12px 24px -12px rgba(28,92,255,.9)}
.side-foot{margin-top:auto;padding-top:14px}
.powered{border-radius:20px;padding:16px 10px 12px;text-align:center;color:#fff;font-weight:600;line-height:1.3;background:radial-gradient(120% 90% at 50% 0,#2f73ff,#0a2a8a 72%);position:relative;overflow:hidden}
.powered svg.mini{width:62px;height:62px;margin:0 auto 4px;filter:drop-shadow(0 6px 12px rgba(0,0,0,.35))}
.heart{color:#ff4d6d}

/* ---------- hero ---------- */
.hero{position:relative;overflow:hidden;border-radius:26px;border:1px solid var(--line);background:linear-gradient(120deg,#eef5ff 0%,#d9e8ff 48%,#f3f8ff 100%);box-shadow:var(--shadow);padding:20px 18px;display:flex;flex-direction:column;gap:14px;align-items:stretch;min-height:150px}
.hero-art{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.hero-body{position:relative;z-index:1;text-align:center;min-width:0;padding-top:30px}
.hero h1{margin:0;font-size:clamp(25px,6vw,42px);line-height:1.06;letter-spacing:-.5px;color:#0a2a78;font-weight:800}
.hero p{margin:8px 0 0;color:#1c4fd6;font-weight:700;font-size:clamp(12.5px,3vw,16px)}
.hero-actions{position:relative;z-index:2;display:flex;gap:10px;align-items:center;flex-wrap:wrap;justify-content:center}
.menu-btn{position:absolute;z-index:3;top:14px;left:14px;width:44px;height:44px;border-radius:14px;border:1px solid var(--line);background:rgba(255,255,255,.9);display:grid;place-items:center;font-size:22px;color:var(--blue);box-shadow:var(--shadow)}
@media(min-width:900px){.menu-btn{display:none}.hero-body{padding-top:0}}
@container main (min-width:1240px){
  .hero{padding:26px 26px;flex-direction:row;align-items:center;min-height:180px}
  .hero-body{flex:1}
  .hero-actions{position:absolute;top:18px;right:20px;justify-content:flex-end}
}



.hero-girl{position:absolute;left:0;top:0;bottom:0;width:40%;max-width:440px;height:100%;object-fit:cover;object-position:72% 20%;pointer-events:none;user-select:none;z-index:0;-webkit-mask-image:linear-gradient(90deg,#000 0,#000 70%,transparent 100%);mask-image:linear-gradient(90deg,#000 0,#000 70%,transparent 100%);animation:fade .8s ease both}
.hero-body,.hero-actions{padding-left:38%}
.hero-body{padding-top:0}
.hero h1{font-size:clamp(20px,4.6vw,38px);font-size:clamp(21px,4.1cqw,38px);overflow-wrap:anywhere}
@container main (min-width:1240px){.hero-body{padding-left:34%;padding-right:430px}.hero-actions{padding-left:0}}
@container main (max-width:599px){
  .hero.hero{padding-top:0}
  .hero-girl{position:relative;width:calc(100% + 24px);max-width:none;height:150px;flex:none;margin:0 -12px;object-position:62% 14%;-webkit-mask-image:linear-gradient(180deg,#000 0,#000 65%,transparent 100%);mask-image:linear-gradient(180deg,#000 0,#000 65%,transparent 100%)}
  .hero-body,.hero-actions{padding-left:0}
  .hero-body{padding-top:0;margin-top:-14px}
}
.banner{background:rgba(245,158,11,.12);border:1px solid rgba(245,158,11,.4);color:#8a5200;border-radius:16px;padding:11px 15px;font-size:13px}

/* ---------- cards ---------- */
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--r);box-shadow:var(--shadow);backdrop-filter:blur(12px);padding:16px 18px;transition:transform .2s,box-shadow .25s,border-color .25s}
.hov:hover{transform:translateY(-2px);box-shadow:var(--glow);border-color:rgba(28,92,255,.32)}
.stats{display:grid;gap:12px;grid-template-columns:repeat(2,minmax(0,1fr))}
@container main (min-width:760px){.stats{grid-template-columns:repeat(4,minmax(0,1fr))}}
.stat{display:flex;gap:12px;align-items:flex-start;padding:14px 16px;min-width:0}
.stat .ico{width:46px;height:46px;border-radius:15px;display:grid;place-items:center;flex:none;color:#fff;font-size:23px;box-shadow:0 10px 18px -10px rgba(10,31,85,.55)}
.ico.b{background:linear-gradient(135deg,#2b8bff,#1c5cff)}
.ico.p{background:linear-gradient(135deg,#9b7bff,#6a45e8)}
.ico.g{background:linear-gradient(135deg,#34d399,#13b955)}
.ico.y{background:linear-gradient(135deg,#ffcf4a,#f59e0b)}
.stat .tx{min-width:0;flex:1}
.stat .label{font-size:12px;color:var(--ink2);font-weight:700;letter-spacing:.7px;text-transform:uppercase}
.stat .value{font-size:clamp(19px,2.1vw,26px);font-weight:800;margin-top:2px;font-variant-numeric:tabular-nums;color:var(--ink);overflow-wrap:anywhere;line-height:1.25}
.stat .sub{color:var(--muted);font-size:12px;margin-top:2px;overflow-wrap:anywhere}
.bar{height:7px;border-radius:9px;background:rgba(28,92,255,.12);margin-top:8px;overflow:hidden}
.bar>i{display:block;height:100%;width:0;background:linear-gradient(90deg,#13b955,#27d3f5);border-radius:9px;transition:width .6s ease}
@container main (max-width:999px){.stat{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;column-gap:10px;row-gap:4px;padding:12px 14px}.stat .tx{display:contents}.stat .ico{width:34px;height:34px;font-size:18px;border-radius:11px;grid-row:1}.stat .label{grid-column:2;grid-row:1;font-size:11.5px}.stat .value,.stat .sub,.stat .bar{grid-column:1/-1}.stat .value{margin-top:0}}
.skel{color:transparent!important;border-radius:8px;background:linear-gradient(90deg,#dfe9ff,#f3f7ff,#dfe9ff);background-size:200% 100%;animation:shimmer 1.2s linear infinite;min-width:70px;min-height:1.2em}
@keyframes shimmer{to{background-position:-200% 0}}

.accounts{display:grid;gap:12px;grid-template-columns:minmax(0,1fr)}
@container main (min-width:640px){.accounts{grid-template-columns:repeat(2,minmax(0,1fr))}}
.acc .top{display:flex;align-items:center;gap:10px}
.acc .crown{color:#f5b21b;font-size:26px;filter:drop-shadow(0 4px 6px rgba(245,178,27,.5))}
.acc .name{font-weight:800;font-size:19px;flex:1;min-width:0}
.acc .meta{color:var(--ink2);font-size:13.5px;margin-top:10px;display:grid;gap:4px}
.acc .meta b{color:var(--ink);font-weight:700;overflow-wrap:anywhere}
.acc .actions{margin-top:12px}
.acc.running{border-color:rgba(19,185,85,.4);background:linear-gradient(180deg,rgba(19,185,85,.08),var(--card))}
.acc.failed{border-color:rgba(239,68,68,.4)}
.acc.rest{border-color:rgba(245,158,11,.35)}
.msg{min-height:20px;font-size:13px;display:flex;align-items:center;gap:8px}
.msg.ok{color:#0b7d3a}.msg.bad{color:#c62828}.msg.info{color:var(--muted)}
.spin{width:14px;height:14px;border-radius:50%;border:2px solid rgba(28,92,255,.25);border-top-color:var(--blue);animation:spin .8s linear infinite;display:inline-block;flex:none}
@keyframes spin{to{transform:rotate(360deg)}}

/* ---------- panel: tabs, logs, files ---------- */
.panel{padding:14px}
.tabs{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}
.tab{display:inline-flex;align-items:center;gap:8px;border:1px solid var(--line);background:rgba(255,255,255,.85);padding:10px 20px;border-radius:99px;color:var(--ink2);font-weight:700;transition:all .2s}
.tab:hover{box-shadow:var(--shadow);transform:translateY(-1px)}
.tab.on{background:linear-gradient(135deg,#1c5cff,#2b8bff);color:#fff;border-color:transparent;box-shadow:0 12px 22px -12px rgba(28,92,255,.9)}
.pane{animation:fade .3s ease both}
@keyframes fade{from{opacity:0}to{opacity:1}}
.toolbar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px}
.toolbar .field{width:auto;flex:1;min-width:140px;padding:8px 12px}
.seg{display:inline-flex;border:1px solid var(--line);border-radius:12px;overflow:hidden;background:#fff}
.seg button{border:0;background:transparent;padding:7px 12px;color:var(--muted);font-size:12.5px;font-weight:700;display:inline-flex;align-items:center;gap:6px;min-height:34px}
.seg button.on{background:rgba(28,92,255,.12);color:var(--blue)}
.seg button i{width:8px;height:8px;border-radius:50%;background:#9aa8c7;display:inline-block}
.seg [data-lv=info] i{background:#3b82f6}.seg [data-lv=warn] i{background:#f59e0b}.seg [data-lv=err] i{background:#ef4444}
.live{display:inline-flex;align-items:center;gap:7px;font-size:12px;color:var(--muted)}
.term{background:linear-gradient(180deg,#0c1a40,#081030);border:1px solid rgba(60,110,255,.35);border-radius:16px;height:min(56vh,520px);overflow:auto;padding:10px 12px;font:12.5px/1.55 var(--mono);color:#d8e4ff;word-break:break-word;box-shadow:inset 0 0 40px rgba(28,92,255,.12)}
.term .ln{display:block;white-space:pre-wrap;padding:2px 6px 2px 8px;margin:2px 0;border-left:3px solid #3b82f6;border-radius:5px}
.term .ln::before{content:"INFO";display:inline-block;min-width:48px;margin-right:8px;font:800 10px/17px "Segoe UI",system-ui,sans-serif;letter-spacing:.5px;text-align:center;border-radius:6px;background:rgba(59,130,246,.25);color:#a9c8ff;vertical-align:1px}
.term .ln.warn{border-left-color:#f59e0b;background:rgba(245,158,11,.09)}
.term .ln.warn::before{content:"WARN";background:rgba(245,158,11,.28);color:#ffd990}
.term .ln.err{border-left-color:#ef4444;background:rgba(239,68,68,.12)}
.term .ln.err::before{content:"ERROR";background:rgba(239,68,68,.3);color:#ffb3b3}
.term .ln.web{opacity:.82}

.files{display:grid;gap:12px;grid-template-columns:minmax(0,1fr)}
@container main (min-width:720px){.files{grid-template-columns:260px minmax(0,1fr)}}
.treebox{background:rgba(255,255,255,.7);border:1px solid var(--line);border-radius:16px;padding:10px;display:flex;flex-direction:column;gap:8px;min-width:0}
.tree{height:min(36vh,300px);overflow:auto;font-size:13.5px}
@container main (min-width:720px){.tree{height:min(58vh,470px)}}
.tree .dir,.tree .file{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:10px;cursor:pointer;user-select:none;color:var(--ink2);transition:background .15s}
.tree .dir{font-weight:600}
.tree .dir:hover,.tree .file:hover{background:rgba(28,92,255,.09)}
.tree .file.on{background:rgba(28,92,255,.16);color:var(--blue);font-weight:700}
.tree .nm{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tree .chev{width:10px;color:#8ea0c8;transition:transform .2s;flex:none;font-weight:700}
.tree .dir.open .chev{transform:rotate(90deg)}
.tree .fo{color:#3b82f6;font-size:19px}
.tree .fi{color:#7c8db5;font-size:17px}
.tree .kids{margin-left:12px;border-left:1px dashed rgba(37,99,255,.25);padding-left:6px}
.loading{display:flex;align-items:center;gap:8px;color:var(--muted);padding:10px}
.editor{display:flex;flex-direction:column;gap:10px;min-width:0}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.row .field{flex:1;min-width:150px;font-family:var(--mono);font-size:12.5px;color:#1b3f9e}
textarea.code{width:100%;height:min(46vh,420px);resize:vertical;background:#f2f7ff;border:1px solid var(--line);border-radius:16px;padding:13px 14px;font:12.5px/1.55 var(--mono);color:#0f2a63;outline:none;tab-size:2;white-space:pre;overflow:auto}
textarea.code:focus{border-color:var(--blue2);box-shadow:0 0 0 3px rgba(43,139,255,.18)}
.note{color:var(--muted);font-size:12px;background:rgba(255,255,255,.65);border:1px solid var(--line);border-radius:14px;padding:10px 12px}
.note:empty{display:none}
.rdark .pill.ok{background:rgba(19,185,85,.28);border-color:rgba(130,255,185,.45);color:#c4ffdc}
.rdark .pill.warn{background:rgba(245,158,11,.3);border-color:rgba(255,210,120,.5);color:#ffe3a6}
.rdark .pill.err{background:rgba(239,68,68,.3);border-color:rgba(255,150,150,.5);color:#ffd0d0}
.lock{padding:36px 20px;text-align:center;color:var(--muted)}

/* ---------- bottom cards ---------- */
.bottom{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(230px,1fr))}
.bottom .card h4,.rcard h4{margin:0 0 10px;font-size:15px;display:flex;align-items:center;gap:8px;color:var(--ink)}
.bottom h4 .ico-i,.rcard h4 .ico-i{color:var(--blue)}
.bs{display:flex;gap:14px;align-items:center}
.shield{font-size:54px;flex:none;color:var(--ok);filter:drop-shadow(0 8px 10px rgba(19,185,85,.4))}
.shield.warn{color:var(--warn);filter:drop-shadow(0 8px 10px rgba(245,158,11,.4))}
.shield.err{color:var(--err);filter:drop-shadow(0 8px 10px rgba(239,68,68,.4))}
.bs .txt{min-width:0;font-size:13px;color:var(--ink2)}
.qa{display:flex;gap:10px;flex-wrap:wrap}
.qa .btn{flex:1}
.tagline{display:flex;align-items:center;justify-content:center;text-align:left;background:linear-gradient(135deg,rgba(255,255,255,.9),rgba(220,234,255,.9))}
.tagline p{margin:0;font:italic 700 clamp(20px,2.4vw,26px)/1.3 "Segoe Script","Brush Script MT","Snell Roundhand",cursive,serif;color:#1c4fd6}
.kv{display:grid;gap:7px;font-size:13px}
.kv div{display:flex;align-items:center;gap:9px;color:var(--ink2)}
.kv .ico-i{color:var(--blue);font-size:17px}
.kv b{color:var(--ink);margin-left:auto;text-align:right;overflow-wrap:anywhere}
.badge-dark{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;color:#fff;font-weight:700;border:1px solid rgba(120,170,255,.4);background:radial-gradient(120% 120% at 50% 0,#2f73ff,#0a2a8a 75%)}
.badge-dark svg.mini{width:54px;height:54px;margin-bottom:4px}
.badge-dark small{font-weight:500;opacity:.9}

/* ---------- right rail ---------- */
.rcard{background:var(--card);border:1px solid var(--line);border-radius:22px;box-shadow:var(--shadow);backdrop-filter:blur(12px);padding:16px;min-width:0}
.rdark{color:#fff;text-align:center;border:1px solid rgba(120,170,255,.4);background:radial-gradient(120% 80% at 50% 0,#2f73ff 0,#0b2c93 58%,#071a5e 100%);box-shadow:0 22px 40px -20px rgba(10,42,138,.9);border-radius:24px;padding:18px 14px 14px}
.rdark .big{width:92px;height:92px;margin:0 auto 4px;filter:drop-shadow(0 10px 18px rgba(0,0,0,.4))}
.rdark b{display:block;font-size:19px;line-height:1.15}
.rdark small{opacity:.9}
.rdark .pill{margin:12px 0 4px;min-height:32px;padding:5px 13px;font-size:12.5px}
.rnav{display:flex;flex-direction:column;gap:4px;margin-top:10px;text-align:left}
.rnav button{display:flex;align-items:center;gap:11px;border:0;background:transparent;color:#fff;padding:9px 12px;border-radius:13px;font-weight:600;transition:background .2s}
.rnav button:hover{background:rgba(255,255,255,.16)}
.rnav button.on{background:linear-gradient(135deg,#1c6bff,#3aa0ff);box-shadow:0 8px 18px -8px rgba(0,0,0,.5)}
.rnav .ico-i{font-size:19px}
.rpow{margin-top:10px;padding-top:10px;border-top:1px solid rgba(255,255,255,.18);font-weight:600}
.racc{display:grid;gap:10px}
.racc .it{border-radius:14px;padding:10px 12px;background:rgba(255,255,255,.75);border:1px solid var(--line)}
.racc .hd{display:flex;align-items:center;justify-content:space-between;gap:8px;font-weight:800}
.racc .ln2{font-size:12.5px;color:var(--ink2);overflow-wrap:anywhere}
.racc .ln2 b{color:var(--ink)}
.robot{display:block;width:100%;max-width:210px;margin:0 auto}
.rtip{text-align:center;font-size:12.5px;color:var(--ink2);font-weight:600}

/* ---------- modal ---------- */
.modal-back{position:fixed;inset:0;z-index:80;background:rgba(10,31,85,.45);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:16px;animation:fade .2s ease both}
.modal{width:100%;max-width:470px;max-height:90vh;overflow:auto;background:#fff;border-radius:26px;border:1px solid var(--line);box-shadow:0 40px 80px -30px rgba(10,31,85,.7);padding:22px;animation:rise .3s ease both}
.modal h3{margin:0 0 4px;font-size:20px;display:flex;align-items:center;gap:10px}
.modal .sub{color:var(--muted);margin:0 0 14px}
.modal .kv{gap:10px}
.modal .kv div{padding:8px 0;border-bottom:1px solid rgba(37,99,255,.1)}
.modal .close{float:right}
.modal .links{display:flex;flex-direction:column;gap:8px;margin-top:14px}
.modal .links a{color:var(--blue);font-weight:700;text-decoration:none;padding:10px 14px;border-radius:12px;border:1px solid var(--line);background:#f4f8ff;overflow-wrap:anywhere}
.modal .links a:hover{background:#e8f0ff}
.about-logo{width:84px;height:84px;margin:0 auto 8px;filter:drop-shadow(0 10px 16px rgba(28,92,255,.4))}

@media(max-width:600px){
  .shell{padding:10px;gap:12px}
  .field,.row .field{font-size:16px}
  .btn{min-height:42px}.btn.sm{min-height:38px}
  .panel{padding:10px}
  .tab{padding:10px 16px;flex:1;justify-content:center}
  .toolbar .field{flex-basis:100%}
  .seg button{min-height:38px}
  .hero{padding:16px 12px}
  .pill{padding:8px 12px}
  .hero-actions .btn,.hero-actions .pill{flex:1 1 140px}
  .row .btn{flex:1 1 140px}
  .live{width:100%}
}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important}}
</style>
</head>
<body>

<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="lgBg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0a2a8a"/><stop offset="1" stop-color="#050f3c"/></linearGradient>
    <linearGradient id="lgRing" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#27d3f5"/><stop offset="1" stop-color="#1c5cff"/></linearGradient>
    <linearGradient id="lgW" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7fe7ff"/><stop offset="1" stop-color="#2b8bff"/></linearGradient>
    <linearGradient id="cg1" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#9fc6ff"/><stop offset="1" stop-color="#1c5cff"/></linearGradient>
    <linearGradient id="cg2" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#b9f1ff"/><stop offset="1" stop-color="#27d3f5"/></linearGradient>
  </defs>
  <symbol id="logo" viewBox="0 0 120 120">
    <circle cx="60" cy="60" r="55" fill="url(#lgBg)" stroke="url(#lgRing)" stroke-width="5"/>
    <path d="M36 46L32 24L47 35L60 17L73 35L88 24L84 46Z" fill="#fff" stroke="#9fe9ff" stroke-width="2" stroke-linejoin="round"/>
    <text x="60" y="93" text-anchor="middle" font-family="Arial Black,Segoe UI,Arial,sans-serif" font-weight="900" font-size="38" letter-spacing="-1" fill="url(#lgW)">NX</text>
  </symbol>
  <symbol id="i-home" viewBox="0 0 24 24"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></symbol>
  <symbol id="i-folder" viewBox="0 0 24 24"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></symbol>
  <symbol id="i-folder-fill" viewBox="0 0 24 24"><path class="f" fill="currentColor" stroke="none" d="M2 6a2 2 0 0 1 2-2h5l2 2.5h9a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z"/></symbol>
  <symbol id="i-file" viewBox="0 0 24 24"><path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><polyline points="13 2 13 9 20 9"/></symbol>
  <symbol id="i-logs" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><polyline points="7 10 10 12.5 7 15"/><line x1="12" y1="15" x2="17" y2="15"/></symbol>
  <symbol id="i-bolt" viewBox="0 0 24 24"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></symbol>
  <symbol id="i-gear" viewBox="0 0 24 24"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></symbol>
  <symbol id="i-info" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></symbol>
  <symbol id="i-logout" viewBox="0 0 24 24"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></symbol>
  <symbol id="i-clock" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></symbol>
  <symbol id="i-server" viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="8" rx="2"/><rect x="2" y="13" width="20" height="8" rx="2"/><line x1="6" y1="7" x2="6.01" y2="7"/><line x1="6" y1="17" x2="6.01" y2="17"/></symbol>
  <symbol id="i-cpu" viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="1" x2="9" y2="4"/><line x1="15" y1="1" x2="15" y2="4"/><line x1="9" y1="20" x2="9" y2="23"/><line x1="15" y1="20" x2="15" y2="23"/><line x1="20" y1="9" x2="23" y2="9"/><line x1="20" y1="14" x2="23" y2="14"/><line x1="1" y1="9" x2="4" y2="9"/><line x1="1" y1="14" x2="4" y2="14"/></symbol>
  <symbol id="i-refresh" viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></symbol>
  <symbol id="i-search" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></symbol>
  <symbol id="i-menu" viewBox="0 0 24 24"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></symbol>
  <symbol id="i-x" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></symbol>
  <symbol id="i-users" viewBox="0 0 24 24"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></symbol>
  <symbol id="i-shield" viewBox="0 0 24 24"><path fill="currentColor" stroke="none" d="M12 1.5l8.5 3.2v6.6c0 5.2-3.6 9.3-8.5 11.2C7.1 20.6 3.5 16.5 3.5 11.3V4.7z"/><polyline stroke="#fff" stroke-width="2.6" points="8 12 11 15 16.5 9"/></symbol>
  <symbol id="i-crown" viewBox="0 0 24 24"><path fill="currentColor" stroke="none" d="M2.5 18.5l-1-11 5.2 4.3L12 4l5.3 7.8 5.2-4.3-1 11z"/><rect x="3" y="20" width="18" height="2" rx="1" fill="currentColor" stroke="none"/></symbol>
  <symbol id="i-dl" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></symbol>
  <symbol id="i-node" viewBox="0 0 24 24"><path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M9 15V9l6 6V9"/></symbol>
</svg>

<div id="login" class="login hidden">
  <div class="login-box">
    <svg class="big-logo" viewBox="0 0 120 120" aria-hidden="true"><use href="#logo"/></svg>
    <h1>NX GOAT-BOT-UPDATED<br>Control Panel</h1>
    <p>Enter the dashboard password to continue.</p>
    <input id="pw" class="field" type="password" placeholder="Password" autocomplete="current-password">
    <p id="loginErr" class="err-text"></p>
    <button id="loginBtn" class="btn primary" style="width:100%;min-height:46px">Sign in</button>
  </div>
</div>

<div id="app" class="hidden">
  <div class="shell">

    <aside class="side" id="side" aria-label="Main navigation">
      <div class="side-brand">
        <svg class="side-logo" viewBox="0 0 120 120" aria-hidden="true"><use href="#logo"/></svg>
        <b>NX GOAT-BOT-UPDATED</b>
        <small>v2.0 &bull; Made by xalman</small>
      </div>
      <nav class="nav">
        <button class="navb on" data-nav="dashboard"><span class="ico-i"><svg class="ic"><use href="#i-home"/></svg></span>Dashboard</button>
        <button class="navb" data-nav="files"><span class="ico-i"><svg class="ic"><use href="#i-folder"/></svg></span>File Manager</button>
        <button class="navb" data-nav="logs"><span class="ico-i"><svg class="ic"><use href="#i-logs"/></svg></span>Live Logs</button>
        <button class="navb" data-nav="settings"><span class="ico-i"><svg class="ic"><use href="#i-gear"/></svg></span>Settings</button>
        <button class="navb" data-nav="about"><span class="ico-i"><svg class="ic"><use href="#i-info"/></svg></span>About</button>
        <button class="navb" data-nav="logout"><span class="ico-i"><svg class="ic"><use href="#i-logout"/></svg></span>Logout</button>
      </nav>
      <div class="side-foot">
        <div class="powered">
          <svg class="mini" viewBox="0 0 120 120" aria-hidden="true"><use href="#logo"/></svg>
          Powered by<br>xalman <span class="heart">&#10084;</span>
        </div>
      </div>
    </aside>
    <div class="scrim" id="scrim"></div>

    <main class="main" id="main">
      <header class="hero">
        <svg class="hero-art" viewBox="0 0 1000 220" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          <polygon points="60,30 95,110 62,210 30,110" fill="url(#cg1)" opacity=".28"/>
          <polygon points="150,10 176,70 150,130 124,70" fill="url(#cg2)" opacity=".35"/>
          <polygon points="880,0 930,100 884,220 836,100" fill="url(#cg1)" opacity=".4"/>
          <polygon points="960,40 984,100 958,170 934,100" fill="url(#cg2)" opacity=".5"/>
          <polygon points="790,120 812,170 790,220 768,170" fill="url(#cg1)" opacity=".35"/>
          <path d="M214 74l-7-16 9 7 8-12 8 12 9-7-7 16z" fill="#fff" opacity=".85"/>
          <path d="M700 54l-7-16 9 7 8-12 8 12 9-7-7 16z" fill="#fff" opacity=".8"/>
          <path d="M300 30l4 10 10 4-10 4-4 10-4-10-10-4 10-4z" fill="#8fc0ff" opacity=".8"/>
          <path d="M660 170l3 8 8 3-8 3-3 8-3-8-8-3 8-3z" fill="#5ec8ff" opacity=".8"/>
        </svg>
        <img class="hero-girl" alt="" draggable="false" src="data:image/webp;base64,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">
        <button class="menu-btn" id="menuBtn" aria-label="Open menu" aria-expanded="false"><svg class="ic"><use href="#i-menu"/></svg></button>
        <div class="hero-body">
          <h1>NX GOAT-BOT-UPDATED<br>Control Panel</h1>
          <p>Fast &bull; Powerful &bull; Reliable</p>
        </div>
        <div class="hero-actions">
          <span class="pill js-pill"><span class="dot js-dot"></span><span class="js-state">-</span></span>
          <button id="restartBtn" class="btn primary js-restart"><span class="ico-i"><svg class="ic"><use href="#i-refresh"/></svg></span>Restart Bot</button>
          <button id="logoutBtn" class="btn"><span class="ico-i"><svg class="ic"><use href="#i-logout"/></svg></span>Sign out</button>
        </div>
      </header>

      <div id="roBanner" class="banner hidden">
        &#128274; Read-only mode. Set config.json → dashBoard.adminKey to at least 8 characters to unlock editing and restart.
      </div>

      <section class="stats" aria-label="System statistics">
        <div class="card stat hov"><span class="ico b"><svg class="ic"><use href="#i-clock"/></svg></span><div class="tx"><div class="label">Bot uptime</div><div id="stBot" class="value skel">-</div><div id="stBotSub" class="sub">&nbsp;</div></div></div>
        <div class="card stat hov"><span class="ico p"><svg class="ic"><use href="#i-server"/></svg></span><div class="tx"><div class="label">Server uptime</div><div id="stSrv" class="value skel">-</div><div id="stSrvSub" class="sub">&nbsp;</div></div></div>
        <div class="card stat hov"><span class="ico g"><svg class="ic"><use href="#i-cpu"/></svg></span><div class="tx"><div class="label">Memory</div><div id="stMem" class="value skel">-</div><div id="stMemSub" class="sub">&nbsp;</div><div class="bar"><i id="memBar"></i></div></div></div>
        <div class="card stat hov"><span class="ico y"><svg class="ic"><use href="#i-bolt"/></svg></span><div class="tx"><div class="label">System</div><div id="stSys" class="value skel">-</div><div id="stSysSub" class="sub">&nbsp;</div></div></div>
      </section>

      <section id="accounts" class="accounts" aria-label="Accounts"></section>
      <div id="switchMsg" class="msg hidden"></div>

      <section id="panel" class="card panel">
        <div class="tabs">
          <button class="tab on" data-tab="files"><span class="ico-i"><svg class="ic"><use href="#i-folder"/></svg></span>File Manager</button>
          <button class="tab" data-tab="logs"><span class="ico-i"><svg class="ic"><use href="#i-bolt"/></svg></span>Live Logs</button>
        </div>

        <div id="tab-logs" class="pane hidden">
          <div class="toolbar">
            <div class="seg" id="lvSeg">
              <button data-lv="all" class="on">All</button><button data-lv="info"><i></i>Info</button><button data-lv="warn"><i></i>Warn</button><button data-lv="err"><i></i>Error</button>
            </div>
            <input id="logSearch" class="field" placeholder="Search logs...">
            <button id="scrollBtn" class="btn sm">Auto-scroll: on</button>
            <button id="clearBtn" class="btn sm">Clear</button>
            <button id="dlBtn" class="btn sm">Download</button>
            <span class="live"><span id="liveDot" class="dot"></span><span id="liveTxt">connecting</span> &middot; <span id="lineCount">0</span> lines</span>
          </div>
          <div id="term" class="term"></div>
        </div>

        <div id="tab-files" class="pane">
          <div id="filesLocked" class="lock hidden">&#128274; File manager is locked in read-only mode.</div>
          <div id="filesUi" class="files">
            <div class="treebox">
              <input id="fileSearch" class="field" placeholder="Search files...">
              <div id="tree" class="tree"></div>
            </div>
            <div class="editor">
              <div class="row">
                <input id="filePath" class="field" placeholder="path/to/file.js  (type a new path to create a file)" spellcheck="false">
                <button id="newBtn" class="btn sm">New</button>
              </div>
              <div class="row">
                <input id="fileUrl" class="field" placeholder="Optional: raw URL to load code from" spellcheck="false">
                <button id="urlBtn" class="btn sm">Load from URL</button>
              </div>
              <textarea id="code" class="code" spellcheck="false" placeholder="Select a file from the left, or type a new path above and paste your code here."></textarea>
              <div class="row">
                <button id="saveBtn" class="btn primary">Save &amp; auto-apply</button>
                <button id="restoreBtn" class="btn">Restore previous</button>
                <button id="reloadBtn" class="btn">Reload file</button>
                <span id="fileMeta" class="note" style="padding:4px 10px"></span>
              </div>
              <div id="fileMsg" class="msg info"></div>
              <div class="note"><b>Auto-apply:</b> Ctrl+S saves and applies by itself.<br>
&#9889; <b>Commands &amp; events</b> (scripts/cmds, scripts/events) and <b>config files</b> reload instantly, no restart.<br>
&#128260; <b>Core files</b> (Goat.js, utils.js, bot/, func/, languages/...) and the active account cookie restart the bot automatically.<br>
&#128737; JS/JSON are syntax-checked first; a command that fails to load is rolled back and the old one keeps running.</div>
            </div>
          </div>
        </div>
      </section>

      <section class="bottom" aria-label="Status and quick actions">
        <div class="card hov">
          <h4>Bot Status</h4>
          <div class="bs">
            <span class="shield js-shield"><svg class="ic" style="width:1em;height:1em"><use href="#i-shield"/></svg></span>
            <div class="txt">
              <span class="pill js-pill" style="min-height:30px;padding:4px 12px;font-size:12.5px"><span class="dot js-dot"></span><span class="js-bs">-</span></span>
              <div class="js-bsmsg" style="margin-top:6px">&nbsp;</div>
            </div>
          </div>
        </div>
        <div class="card hov">
          <h4><span class="ico-i"><svg class="ic"><use href="#i-bolt"/></svg></span>Quick Actions</h4>
          <div class="qa">
            <button id="restartBtn2" class="btn primary js-restart"><span class="ico-i"><svg class="ic"><use href="#i-refresh"/></svg></span>Restart Bot</button>
            <button id="logoutBtn2" class="btn soft"><span class="ico-i"><svg class="ic"><use href="#i-logout"/></svg></span>Sign Out</button>
          </div>
        </div>
        <div class="card hov tagline"><p>Keep Coding...<br>Keep Growing... <span class="heart" style="color:#1c5cff">&#10084;</span></p></div>
        <div class="card hov">
          <h4><span class="ico-i"><svg class="ic"><use href="#i-info"/></svg></span>System Info</h4>
          <div class="kv">
            <div><span class="ico-i"><svg class="ic"><use href="#i-node"/></svg></span>Node.js<b class="js-node">-</b></div>
            <div><span class="ico-i"><svg class="ic"><use href="#i-server"/></svg></span>Platform<b class="js-plat">-</b></div>
            <div><span class="ico-i"><svg class="ic"><use href="#i-clock"/></svg></span>Uptime<b class="js-botup">-</b></div>
          </div>
        </div>
        <div class="card hov badge-dark">
          <svg class="mini" viewBox="0 0 120 120" aria-hidden="true"><use href="#logo"/></svg>
          <span>NX GOAT-BOT-UPDATED</span>
          <small>v2.0 | Made by xalman</small>
        </div>
      </section>
    </main>

    <aside class="rail" aria-label="Information panel">
      <div class="rdark">
        <svg class="big" viewBox="0 0 120 120" aria-hidden="true"><use href="#logo"/></svg>
        <b>NX GOAT-BOT-UPDATED<br>Control Panel</b>
        <small>Dream Big &bull; Code Smart</small>
        <div><span class="pill js-pill"><span class="dot js-dot"></span><span class="js-state">-</span></span></div>
        <div class="rnav">
          <button class="on" data-nav="dashboard"><span class="ico-i"><svg class="ic"><use href="#i-home"/></svg></span>Dashboard</button>
          <button data-nav="files"><span class="ico-i"><svg class="ic"><use href="#i-folder"/></svg></span>File Manager</button>
          <button data-nav="logs"><span class="ico-i"><svg class="ic"><use href="#i-logs"/></svg></span>Live Logs</button>
          <button data-nav="settings"><span class="ico-i"><svg class="ic"><use href="#i-gear"/></svg></span>Settings</button>
          <button data-nav="about"><span class="ico-i"><svg class="ic"><use href="#i-info"/></svg></span>About</button>
          <button data-nav="logout"><span class="ico-i"><svg class="ic"><use href="#i-logout"/></svg></span>Logout</button>
        </div>
        <div class="rpow">Powered by xalman &#11088;</div>
      </div>

      <div class="rcard">
        <h4><span class="ico-i"><svg class="ic"><use href="#i-users"/></svg></span>Accounts</h4>
        <div id="railAcc" class="racc"></div>
      </div>

      <div class="rcard">
        <h4><span class="ico-i"><svg class="ic"><use href="#i-info"/></svg></span>System Information</h4>
        <div class="kv">
          <div><span class="ico-i"><svg class="ic"><use href="#i-node"/></svg></span>Node.js<b class="js-node">-</b></div>
          <div><span class="ico-i"><svg class="ic"><use href="#i-server"/></svg></span>Platform<b class="js-plat">-</b></div>
          <div><span class="ico-i"><svg class="ic"><use href="#i-cpu"/></svg></span>CPU cores<b class="js-cpu">-</b></div>
          <div><span class="ico-i"><svg class="ic"><use href="#i-clock"/></svg></span>Bot uptime<b class="js-botup">-</b></div>
        </div>
        <svg class="robot" viewBox="0 0 170 120" style="margin-top:12px" aria-hidden="true">
          <ellipse cx="85" cy="112" rx="52" ry="6" fill="#1c5cff" opacity=".15"/>
          <line x1="85" y1="10" x2="85" y2="22" stroke="#7aa7ff" stroke-width="3" stroke-linecap="round"/>
          <circle cx="85" cy="8" r="5" fill="#27d3f5"/>
          <rect x="44" y="60" width="82" height="46" rx="20" fill="#fff" stroke="#bcd3ff" stroke-width="2"/>
          <rect x="62" y="74" width="46" height="8" rx="4" fill="#dbe9ff"/>
          <rect x="38" y="20" width="94" height="52" rx="24" fill="#fff" stroke="#bcd3ff" stroke-width="2"/>
          <rect x="48" y="29" width="74" height="34" rx="16" fill="#0b1f55"/>
          <circle cx="68" cy="46" r="6" fill="#27d3f5"/><circle cx="102" cy="46" r="6" fill="#27d3f5"/>
          <path d="M78 54q7 5 14 0" stroke="#27d3f5" stroke-width="3" fill="none" stroke-linecap="round"/>
          <rect x="124" y="64" width="16" height="30" rx="8" fill="#1c5cff"/>
          <rect x="128" y="52" width="9" height="16" rx="4.5" fill="#2b8bff"/>
          <rect x="30" y="68" width="16" height="26" rx="8" fill="#bcd3ff"/>
        </svg>
        <div class="rtip">Select a file from the left,<br>or paste your code here.</div>
      </div>
    </aside>

  </div>
</div>

<div id="modal" class="modal-back hidden" role="dialog" aria-modal="true"><div class="modal" id="modalBox"></div></div>

<script>
(function () {
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  function api(url, opts) {
    opts = opts || {};
    opts.credentials = "same-origin";
    if (opts.body && typeof opts.body !== "string") {
      opts.body = JSON.stringify(opts.body);
      opts.headers = { "Content-Type": "application/json" };
    }
    return fetch(url, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401 && url !== "/api/login") { showLogin(); throw new Error("Unauthorized"); }
        if (!r.ok) { var e = new Error(j.error || ("HTTP " + r.status)); e.data = j; throw e; }
        return j;
      });
    });
  }
  function pad(n) { return n < 10 ? "0" + n : "" + n; }
  function dur(ms) {
    if (ms == null || ms < 0) return "-";
    var s = Math.floor(ms / 1000), d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
    return (d ? d + "d " : "") + (d || h ? pad(h) + "h " : "") + pad(m) + "m " + pad(x) + "s";
  }
  function bytes(n) {
    if (!n && n !== 0) return "-";
    var u = ["B", "KB", "MB", "GB", "TB"], i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return n.toFixed(i ? 1 : 0) + " " + u[i];
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function icon(name, cls) {
    var s = document.createElement("span");
    s.className = "ico-i" + (cls ? " " + cls : "");
    s.innerHTML = '<svg class="ic"><use href="#i-' + name + '"/></svg>';
    return s;
  }
  function setAll(sel, text) { $$(sel).forEach(function (n) { n.textContent = text; }); }

  var started = false;
  function showLogin() {
    $("#app").classList.add("hidden");
    $("#login").classList.remove("hidden");
    $("#pw").focus();
  }
  function showApp() {
    $("#login").classList.add("hidden");
    $("#app").classList.remove("hidden");
    $("#app").classList.add("enter");
    if (!started) { started = true; startApp(); }
  }
  function doLogin() {
    $("#loginErr").textContent = "";
    api("/api/login", { method: "POST", body: { key: $("#pw").value } })
      .then(function () { $("#pw").value = ""; showApp(); })
      .catch(function (e) { $("#loginErr").textContent = e.message; });
  }
  $("#loginBtn").onclick = doLogin;
  $("#pw").addEventListener("keydown", function (e) { if (e.key === "Enter") doLogin(); });
  function doLogout() { api("/api/logout", { method: "POST" }).then(function () { location.reload(); }); }
  $("#logoutBtn").onclick = doLogout;
  $("#logoutBtn2").onclick = doLogout;

  var S = null, fetchedAt = 0, skew = 0, editorOn = false;

  function renderAccounts(list) {
    var box = $("#accounts");
    box.innerHTML = "";
    list.forEach(function (a) {
      var label = { running: "RUNNING", rest: "REST", failed: "FAILED", empty: "NOT SET" }[a.state];
      var card = el("div", "card hov acc " + a.state);
      var top = el("div", "top");
      top.appendChild(icon("crown", "crown")).firstChild.classList.add("fill");
      top.appendChild(el("div", "name", "Account " + a.number));
      var b = el("span", "badge " + a.state);
      if (a.state === "running") b.appendChild(el("span", "dot ok"));
      b.appendChild(document.createTextNode(label));
      top.appendChild(b);
      card.appendChild(top);
      var meta = el("div", "meta");
      var r1 = el("div"); r1.appendChild(document.createTextNode("File: ")); r1.appendChild(el("b", null, a.file)); meta.appendChild(r1);
      if (a.state === "running") {
        if (a.accountId) { var r2 = el("div"); r2.appendChild(document.createTextNode("Facebook ID: ")); r2.appendChild(el("b", null, a.accountId)); meta.appendChild(r2); }
        if (a.since) { var r3 = el("div"); r3.appendChild(document.createTextNode("Active since: ")); r3.appendChild(el("b", null, new Date(a.since).toLocaleString())); meta.appendChild(r3); }
      } else if (a.state === "rest") meta.appendChild(el("div", null, "Standby - will take over if the active account fails."));
      else if (a.state === "failed") meta.appendChild(el("div", null, "Login failed recently. Update the cookie in " + a.file + "."));
      else meta.appendChild(el("div", null, "No cookie saved in this file yet."));
      card.appendChild(meta);
      if (editorOn && a.state !== "running" && a.state !== "empty") {
        var act = el("div", "actions");
        var busy = !!(S && S.switching);
        var sb = el("button", "btn primary sm", a.state === "failed" ? "Retry & switch" : "Switch to this account");
        sb.disabled = busy;
        if (busy && S.switching.number === a.number) sb.textContent = "Switching...";
        sb.onclick = function () { switchAccount(a.number); };
        act.appendChild(sb);
        card.appendChild(act);
      }
      box.appendChild(card);
    });
    renderRail(list);
  }
  function renderRail(list) {
    var box = $("#railAcc");
    box.innerHTML = "";
    list.forEach(function (a) {
      var label = { running: "RUNNING", rest: "REST", failed: "FAILED", empty: "NOT SET" }[a.state];
      var it = el("div", "it");
      var hd = el("div", "hd");
      hd.appendChild(el("span", null, "Account " + a.number));
      hd.appendChild(el("span", "badge " + a.state, label));
      it.appendChild(hd);
      var f = el("div", "ln2"); f.appendChild(document.createTextNode("File: ")); f.appendChild(el("b", null, a.file)); it.appendChild(f);
      if (a.state === "running" && a.accountId) { var i2 = el("div", "ln2"); i2.appendChild(document.createTextNode("Facebook ID: ")); i2.appendChild(el("b", null, a.accountId)); it.appendChild(i2); }
      if (a.state === "running" && a.since) { var i3 = el("div", "ln2"); i3.appendChild(document.createTextNode("Active since: ")); i3.appendChild(el("b", null, new Date(a.since).toLocaleString())); it.appendChild(i3); }
      if (a.state === "empty") it.appendChild(el("div", "ln2", "No cookie saved in this file yet."));
      box.appendChild(it);
    });
  }

  var switchClickAt = 0;
  function showSwitchMsg(text, cls) {
    var m = $("#switchMsg");
    m.className = "msg " + cls;
    m.textContent = text;
  }
  function switchAccount(n) {
    if (!confirm("Switch to Account " + n + " now? The bot will not restart - it logs in with that account automatically.")) return;
    switchClickAt = Date.now() + skew;
    showSwitchMsg("Switching to Account " + n + "...", "info");
    api("/api/account/switch", { method: "POST", body: { number: n } }).then(function (r) {
      if (r.already) { showSwitchMsg("Account " + n + " is already active.", "ok"); poll(); return; }
      pollSwitch(0);
    }).catch(function (e) { showSwitchMsg("\u274C " + e.message, "bad"); });
  }
  function pollSwitch(tries) {
    if (tries > 150) { showSwitchMsg("Still waiting - check the Live Logs tab.", "info"); return; }
    api("/api/status").then(function (s) {
      applyStatus(s);
      if (s.switching) {
        showSwitchMsg("Switching to Account " + s.switching.number + "... logging in (no restart)", "info");
        setTimeout(function () { pollSwitch(tries + 1); }, 1000);
        return;
      }
      var l = s.lastSwitch;
      if (l && l.at >= switchClickAt - 2000) showSwitchMsg((l.ok ? "\u2705 " : "\u274C ") + l.message, l.ok ? "ok" : "bad");
      else setTimeout(function () { pollSwitch(tries + 1); }, 1000);
    }).catch(function () { setTimeout(function () { pollSwitch(tries + 1); }, 1500); });
  }

  var firstStatus = true;
  function applyStatus(s) {
    S = s; fetchedAt = Date.now(); skew = s.now - fetchedAt;
    editorOn = s.editorEnabled;
    $("#roBanner").classList.toggle("hidden", editorOn);
    $$(".js-restart").forEach(function (b) { b.classList.toggle("hidden", !editorOn); });
    $("#filesLocked").classList.toggle("hidden", editorOn);
    $("#filesUi").classList.toggle("hidden", !editorOn);
    if (firstStatus) {
      firstStatus = false;
      $$(".skel").forEach(function (n) { n.classList.remove("skel"); });
    }
    if (editorOn && !treeLoaded && !$("#tab-files").classList.contains("hidden")) loadTree();

    var st = s.bot.state;
    var cls = st === "running" ? "ok" : st === "restarting" ? "warn" : "err";
    setAll(".js-state", st === "running" ? "Bot running" : st === "restarting" ? "Restarting..." : "Bot stopped");
    $$(".js-dot").forEach(function (n) { n.className = "dot js-dot " + cls; });
    $$(".js-pill").forEach(function (n) { n.className = "pill js-pill " + cls; });
    $$(".js-shield").forEach(function (n) { n.className = "shield js-shield " + (cls === "ok" ? "" : cls); });
    setAll(".js-bs", st === "running" ? "Bot is Running" : st === "restarting" ? "Bot is Restarting" : "Bot is Stopped");
    setAll(".js-bsmsg", st === "running" ? "All systems are working fine!" : st === "restarting" ? "Please wait, the bot is coming back up." : "The bot is not running. Check the Live Logs.");

    var sv = s.server, pct = sv.memTotal ? Math.round(sv.memUsed / sv.memTotal * 100) : 0;
    $("#stMem").textContent = bytes(sv.rss);
    $("#stMemSub").textContent = "System " + bytes(sv.memUsed) + " / " + bytes(sv.memTotal) + " (" + pct + "%)";
    $("#memBar").style.width = Math.min(100, pct) + "%";
    $("#stSys").textContent = sv.load[0].toFixed(2);
    $("#stSysSub").textContent = "Load avg " + sv.load.map(function (x) { return x.toFixed(2); }).join(" / ");
    $("#stBotSub").textContent = s.bot.restarts ? s.bot.restarts + " restart(s) since web start" : "No restarts";
    setAll(".js-node", sv.node);
    setAll(".js-plat", sv.platform);
    setAll(".js-cpu", String(sv.cpus));
    renderAccounts(s.accounts);
    tick();
  }

  function tick() {
    if (!S) return;
    var now = Date.now(), el2 = now - fetchedAt;
    var up = S.bot.state === "running" && S.bot.startedAt ? dur(now + skew - S.bot.startedAt) : "Offline";
    $("#stBot").textContent = up;
    setAll(".js-botup", up);
    $("#stSrv").textContent = dur(S.server.osUptimeMs + el2);
    $("#stSrvSub").textContent = "Web service up " + dur(S.server.processUptimeMs + el2);
  }
  setInterval(tick, 1000);

  function poll() { api("/api/status").then(applyStatus).catch(function () { }); }

  function doRestart() {
    if (!confirm("Restart the bot now?")) return;
    api("/api/restart", { method: "POST" }).then(function () { setTimeout(poll, 800); }).catch(function (e) { alert(e.message); });
  }
  $("#restartBtn").onclick = doRestart;
  $("#restartBtn2").onclick = doRestart;

  /* ---------- navigation, tabs, drawer, modal ---------- */
  function setTab(name) {
    $$(".tab").forEach(function (x) { x.classList.toggle("on", x.dataset.tab === name); });
    $("#tab-logs").classList.toggle("hidden", name !== "logs");
    $("#tab-files").classList.toggle("hidden", name !== "files");
    if (name === "files" && editorOn && !treeLoaded) loadTree();
  }
  function setNav(name) {
    $$(".navb, .rnav button").forEach(function (b) { b.classList.toggle("on", b.dataset.nav === name); });
  }
  $$(".tab").forEach(function (t) {
    t.onclick = function () { setTab(t.dataset.tab); setNav(t.dataset.tab); };
  });
  function openSide() { $("#side").classList.add("open"); $("#scrim").classList.add("on"); $("#menuBtn").setAttribute("aria-expanded", "true"); }
  function closeSide() { $("#side").classList.remove("open"); $("#scrim").classList.remove("on"); $("#menuBtn").setAttribute("aria-expanded", "false"); }
  $("#menuBtn").onclick = function () { $("#side").classList.contains("open") ? closeSide() : openSide(); };
  $("#scrim").onclick = closeSide;

  function row(label, value) {
    var d = el("div"); d.appendChild(el("span", null, label)); d.appendChild(el("b", null, value)); return d;
  }
  function openModal(kind) {
    var box = $("#modalBox"); box.innerHTML = "";
    var x = el("button", "btn sm close", "Close"); x.onclick = closeModal; box.appendChild(x);
    if (kind === "settings") {
      var h = el("h3"); h.appendChild(icon("gear")); h.appendChild(document.createTextNode("Panel settings")); box.appendChild(h);
      box.appendChild(el("p", "sub", "Current panel configuration (read from the running server)."));
      var kv = el("div", "kv");
      kv.appendChild(row("File editor & restart", editorOn ? "Enabled" : "Read-only"));
      kv.appendChild(row("Status refresh", "every 3 seconds"));
      kv.appendChild(row("Live log buffer", MAXL + " lines"));
      if (S) {
        kv.appendChild(row("Bot restarts", String(S.bot.restarts || 0)));
        kv.appendChild(row("Platform", S.server.platform));
        kv.appendChild(row("Node.js", S.server.node));
        kv.appendChild(row("CPU cores", String(S.server.cpus)));
      }
      var as = el("div"); as.appendChild(el("span", null, "Log auto-scroll"));
      var ab = el("button", "btn sm", autoScroll ? "On" : "Off");
      ab.onclick = function () { $("#scrollBtn").click(); ab.textContent = autoScroll ? "On" : "Off"; };
      as.appendChild(ab); kv.appendChild(as);
      box.appendChild(kv);
      if (!editorOn) box.appendChild(el("p", "note", "Set config.json → dashBoard.adminKey to 8+ characters to unlock the file editor and restart button."));
    } else {
      var logo = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      logo.setAttribute("viewBox", "0 0 120 120"); logo.setAttribute("class", "about-logo");
      logo.innerHTML = '<use href="#logo"/>';
      box.appendChild(logo);
      var t = el("h3", null, "NX GOAT-BOT-UPDATED"); t.style.justifyContent = "center"; box.appendChild(t);
      var p = el("p", "sub", "NX GOAT-BOT-UPDATED Control Panel v2.0 - created by xalman"); p.style.textAlign = "center"; box.appendChild(p);
      var links = el("div", "links");
      [["GitHub: maybe-nx", "https://github.com/maybe-nx"], ["Bot repository: GOAT-BOT-UPDATED", "https://github.com/maybe-nx/GOAT-BOT-UPDATED"]].forEach(function (l) {
        var a = el("a", null, l[0]); a.href = l[1]; a.target = "_blank"; a.rel = "noopener noreferrer"; links.appendChild(a);
      });
      box.appendChild(links);
    }
    $("#modal").classList.remove("hidden");
  }
  function closeModal() { $("#modal").classList.add("hidden"); }
  $("#modal").addEventListener("click", function (e) { if (e.target === this) closeModal(); });

  function go(name) {
    closeSide();
    if (name === "dashboard") { setNav("dashboard"); window.scrollTo({ top: 0, behavior: "smooth" }); }
    else if (name === "files" || name === "logs") { setTab(name); setNav(name); $("#panel").scrollIntoView({ behavior: "smooth", block: "start" }); }
    else if (name === "settings") openModal("settings");
    else if (name === "about") openModal("about");
    else if (name === "logout") doLogout();
  }
  $$("[data-nav]").forEach(function (b) { b.onclick = function () { go(b.dataset.nav); }; });

  var BASE = ["#5b6b9a", "#ef5a5a", "#34d399", "#f5c04a", "#6ea8ff", "#c084fc", "#22d3ee", "#d7ddf2"];
  var BRIGHT = ["#8b97bd", "#ff7b7b", "#5df0b4", "#ffd978", "#93bbff", "#d8a9ff", "#67e8f9", "#ffffff"];
  function c256(n) {
    if (n < 8) return BASE[n];
    if (n < 16) return BRIGHT[n - 8];
    if (n >= 232) { var g = 8 + (n - 232) * 10; return "rgb(" + g + "," + g + "," + g + ")"; }
    n -= 16; var r = Math.floor(n / 36), g2 = Math.floor(n % 36 / 6), b = n % 6;
    var f = function (v) { return v ? 55 + v * 40 : 0; };
    return "rgb(" + f(r) + "," + f(g2) + "," + f(b) + ")";
  }
  function ansiToNodes(str) {
    str = str.replace(/\x1b\[[0-9;?]*[A-Za-ln-z]/g, "");
    var re = /\x1b\[([0-9;]*)m/g, out = [], last = 0, m, st = { fg: null, bold: false, dim: false };
    function emit(txt) {
      if (!txt) return;
      var sp = document.createElement("span");
      sp.textContent = txt;
      if (st.fg) sp.style.color = st.fg;
      if (st.bold) sp.style.fontWeight = "700";
      if (st.dim) sp.style.opacity = ".65";
      out.push(sp);
    }
    while ((m = re.exec(str))) {
      emit(str.slice(last, m.index));
      last = re.lastIndex;
      var codes = m[1] === "" ? [0] : m[1].split(";").map(Number);
      for (var i = 0; i < codes.length; i++) {
        var c = codes[i];
        if (c === 0) { st.fg = null; st.bold = false; st.dim = false; }
        else if (c === 1) st.bold = true;
        else if (c === 2) st.dim = true;
        else if (c === 22) { st.bold = false; st.dim = false; }
        else if (c >= 30 && c <= 37) st.fg = BASE[c - 30];
        else if (c >= 90 && c <= 97) st.fg = BRIGHT[c - 90];
        else if (c === 39) st.fg = null;
        else if (c === 38) {
          if (codes[i + 1] === 2) { st.fg = "rgb(" + codes[i + 2] + "," + codes[i + 3] + "," + codes[i + 4] + ")"; i += 4; }
          else if (codes[i + 1] === 5) { st.fg = c256(codes[i + 2]); i += 2; }
        }
      }
    }
    emit(str.slice(last));
    return out;
  }
  function plain(str) { return str.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, ""); }

  var term = $("#term"), autoScroll = true, lvFilter = "all", rawLines = [], MAXL = 1500;

  function matches(div) {
    var q = $("#logSearch").value.trim().toLowerCase();
    if (lvFilter !== "all" && div.dataset.lv !== lvFilter) return false;
    if (q && div.dataset.t.indexOf(q) === -1) return false;
    return true;
  }
  function addLine(e) {
    var div = el("div", "ln " + (e.lv === "err" ? "err" : e.lv === "warn" ? "warn" : ""));
    if (e.line.indexOf("[WEB]") === 0) div.classList.add("web");
    ansiToNodes(e.line).forEach(function (n) { div.appendChild(n); });
    if (!div.childNodes.length) div.appendChild(document.createTextNode(" "));
    var p = plain(e.line);
    div.dataset.lv = e.lv; div.dataset.t = p.toLowerCase();
    div.style.display = matches(div) ? "" : "none";
    term.appendChild(div);
    rawLines.push(p);
    if (term.childNodes.length > MAXL) { term.removeChild(term.firstChild); rawLines.shift(); }
  }
  function afterAdd() {
    $("#lineCount").textContent = term.childNodes.length;
    if (autoScroll) term.scrollTop = term.scrollHeight;
  }
  function refilter() {
    Array.prototype.forEach.call(term.childNodes, function (d) { d.style.display = matches(d) ? "" : "none"; });
    if (autoScroll) term.scrollTop = term.scrollHeight;
  }
  $("#lvSeg").onclick = function (ev) {
    var b = ev.target.closest("button"); if (!b) return;
    lvFilter = b.dataset.lv;
    $$("#lvSeg button").forEach(function (x) { x.classList.toggle("on", x === b); });
    refilter();
  };
  $("#logSearch").oninput = refilter;
  $("#scrollBtn").onclick = function () {
    autoScroll = !autoScroll;
    this.textContent = "Auto-scroll: " + (autoScroll ? "on" : "off");
    if (autoScroll) term.scrollTop = term.scrollHeight;
  };
  term.addEventListener("wheel", function () { if (autoScroll && term.scrollTop + term.clientHeight < term.scrollHeight - 40) { autoScroll = false; $("#scrollBtn").textContent = "Auto-scroll: off"; } });
  term.addEventListener("touchmove", function () { if (autoScroll && term.scrollTop + term.clientHeight < term.scrollHeight - 40) { autoScroll = false; $("#scrollBtn").textContent = "Auto-scroll: off"; } }, { passive: true });
  $("#clearBtn").onclick = function () { term.innerHTML = ""; rawLines = []; $("#lineCount").textContent = 0; };
  $("#dlBtn").onclick = function () {
    var blob = new Blob([rawLines.join("\n")], { type: "text/plain" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = "goatbot-logs-" + Date.now() + ".txt"; a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  };

  var es = null, lastId = 0;
  function connectLogs() {
    if (es) es.close();
    es = new EventSource("/api/logs/stream");
    es.addEventListener("backlog", function (ev) {
      term.innerHTML = ""; rawLines = [];
      JSON.parse(ev.data).forEach(function (e) { addLine(e); lastId = e.id; });
      afterAdd();
      term.scrollTop = term.scrollHeight;
    });
    es.addEventListener("log", function (ev) {
      var e = JSON.parse(ev.data);
      if (e.id <= lastId) return;
      lastId = e.id; addLine(e); afterAdd();
    });
    es.onopen = function () { $("#liveDot").className = "dot ok"; $("#liveTxt").textContent = "live"; };
    es.onerror = function () {
      $("#liveDot").className = "dot warn"; $("#liveTxt").textContent = "reconnecting";
      api("/api/me").then(function (r) { if (!r.authed) showLogin(); }).catch(function () { });
    };
  }

  /* ---------- file manager ---------- */
  var treeLoaded = false, allFiles = [], currentPath = null, original = "", openDirs = {};
  var msg = function (t, k) {
    var m = $("#fileMsg"); m.className = "msg " + (k || "info"); m.textContent = "";
    if ((k || "info") === "info" && /\.\.\.$/.test(t)) m.appendChild(el("i", "spin"));
    m.appendChild(document.createTextNode(t));
  };

  function loadTree() {
    var box = $("#tree"); box.innerHTML = "";
    var ld = el("div", "loading"); ld.appendChild(el("i", "spin")); ld.appendChild(document.createTextNode("Loading files...")); box.appendChild(ld);
    api("/api/files").then(function (r) { allFiles = r.files; treeLoaded = true; renderTree(); })
      .catch(function (e) { box.innerHTML = ""; msg(e.message, "bad"); });
  }
  function renderTree() {
    var q = $("#fileSearch").value.trim().toLowerCase(), box = $("#tree");
    box.innerHTML = "";
    if (q) {
      allFiles.filter(function (f) { return f.path.toLowerCase().indexOf(q) !== -1; }).slice(0, 200).forEach(function (f) { box.appendChild(fileRow(f.path, f.path)); });
      return;
    }
    var root = {};
    allFiles.forEach(function (f) {
      var parts = f.path.split("/"), node = root;
      for (var i = 0; i < parts.length - 1; i++) { node = node[parts[i] + "/"] = node[parts[i] + "/"] || {}; }
      node[parts[parts.length - 1]] = f.path;
    });
    (function build(node, parent, prefix) {
      Object.keys(node).sort(function (a, b) {
        var da = a.slice(-1) === "/", db = b.slice(-1) === "/";
        if (da !== db) return da ? -1 : 1; return a.localeCompare(b);
      }).forEach(function (k) {
        if (k.slice(-1) === "/") {
          var id = prefix + k, d = el("div", "dir" + (openDirs[id] ? " open" : ""));
          d.appendChild(el("span", "chev", "\u203A"));
          d.appendChild(icon("folder-fill", "fo"));
          d.appendChild(el("span", "nm", k.slice(0, -1)));
          var kids = el("div", "kids" + (openDirs[id] ? "" : " hidden"));
          d.onclick = function () { openDirs[id] = !openDirs[id]; renderTree(); };
          parent.appendChild(d); parent.appendChild(kids);
          if (openDirs[id]) build(node[k], kids, id);
        } else parent.appendChild(fileRow(node[k], k));
      });
    })(root, box, "");
  }
  function fileRow(p, label) {
    var d = el("div", "file" + (p === currentPath ? " on" : ""));
    d.appendChild(icon("file", "fi"));
    d.appendChild(el("span", "nm", label));
    d.title = p; d.onclick = function () { openFile(p); };
    return d;
  }
  $("#fileSearch").oninput = renderTree;

  function dirty() { return currentPath !== null && $("#code").value !== original; }
  function openFile(p) {
    if (dirty() && !confirm("You have unsaved changes. Discard them?")) return;
    msg("Loading " + p + "...", "info");
    api("/api/file?path=" + encodeURIComponent(p)).then(function (r) {
      currentPath = r.path; original = r.content;
      $("#filePath").value = r.path; $("#code").value = r.content; $("#fileUrl").value = "";
      $("#fileMeta").textContent = bytes(r.size) + " \u00b7 modified " + new Date(r.mtime).toLocaleString();
      msg("Opened " + r.path, "ok"); renderTree();
    }).catch(function (e) { msg(e.message, "bad"); });
  }
  $("#reloadBtn").onclick = function () { if (currentPath) { original = $("#code").value; openFile(currentPath); } };
  $("#newBtn").onclick = function () {
    if (dirty() && !confirm("You have unsaved changes. Discard them?")) return;
    currentPath = null; original = ""; $("#code").value = ""; $("#filePath").value = "scripts/cmds/";
    $("#filePath").focus(); $("#fileMeta").textContent = "New file"; msg("Type the file path, paste code, then Save.", "info"); renderTree();
  };
  $("#urlBtn").onclick = function () {
    var u = $("#fileUrl").value.trim(); if (!u) return;
    msg("Downloading...", "info");
    api("/api/fetch-url", { method: "POST", body: { url: u } }).then(function (r) {
      $("#code").value = r.content; msg("Code loaded from URL - review it, then press Save.", "ok");
    }).catch(function (e) { msg(e.message, "bad"); });
  };

  function showApply(r, prefix) {
    var a = r.apply || {}, kind = a.mode === "hot" ? "ok" : a.mode === "restart" ? "ok" : a.mode === "manual" ? "info" : "ok";
    var icn = a.mode === "hot" ? "\u26A1 " : a.mode === "restart" ? "\uD83D\uDD04 " : a.mode === "manual" ? "\u2139\uFE0F " : "\u2705 ";
    msg(icn + (prefix || "") + (a.message || "Saved") + (r.backup ? "  (backup kept)" : ""), kind);
    if (a.mode === "restart") setTimeout(poll, 1500);
  }
  function afterSave(r) {
    currentPath = r.path; original = $("#code").value;
    $("#fileMeta").textContent = bytes(r.size) + " \u00b7 saved just now";
    if (!allFiles.some(function (f) { return f.path === r.path; })) loadTree(); else renderTree();
    showApply(r, r.path + ": ");
  }
  function save() {
    var p = $("#filePath").value.trim();
    if (!p || p.slice(-1) === "/") return msg("Enter a file path first", "bad");
    msg("Saving and applying...", "info");
    api("/api/file", { method: "POST", body: { path: p, content: $("#code").value } }).then(afterSave).catch(function (e) { msg("\u274C " + e.message, "bad"); });
  }
  $("#saveBtn").onclick = function () { save(); };
  $("#restoreBtn").onclick = function () {
    var p = $("#filePath").value.trim();
    if (!p || p.slice(-1) === "/") return msg("Open a file first", "bad");
    if (!confirm("Swap " + p + " with its previous saved version?")) return;
    msg("Restoring...", "info");
    api("/api/file/restore", { method: "POST", body: { path: p } }).then(function (r) {
      $("#code").value = r.content; afterSave(r);
    }).catch(function (e) { msg("\u274C " + e.message, "bad"); });
  };
  $("#code").addEventListener("keydown", function (e) {
    if (e.key === "Tab") {
      e.preventDefault();
      var t = this, s = t.selectionStart;
      t.value = t.value.slice(0, s) + "\t" + t.value.slice(t.selectionEnd);
      t.selectionStart = t.selectionEnd = s + 1;
    }
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") { closeModal(); closeSide(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && !$("#tab-files").classList.contains("hidden")) { e.preventDefault(); save(); }
  });
  window.addEventListener("beforeunload", function (e) { if (dirty()) { e.preventDefault(); e.returnValue = ""; } });

  function startApp() {
    poll(); setInterval(poll, 3000); connectLogs();
  }
  api("/api/me").then(function (r) { if (r.authed) showApp(); else showLogin(); }).catch(showLogin);
})();
</script>
</body>
</html>`;

startProject();

/**
 * Created by xalman
 */
