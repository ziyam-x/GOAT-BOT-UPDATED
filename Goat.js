/**
 * @author NTKhang (original), maintained by xalman
 * ! The source code is written by NTKhang, please don't change the author's name everywhere. Thank you for using
 * ! Official source code: https://github.com/maybe-nx-back/GOAT-BOT-UPDATED
 * ! If you do not download the source code from the above address, you are using an unknown version and at risk of having your account hacked
 */

const { compact: compactLog } = require('./logger/log.js');
process.on('unhandledRejection', error => console.log('[unhandledRejection]', compactLog(error)));
process.on('uncaughtException', error => console.log('[uncaughtException]', compactLog(error)));

const axios = require("axios");
const fs = require("fs-extra");
const google = require("googleapis").google;
const nodemailer = require("nodemailer");
const log = require('./logger/log.js');
const path = require("path");
const { applyRuntimeConfigToEnv } = require("./func/runtimeConfig");

process.env.BLUEBIRD_W_FORGOTTEN_RETURN = 0; 

function validJSON(pathDir) {
	if (!fs.existsSync(pathDir)) throw new Error(`File "${pathDir}" not found`);
	try {
		JSON.parse(fs.readFileSync(pathDir, "utf8"));
		return true;
	}
	catch (err) {
		throw new Error(`Invalid JSON: ${err.message}`);
	}
}

// Fixed to always use standard file names regardless of NODE_ENV
const dirConfig = path.normalize(`${__dirname}/config.json`);
const dirConfigCommands = path.normalize(`${__dirname}/configCommands.json`);
const dirAccount = path.normalize(`${__dirname}/account.txt`);

for (const pathDir of [dirConfig, dirConfigCommands]) {
	try {
		validJSON(pathDir);
	}
	catch (err) {
		log.error("CONFIG", `Invalid JSON file "${pathDir.replace(__dirname, "")}":\n${err.message.split("\n").map(line => `  ${line}`).join("\n")}\nPlease fix it and restart bot`);
		process.exit(0);
	}
}

const config = require(dirConfig);
applyRuntimeConfigToEnv(config);
if (config.whiteListMode?.whiteListIds && Array.isArray(config.whiteListMode.whiteListIds))
	config.whiteListMode.whiteListIds = config.whiteListMode.whiteListIds.map(id => id.toString());
const configCommands = require(dirConfigCommands);

global.GoatBot = {
	startTime: Date.now() - process.uptime() * 1000, 
	commands: new Map(), 
	eventCommands: new Map(), 
	commandFilesPath: [], 
	eventCommandsFilesPath: [], 
	aliases: new Map(), 
	onFirstChat: [], 
	onChat: [], 
	onEvent: [], 
	onReply: new Map(), 
	onReaction: new Map(), 
	onAnyEvent: [], 
	config, 
	configCommands, 
	envCommands: {}, 
	envEvents: {}, 
	envGlobal: {}, 
	reLoginBot: function () { }, 
	Listening: null, 
	oldListening: [], 
	callbackListenTime: {}, 
	storage5Message: [], 
	fcaApi: null, 
	botID: null 
};

global.db = {
	allThreadData: [],
	allUserData: [],
	allDashBoardData: [],
	allGlobalData: [],
	threadModel: null,
	userModel: null,
	dashboardModel: null,
	globalModel: null,
	threadsData: null,
	usersData: null,
	dashBoardData: null,
	globalData: null,
	receivedTheFirstMessage: {}
};

global.client = {
	dirConfig,
	dirConfigCommands,
	dirAccount,
	countDown: {},
	cache: {},
	database: {
		creatingThreadData: [],
		creatingUserData: [],
		creatingDashBoardData: [],
		creatingGlobalData: []
	},
	commandBanned: configCommands.commandBanned
};

const utils = require("./utils.js");
global.utils = utils;
const { colors } = utils;

global.temp = {
	createThreadData: [],
	createUserData: [],
	createThreadDataError: [], 
	filesOfGoogleDrive: {
		arraybuffer: {},
		stream: {},
		fileNames: {}
	},
	contentScripts: {
		cmds: {},
		events: {}
	}
};

const watchAndReloadConfig = (dir, type, prop, logName) => {
	let lastModified = fs.statSync(dir).mtimeMs;
	let isFirstModified = true;

	fs.watch(dir, (eventType) => {
		if (eventType === type) {
			const oldConfig = global.GoatBot[prop];
			setTimeout(() => {
				try {
					if (isFirstModified) {
						isFirstModified = false;
						return;
					}
					if (lastModified === fs.statSync(dir).mtimeMs) {
						return;
					}
					global.GoatBot[prop] = JSON.parse(fs.readFileSync(dir, 'utf-8'));
					log.success(logName, `Reloaded ${dir.replace(process.cwd(), "")}`);
				}
				catch (err) {
					log.warn(logName, `Can't reload ${dir.replace(process.cwd(), "")}`);
					global.GoatBot[prop] = oldConfig;
				}
				finally {
					lastModified = fs.statSync(dir).mtimeMs;
				}
			}, 200);
		}
	});
};

