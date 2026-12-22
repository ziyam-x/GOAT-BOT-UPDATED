import { EventEmitter } from "events";

export type Callback<T = unknown> = (error: Error | null, value?: T) => void;

export interface LoginData {
  appState?: unknown;
  Cookie?: string;
  email?: string;
  password?: string;
  [key: string]: unknown;
}

export interface LoginOptions {
  [key: string]: unknown;
}

export interface SessionDiagnostics {
  generatedAt: string;
  library: { name: string; version: string | null };
  node: string;
  /** `uid` is only the last 4 digits, e.g. "…0001". */
  account: { uid: string; loggedIn: boolean };
  cookies: {
    total: number;
    present: { c_user: boolean; xs: boolean; datr: boolean; sb: boolean; fr: boolean };
    persistent: number;
    session: number;
    expired: number;
    xsExpiresAt: string | null;
    soonestExpiry: { name: string; at: string } | null;
  };
  session: {
    ending: boolean;
    /** true after a checkpoint / account notice: automatic login and reconnect are stopped. */
    manualActionRequired: boolean;
    autoLoginInProgress: boolean;
    credentialLoginsLastHour: number;
    credentialLoginRetryInMs: number;
  };
  mqtt: {
    connected: boolean;
    reconnectAttempts: number;
    reconnectScheduled: boolean;
    lastSyncAt: string | null;
    protocol: { pubackFlagsNormalized: number; lastPubackFlags: number | null; framingLost: number };
  };
  lastError: {
    category: "verification_required" | "login_blocked" | "auth_expired" | "rate_limited" | "network" | "server" | "client" | "parse" | "unknown";
    code: string | null;
    status: number;
    at: string;
  } | null;
}

export interface FcaApi {
  [method: string]: any;
  getAppState?: () => unknown;
  /** Safe-to-share session health snapshot: no cookie values, tokens or credentials. */
  getSessionDiagnostics?: () => SessionDiagnostics;
  listenMqtt?: (...args: any[]) => any;
  sendMessage?: (...args: any[]) => any;

  // ---- 8.0.0 Messenger ports (by xalman) ----------------------------------
  searchMusic?: (query: string, options?: { limit?: number; cursor?: string }, callback?: Callback<any>) => Promise<any[]>;
  sendMusicSticker?: (track: any, threadID: string | number, callback?: Callback<any>) => Promise<any>;
  stickers?: (trackOrQuery: any, threadID: string | number, callback?: Callback<any>) => Promise<any>;
  bumpMessage?: (messageID: string, threadID: string | number, options?: { body?: string; text?: string }, callback?: Callback<any>) => Promise<any>;
  OnceView?: {
    isViewOnce(event: any, attachment?: any): boolean;
    track(event: any): Promise<any>;
    onReceived(fn: (record: any, event: any) => void): () => boolean;
    get(messageID: string): any;
    show(messageID: string, threadID: string | number, callback?: Callback<any>): Promise<any>;
    send(threadID: string | number, media: unknown, options?: unknown, callback?: Callback<any>): Promise<any>;
    clear(): void;
    capabilities(): { send: boolean; sendReason: string; receive: string; show: string };
  };
  follow?: (userID: string | number, shouldFollow?: boolean, callback?: Callback<any>) => Promise<any>;
  suggestFriend?: (count?: number, cursor?: string | null, callback?: Callback<any>) => Promise<any>;
  /** Upload and send a playable audio file through the existing LightSpeed MEDIA path. */
  sendAudio?: (threadID: string | number, audio: string | Buffer | NodeJS.ReadableStream | { path?: string; buffer?: Buffer; stream?: NodeJS.ReadableStream }, caption?: string, callback?: Callback<any>) => Promise<any>;
  /** Alias of sendAudio; sends an uploaded audio attachment, not a native music/XMA card. */
  sendMusic?: (threadID: string | number, audio: string | Buffer | NodeJS.ReadableStream | { path?: string; buffer?: Buffer; stream?: NodeJS.ReadableStream }, caption?: string, callback?: Callback<any>) => Promise<any>;

