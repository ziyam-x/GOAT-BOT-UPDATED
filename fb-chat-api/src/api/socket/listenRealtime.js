"use strict";
// listenRealtime - Facebook realtime (DGW WebSocket) notification stream.

const WebSocket = require("ws");
const EventEmitter = require("events");
const utils = require("../../utils/nexusCompat");
const HttpsProxyAgent = require("https-proxy-agent");

function formatNotification(data) {
    if (!data.data || !data.data.viewer) return null;
    const notifEdge = data.data.viewer.notifications_page?.edges?.[1]?.node?.notif;
    if (!notifEdge) return null;

    return {
        type: "notification",
        notifID: notifEdge.notif_id,
        body: notifEdge.body?.text,
        senderID: Object.keys(notifEdge.tracking.from_uids || {})[0],
        url: notifEdge.url,
        timestamp: notifEdge.creation_time.timestamp,
        seenState: notifEdge.seen_state,
    };
}

module.exports = function (defaultFuncs, api, ctx) {
    const MAX_BACKOFF_MS = 60000;

        const subscriptions = [
            '{"x-dgw-app-XRSS-method":"Falco","x-dgw-app-xrs-body":"true","x-dgw-app-XRS-Accept-Ack":"RSAck","x-dgw-app-XRSS-http_referer":"https://www.facebook.com/friends"}',
            '{"x-dgw-app-XRSS-method":"FBGQLS:USER_ACTIVITY_UPDATE_SUBSCRIBE","x-dgw-app-XRSS-doc_id":"9525970914181809","x-dgw-app-XRSS-routing_hint":"UserActivitySubscription","x-dgw-app-xrs-body":"true","x-dgw-app-XRS-Accept-Ack":"RSAck","x-dgw-app-XRSS-http_referer":"https://www.facebook.com/friends"}',
            '{"x-dgw-app-XRSS-method":"FBGQLS:ACTOR_GATEWAY_EXPERIENCE_SUBSCRIBE","x-dgw-app-XRSS-doc_id":"24191710730466150","x-dgw-app-XRSS-routing_hint":"CometActorGatewayExperienceSubscription","x-dgw-app-xrs-body":"true","x-dgw-app-XRS-Accept-Ack":"RSAck","x-dgw-app-XRSS-http_referer":"https://www.facebook.com/friends"}',
            `{"x-dgw-app-XRSS-method":"FBLQ:comet_notifications_live_query_experimental","x-dgw-app-XRSS-doc_id":"9784489068321501","x-dgw-app-XRSS-actor_id":"${ctx.userID}","x-dgw-app-XRSS-page_id":"${ctx.userID}","x-dgw-app-XRSS-request_stream_retry":"false","x-dgw-app-xrs-body":"true","x-dgw-app-XRS-Accept-Ack":"RSAck","x-dgw-app-XRSS-http_referer":"https://www.facebook.com/friends"}`,
            '{"x-dgw-app-XRSS-method":"FBGQLS:FRIEND_REQUEST_CONFIRM_SUBSCRIBE","x-dgw-app-XRSS-doc_id":"9687616244672204","x-dgw-app-XRSS-routing_hint":"FriendingCometFriendRequestConfirmSubscription","x-dgw-app-xrs-body":"true","x-dgw-app-XRS-Accept-Ack":"RSAck","x-dgw-app-XRSS-http_referer":"https://www.facebook.com/friends"}',
            '{"x-dgw-app-XRSS-method":"FBGQLS:FRIEND_REQUEST_RECEIVE_SUBSCRIBE","x-dgw-app-XRSS-doc_id":"24047008371656912","x-dgw-app-XRSS-routing_hint":"FriendingCometFriendRequestReceiveSubscription","x-dgw-app-xrs-body":"true","x-dgw-app-XRS-Accept-Ack":"RSAck","x-dgw-app-XRSS-http_referer":"https://www.facebook.com/friends"}',
            '{"x-dgw-app-XRSS-method":"FBGQLS:RTWEB_CALL_BLOCKED_SETTING_SUBSCRIBE","x-dgw-app-XRSS-doc_id":"24429620016626810","x-dgw-app-XRSS-routing_hint":"RTWebCallBlockedSettingSubscription_CallBlockSettingSubscription","x-dgw-app-xrs-body":"true","x-dgw-app-XRS-Accept-Ack":"RSAck","x-dgw-app-XRSS-http_referer":"https://www.facebook.com/friends"}',
            '{"x-dgw-app-XRSS-method":"PresenceUnifiedJSON","x-dgw-app-xrs-body":"true","x-dgw-app-XRS-Accept-Ack":"RSAck","x-dgw-app-XRSS-http_referer":"https://www.facebook.com/friends"}',
            '{"x-dgw-app-XRSS-method":"FBGQLS:MESSENGER_CHAT_TABS_NOTIFICATION_SUBSCRIBE","x-dgw-app-XRSS-doc_id":"23885219097739619","x-dgw-app-XRSS-routing_hint":"MWChatTabsNotificationSubscription_MessengerChatTabsNotificationSubscription","x-dgw-app-xrs-body":"true","x-dgw-app-XRS-Accept-Ack":"RSAck","x-dgw-app-XRSS-http_referer":"https://www.facebook.com/friends"}',
            '{"x-dgw-app-XRSS-method":"FBGQLS:BATCH_NOTIFICATION_STATE_CHANGE_SUBSCRIBE","x-dgw-app-XRSS-doc_id":"30300156509571373","x-dgw-app-XRSS-routing_hint":"CometBatchNotificationsStateChangeSubscription","x-dgw-app-xrs-body":"true","x-dgw-app-XRS-Accept-Ack":"RSAck","x-dgw-app-XRSS-http_referer":"https://www.facebook.com/friends"}',
            '{"x-dgw-app-XRSS-method":"FBGQLS:NOTIFICATION_STATE_CHANGE_SUBSCRIBE","x-dgw-app-XRSS-doc_id":"23864641996495578","x-dgw-app-XRSS-routing_hint":"CometNotificationsStateChangeSubscription","x-dgw-app-xrs-body":"true","x-dgw-app-XRS-Accept-Ack":"RSAck","x-dgw-app-XRSS-http_referer":"https://www.facebook.com/friends"}',
            '{"x-dgw-app-XRSS-method":"FBGQLS:NOTIFICATION_STATE_CHANGE_SUBSCRIBE","x-dgw-app-XRSS-doc_id":"9754477301332178","x-dgw-app-XRSS-routing_hint":"CometFriendNotificationsStateChangeSubscription","x-dgw-app-xrs-body":"true","x-dgw-app-XRS-Accept-Ack":"RSAck","x-dgw-app-XRSS-http_referer":"https://www.facebook.com/friends"}'
        ];

    /**
     * Start the realtime stream. Only one stream is kept per session: calling
     * this again stops the previous stream first, so listeners never stack up.
     * Returns an EventEmitter ("notification" | "payload" | "success" | "error")
     * with a stop() method. Callback style: callback(err, notification).
     */
    function listenRealtime(callback) {
        if (ctx._realtimeEmitter && typeof ctx._realtimeEmitter.stop === "function") {
            try { ctx._realtimeEmitter.stop(); } catch (_) { /* ignore */ }
        }

        const emitter = new EventEmitter();
        let ws = null;
        let reconnectTimeout = null;
        let keepAliveInterval = null;
        let stopped = false;
        let attempts = 0;

        if (typeof callback === "function") {
            emitter.on("notification", (data) => callback(null, data));
            emitter.on("error", (err) => callback(err));
        } else {
            // An EventEmitter with no "error" listener throws; keep the process alive.
            emitter.on("error", () => { });
        }

        function clearTimers() {
            if (keepAliveInterval) { clearInterval(keepAliveInterval); keepAliveInterval = null; }
            if (reconnectTimeout) { clearTimeout(reconnectTimeout); reconnectTimeout = null; }
        }

        function scheduleReconnect() {
            if (stopped || ctx._ending || ctx.loggedIn === false) return;
            if (reconnectTimeout) return;
            const delay = Math.min(MAX_BACKOFF_MS, 3000 * Math.pow(2, Math.min(attempts, 5)));
            attempts++;
            reconnectTimeout = setTimeout(() => { reconnectTimeout = null; connect(); }, delay);
            if (reconnectTimeout.unref) reconnectTimeout.unref();
        }

        function handleMessage(data) {
            try {
                const text = data.toString("utf8");
                const jsonStart = text.indexOf("{");
                if (jsonStart === -1) return;
                const jsonData = JSON.parse(text.substring(jsonStart));
                if (jsonData.code === 200) {
                    emitter.emit("success", jsonData);
                    return;
                }
                const formatted = formatNotification(jsonData);
                if (formatted) emitter.emit("notification", formatted);
                else emitter.emit("payload", jsonData);
            } catch (err) {
                utils.error("listenRealtime", "Error parsing WebSocket message: " + err.message);
                emitter.emit("error", err);
            }
        }

        function connect() {
            if (stopped) return;
            try {
                const queryParams = new URLSearchParams({
                    "x-dgw-appid": "2220391788200892",
                    "x-dgw-appversion": "0",
                    "x-dgw-authtype": "1:0",
                    "x-dgw-version": "5",
                    "x-dgw-uuid": String(ctx.userID),
                    "x-dgw-tier": "prod",
                    "x-dgw-deviceid": String(ctx.clientID),
                    "x-dgw-app-stream-group": "group1"
                });
                const url = (ctx._realtimeGatewayUrl || "wss://gateway.facebook.com/ws/realtime") + "?" + queryParams.toString();
                // api.getCookies() returns a proper "name=value; name=value" header
                const cookies = typeof api.getCookies === "function" ? api.getCookies() : "";
                if (!cookies) throw new Error("No session cookies available (login required)");

                const wsOptions = {
                    headers: {
                        "Cookie": cookies,
                        "Origin": "https://www.facebook.com",
                        "User-Agent": ctx.globalOptions.userAgent,
                        "Referer": "https://www.facebook.com",
                        "Host": new URL(url).hostname,
                        "Accept-Language": "en-US,en;q=0.9"
                    }
                };
                if (ctx.globalOptions.proxy) {
                    wsOptions.agent = new HttpsProxyAgent(ctx.globalOptions.proxy);
                }

                ws = new WebSocket(url, wsOptions);
                const socket = ws;

                socket.on("open", () => {
                    attempts = 0;
                    subscriptions.forEach((payload, index) => {
                        const body = Buffer.from(payload);
                        // [type=14, stream index, uint16 BE payload length] + payload + 2 zero bytes
                        const prefix = Buffer.from([14, index, (body.length >> 8) & 0xff, body.length & 0xff]);
                        socket.send(Buffer.concat([prefix, body, Buffer.from([0, 0])]));
                    });
                    if (keepAliveInterval) clearInterval(keepAliveInterval);
                    keepAliveInterval = setInterval(() => {
                        if (socket.readyState === WebSocket.OPEN) socket.send("ping");
                    }, 10000);
                    if (keepAliveInterval.unref) keepAliveInterval.unref();
                });

                socket.on("message", handleMessage);

                socket.on("unexpected-response", (_req, res) => {
                    const code = res && res.statusCode;
                    if (code === 401 || code === 403) {
                        // Session rejected: do not hammer the gateway, ask for a valid re-login instead.
                        const err = new Error("listenRealtime: gateway rejected the session (HTTP " + code + "). A valid re-login is required.");
                        utils.error("listenRealtime", err.message);
                        emitter.emit("error", err);
                        stop();
                    }
                });

                socket.on("error", (err) => {
                    utils.error("listenRealtime", "WebSocket error: " + (err && err.message ? err.message : err));
                    if (!stopped) emitter.emit("error", err);
                });

                socket.on("close", () => {
                    if (keepAliveInterval) { clearInterval(keepAliveInterval); keepAliveInterval = null; }
                    if (ws === socket) ws = null;
                    scheduleReconnect();
                });
            } catch (err) {
                utils.error("listenRealtime", "Connection error: " + err.message);
                emitter.emit("error", err);
                scheduleReconnect();
            }
        }

        function stop() {
            if (stopped) return;
            stopped = true;
            clearTimers();
            const socket = ws;
            ws = null;
            if (socket) {
                try { socket.removeAllListeners("message"); } catch (_) { /* ignore */ }
                try { socket.close(); } catch (_) { try { socket.terminate(); } catch (_e) { /* ignore */ } }
            }
            if (ctx._realtimeEmitter === emitter) ctx._realtimeEmitter = null;
            emitter.emit("stopped");
        }

        emitter.stop = stop;
        ctx._realtimeEmitter = emitter;
        connect();
        return emitter;
    }

    // Make sure the stream is torn down when the MQTT session is fully stopped.
    listenRealtime.stopAll = function () {
        if (ctx._realtimeEmitter) ctx._realtimeEmitter.stop();
    };

    return listenRealtime;
};