watchAndReloadConfig(dirConfigCommands, 'change', 'configCommands', 'CONFIG COMMANDS');
watchAndReloadConfig(dirConfig, 'change', 'config', 'CONFIG');

global.GoatBot.envGlobal = global.GoatBot.configCommands.envGlobal;
global.GoatBot.envCommands = global.GoatBot.configCommands.envCommands;
global.GoatBot.envEvents = global.GoatBot.configCommands.envEvents;

const getText = global.utils.getText;

if (config.autoRestart) {
	const time = config.autoRestart.time;
	if (!isNaN(time) && time > 0) {
		utils.log.info("AUTO RESTART", getText("Goat", "autoRestart1", utils.convertTime(time, true)));
		setTimeout(() => {
			utils.log.info("AUTO RESTART", "Restarting...");
			process.exit(2);
		}, time);
	}
	else if (typeof time == "string" && time.match(/^((((\d+,)+\d+|(\d+(\/|-|#)\d+)|\d+L?|\*(\/\d+)?|L(-\d+)?|\?|[A-Z]{3}(-[A-Z]{3})?) ?){5,7})$/gmi)) {
		utils.log.info("AUTO RESTART", getText("Goat", "autoRestart2", time));
		const cron = require("node-cron");
		cron.schedule(time, () => {
			utils.log.info("AUTO RESTART", "Restarting...");
			process.exit(2);
		});
	}
}

(async () => {
	const gmailAccount = (config.credentials && config.credentials.gmailAccount) || {};
	const { email, clientId, clientSecret, refreshToken } = gmailAccount;
	const hasGoogleCredentials = Boolean(email && clientId && clientSecret && refreshToken);
	global.utils.transporter = null;
	global.utils.sendMail = async () => {
		throw new Error("Gmail is not configured. Add Gmail OAuth credentials before using email notifications.");
	};

	if (hasGoogleCredentials) {
		try {
			const oauthClient = new google.auth.OAuth2(clientId, clientSecret);
			oauthClient.setCredentials({ refresh_token: refreshToken });
			const accessToken = await oauthClient.getAccessToken();
			const transporter = nodemailer.createTransport({
				host: "smtp.gmail.com",
				service: "Gmail",
				auth: { type: "OAuth2", user: email, clientId, clientSecret, refreshToken, accessToken }
			});
			global.utils.transporter = transporter;
			global.utils.sendMail = async ({ to, subject, text, html, attachments }) => transporter.sendMail({
				from: email, to, subject, text, html, attachments
			});
		} catch (err) {
			utils.log.warn("GOOGLE", `Gmail integration disabled: ${err.message}`);
		}
	} else {
		utils.log.info("GOOGLE", "Gmail/Drive integrations are optional and are not configured.");
	}

	try {
		const rawData = (await axios.get("https://raw.githubusercontent.com/maybe-nx-back/GOAT-BOT-UPDATED/main/package.json")).data;
		const { version } = typeof rawData === "string" ? JSON.parse(rawData) : rawData;
		const currentVersion = require("./package.json").version;
		if (compareVersion(version, currentVersion) === 1)
			utils.log.master("NEW VERSION", getText(
				"Goat",
				"newVersionDetected",
				colors.gray(currentVersion),
			colors.hex("#eb6a07", version),
			colors.hex("#eb6a07", "node update")
		));
	} catch (e) {
		utils.log.err("Goat", "Failed to check for new version", e);
	}

	if (hasGoogleCredentials) {
		try {
			utils.drive.parentID = await utils.drive.checkAndCreateParentFolder("GoatBot");
		} catch (err) {
			utils.log.warn("GOOGLE DRIVE", `Drive integration disabled: ${err.message}`);
		}
	}

	// Always require the standard login.js
	require(`./bot/login/login.js`);
})().catch(err => {
	utils.log.err("STARTUP", "GOAT bot startup failed", err);
	process.exitCode = 1;
});

function compareVersion(version1, version2) {
	const v1 = version1.split(".");
	const v2 = version2.split(".");
	for (let i = 0; i < 3; i++) {
		if (parseInt(v1[i]) > parseInt(v2[i]))
			return 1; 
		if (parseInt(v1[i]) < parseInt(v2[i]))
			return -1; 
	}
	return 0; 
	}
			