  // ---- 7.7.6 additions (Nexus parity) -------------------------------------
  /** Stop the MQTT listener gracefully (also stops the realtime stream). */
  stopListenMqtt?: (callback?: (err?: Error | null) => void) => Promise<void>;
  /** Realtime (DGW WebSocket) stream. Only one stream per session; a new call replaces the old one. */
  listenRealtime?: (callback?: (err: Error | null, notification?: any) => void) => RealtimeStream;
  listenNotification?: () => { start(callback?: (err: Error | null, notification?: any) => void): RealtimeStream; stop(): void };
  /** Publish a raw LightSpeed task over MQTT and wait for its ack. */
  lsTask?: (opts: { taskType?: string; tasks: any | any[]; versionId?: string; appId?: string; dataTraceId?: string | null }) => Promise<any>;
  getLsVersionId?: () => Promise<string>;
  changeAvatarV2?: (imageUrlOrStream: string | NodeJS.ReadableStream, caption?: string, callback?: (err: any, ok?: boolean) => void) => Promise<boolean>;
  changeBlockedStatusMqtt?: (userID: string, blocked: boolean, type?: "messenger" | "facebook", callback?: (err: any, res?: { userID: string; blocked: boolean; type: string }) => void) => Promise<{ userID: string; blocked: boolean; type: string }>;
  changeName?: (...args: any[]) => any;
  changeUsername?: (...args: any[]) => any;
  getUID?: (...args: any[]) => any;
  getAvatarUser?: (...args: any[]) => any;
  searchFriends?: (...args: any[]) => any;
  sendFriendRequest?: (...args: any[]) => any;
  setActiveStatus?: (...args: any[]) => any;
  setProfileGuard?: (...args: any[]) => any;
  setProfileLock?: (...args: any[]) => any;
  createPost?: (...args: any[]) => any;
  createCommentPost?: (...args: any[]) => any;
  sendComment?: (...args: any[]) => any;
  note?: (...args: any[]) => any;
  setStoryReaction?: (...args: any[]) => any;
  setStorySeen?: (...args: any[]) => any;
  storyManager?: (...args: any[]) => any;
  shareLink?: (text: string, url: string, threadID: string | number, callback?: (err: any, res?: { threadID: string; messageID: string | null }) => void) => Promise<{ threadID: string; messageID: string | null }>;
  sendButtons?: (callToActions: string, text: string, threadID: string | number, messageID?: string, callback?: (err: any, res?: any) => void) => Promise<any>;
  votePoll?: (...args: any[]) => any;
  generateAndSetTheme?: (...args: any[]) => any;
  getThreadTheme?: (...args: any[]) => any;
  stickerStore?: (...args: any[]) => any;
  getCtx?: (...args: any[]) => any;
  getOptions?: (...args: any[]) => any;
  getRegion?: (...args: any[]) => any;
}

export interface RealtimeStream extends NodeJS.EventEmitter {
  stop(): void;
}

export interface Namespace {
  [method: string]: any;
}

export interface FcaClient {
  raw: FcaApi;
  messages: Namespace;
  threads: Namespace;
  users: Namespace;
  account: Namespace;
  realtime: Namespace;
  http: Namespace;
  scheduler: Namespace;
}

export interface MessengerBotOptions {
  commandPrefix?: string;
  enableComposer?: boolean;
  stopOnSignals?: boolean;
  maxEventListeners?: number;
}

export interface LaunchOptions {
  stopOnSignals?: boolean;
}

export type Middleware = (context: MessengerContext, next: () => Promise<void>) => unknown;
export type ErrorHandler = (error: unknown, context: MessengerContext) => unknown;

export class MessengerContext {
  constructor(bot: MessengerBot, event: any);
  bot: MessengerBot;
  event: any;
  readonly threadID: string | undefined;
  readonly senderID: string | undefined;
  readonly messageID: string | undefined;
  readonly body: string | undefined;
  readonly message: any;
  readonly text: string;
  reply(payload: any, callback?: Callback): any;
  replyAsync(payload: any): Promise<any>;
}

export class MessengerBot extends EventEmitter {
  constructor(api: FcaApi, options?: MessengerBotOptions);
  static connect(credentials: LoginData, options?: LoginOptions & MessengerBotOptions): Promise<MessengerBot>;
  readonly api: FcaApi;
  readonly client: FcaClient;
  commandPrefix: string;
  use(middleware: Middleware): this;
  command(name: string, handler: (context: MessengerContext) => unknown): this;
  hears(trigger: string | RegExp, handler: (context: MessengerContext) => unknown): this;
  catch(handler: ErrorHandler): this;
  startListening(): this;
  launch(options?: LaunchOptions): Promise<this>;
  stop(): Promise<void>;
}

export interface ThreadInfoSyncOptions {
  refreshParticipants?: boolean;
  invalidateOnUnknownEvent?: boolean;
  logger?: (...args: any[]) => void;
}

export function login(
  loginData: LoginData,
  options?: LoginOptions,
  callback?: Callback<FcaApi>
): Promise<FcaApi> | void;

export function createFcaClient(api: FcaApi): FcaClient;
export function createMessengerBot(
  credentials: LoginData,
  options?: LoginOptions & MessengerBotOptions
): Promise<MessengerBot>;
export function attachThreadInfoRealtimeSync(
  api: FcaApi,
  options?: ThreadInfoSyncOptions
): () => void;
export function applyThreadInfoRealtimeEvent(
  api: FcaApi,
  event: any,
  options?: ThreadInfoSyncOptions
): Promise<unknown>;

declare const exportedLogin: typeof login & {
  default: typeof login;
  login: typeof login;
  createFcaClient: typeof createFcaClient;
  MessengerBot: typeof MessengerBot;
  createMessengerBot: typeof createMessengerBot;
  MessengerContext: typeof MessengerContext;
  attachThreadInfoRealtimeSync: typeof attachThreadInfoRealtimeSync;
  applyThreadInfoRealtimeEvent: typeof applyThreadInfoRealtimeEvent;
};

export = exportedLogin;