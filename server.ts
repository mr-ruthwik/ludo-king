import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';

const IST = 330 * 60000;
const DAY = 86400000;
const SPIN_WAIT = 3600000;
const ROOM_TTL_MS = 7200000;
const INVITE_HOST = 50000;
const INVITE_JOIN = 25000;
const GOOGLE_SIGNIN_COINS = 10000;
const GOOGLE_SIGNIN_GEMS = 1000;
const PORT = Number(process.env['PORT']) || 3000;

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_PATH = path.resolve(DATA_DIR, 'ludo-store.json');

const SESSION_COOKIE_NAME = 'ludo_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 2000;

function loadOrCreateTokenSecret(): string {
  const fromEnv = process.env['SESSION_SECRET'];
  if (fromEnv && fromEnv.length >= 16) return fromEnv;
  const secretPath = path.resolve(DATA_DIR, '.token-secret');
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(secretPath)) {
      const existing = fs.readFileSync(secretPath, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    const created = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretPath, created, { mode: 0o600 });
    return created;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const TOKEN_SECRET = loadOrCreateTokenSecret();
const CRED_KEY = crypto
  .createHash('sha256')
  .update(process.env['CREDENTIAL_SECRET'] || TOKEN_SECRET)
  .digest();
const QR_BACKUP_KEY = crypto
  .createHash('sha256')
  .update('ludo-qr-backup-v1:')
  .update(CRED_KEY)
  .digest();
const QR_TOKEN_PREFIX = 'LUDOQR1.';
const DUMMY_SALT = '00112233445566778899aabbccddeeff';
const DUMMY_HASH = crypto.scryptSync('0000', DUMMY_SALT, 32).toString('hex');

const isFourDigit = (v: unknown): v is string => typeof v === 'string' && /^\d{4}$/.test(v);

function hashVerifyCode(code: string, salt: string): string {
  return crypto.scryptSync(code, salt, 32).toString('hex');
}

function verifyCodeHashMatch(code: string, salt: string, expectedHex: string): boolean {
  try {
    const actual = crypto.scryptSync(code, salt, 32);
    const expected = Buffer.from(expectedHex, 'hex');
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function digestVerifyCode(code: string): string {
  return crypto.createHmac('sha256', CRED_KEY).update(`vc:${code}`).digest('hex');
}

function encryptVerifyCode(code: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', CRED_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptVerifyCode(enc: string | undefined): string | null {
  if (!enc || typeof enc !== 'string') return null;
  const parts = enc.split(':');
  if (parts.length !== 3) return null;
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto.createDecipheriv('aes-256-gcm', CRED_KEY, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const dec = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
    return isFourDigit(dec) ? dec : null;
  } catch {
    return null;
  }
}

interface QrBackupPayload {
  v: 1;
  uid: string;
  pid: string;
  vd: string;
  iat: number;
}

function encryptQrBackupToken(user: UserRecord, verifyDigest: string): string {
  const payload: QrBackupPayload = {
    v: 1,
    uid: user.uid,
    pid: user.pid,
    vd: verifyDigest,
    iat: Date.now(),
  };
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', QR_BACKUP_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${QR_TOKEN_PREFIX}${Buffer.concat([iv, tag, encrypted]).toString('base64url')}`;
}

function decryptQrBackupToken(raw: unknown): QrBackupPayload | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith(QR_TOKEN_PREFIX) || trimmed.length > 512) return null;
  const encoded = trimmed.slice(QR_TOKEN_PREFIX.length);
  if (!encoded || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  try {
    const buf = Buffer.from(encoded, 'base64url');
    if (buf.length < 29) return null;
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const data = buf.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', QR_BACKUP_KEY, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plain) as Partial<QrBackupPayload>;
    if (
      !parsed ||
      parsed.v !== 1 ||
      typeof parsed.uid !== 'string' ||
      !parsed.uid ||
      !isFourDigit(parsed.pid) ||
      typeof parsed.vd !== 'string' ||
      !/^[0-9a-f]{64}$/.test(parsed.vd)
    ) {
      return null;
    }
    return {
      v: 1,
      uid: parsed.uid,
      pid: parsed.pid,
      vd: parsed.vd,
      iat: typeof parsed.iat === 'number' ? parsed.iat : 0,
    };
  } catch {
    return null;
  }
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    const ba = Buffer.from(a, 'hex');
    const bb = Buffer.from(b, 'hex');
    if (ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

interface RateBucket {
  count: number;
  resetAt: number;
  lockedUntil: number;
}

const restorePidLimits = new Map<string, RateBucket>();
const restoreIpLimits = new Map<string, RateBucket>();
const createIpLimits = new Map<string, RateBucket>();

function getClientIp(req: Request): string {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket?.remoteAddress || 'unknown';
}

function checkRateLimit(map: Map<string, RateBucket>, key: string, now = Date.now()): { blocked: boolean; retryAfterSec: number } {
  const b = map.get(key);
  if (!b) return { blocked: false, retryAfterSec: 0 };
  if (b.lockedUntil > now) {
    return { blocked: true, retryAfterSec: Math.max(1, Math.ceil((b.lockedUntil - now) / 1000)) };
  }
  if (b.resetAt <= now) {
    map.delete(key);
  }
  return { blocked: false, retryAfterSec: 0 };
}

function recordRateAttempt(map: Map<string, RateBucket>, key: string, maxAttempts: number, windowMs: number, lockMs: number, now = Date.now()): { locked: boolean; retryAfterSec: number } {
  let b = map.get(key);
  if (!b || b.resetAt <= now) {
    b = { count: 0, resetAt: now + windowMs, lockedUntil: 0 };
  }
  b.count += 1;
  if (b.count >= maxAttempts) {
    b.lockedUntil = now + lockMs;
    map.set(key, b);
    return { locked: true, retryAfterSec: Math.max(1, Math.ceil(lockMs / 1000)) };
  }
  map.set(key, b);
  if (map.size > 10000) {
    for (const [k, v] of map.entries()) {
      if (v.resetAt <= now && v.lockedUntil <= now) map.delete(k);
    }
  }
  return { locked: false, retryAfterSec: 0 };
}

type GoalPeriod = 'day' | 'week' | 'month';
type GoalMetric = 'played' | 'won' | 'captured' | 'spins' | 'rolls' | 'sixes' | 'tokensHome' | 'completed' | 'multiplayer';

interface GoalBucket {
  key: string;
  played: number;
  won: number;
  captured: number;
  spins: number;
  rolls: number;
  sixes: number;
  tokensHome: number;
  completed: number;
  multiplayer: number;
  claimed: string[];
}

interface GoalDef {
  id: string;
  title: string;
  metric: GoalMetric;
  target: number;
  type: 'coins' | 'gems';
  amount: number;
}

const GOAL_METRICS: GoalMetric[] = ['played', 'won', 'captured', 'spins', 'rolls', 'sixes', 'tokensHome', 'completed', 'multiplayer'];

const GOALS_DEF: Record<GoalPeriod, GoalDef[]> = {
  day: [
    { id: 'd-play', title: 'Play 1 match', metric: 'played', target: 1, type: 'coins', amount: 600 },
    { id: 'd-cap', title: 'Kill 1 token', metric: 'captured', target: 1, type: 'gems', amount: 40 },
    { id: 'd-win', title: 'Win 1 match', metric: 'won', target: 1, type: 'coins', amount: 1000 },
    { id: 'd-roll', title: 'Roll the dice 8 times', metric: 'rolls', target: 8, type: 'coins', amount: 500 },
    { id: 'd-six', title: 'Roll 1 six', metric: 'sixes', target: 1, type: 'coins', amount: 700 },
    { id: 'd-home', title: 'Bring 1 token home', metric: 'tokensHome', target: 1, type: 'gems', amount: 35 },
    { id: 'd-comp', title: 'Complete 1 match', metric: 'completed', target: 1, type: 'coins', amount: 450 },
    { id: 'd-spin', title: 'Spin Wheel', metric: 'spins', target: 1, type: 'coins', amount: 600 },
    { id: 'd-multi', title: 'Play 1 multiplayer match', metric: 'multiplayer', target: 1, type: 'gems', amount: 50 },
    { id: 'd-cap-2', title: 'Kill 3 tokens', metric: 'captured', target: 3, type: 'coins', amount: 1500 },
  ],
  week: [
    { id: 'w-play', title: 'Play 5 matches', metric: 'played', target: 5, type: 'coins', amount: 3000 },
    { id: 'w-spin', title: 'Spin Wheel 2 times', metric: 'spins', target: 2, type: 'gems', amount: 60 },
    { id: 'w-win', title: 'Win 2 matches', metric: 'won', target: 2, type: 'gems', amount: 90 },
    { id: 'w-cap', title: 'Kill 8 tokens', metric: 'captured', target: 8, type: 'coins', amount: 2500 },
    { id: 'w-roll', title: 'Roll the dice 40 times', metric: 'rolls', target: 40, type: 'coins', amount: 2200 },
    { id: 'w-six', title: 'Roll 6 sixes', metric: 'sixes', target: 6, type: 'gems', amount: 70 },
    { id: 'w-home', title: 'Bring 5 tokens home', metric: 'tokensHome', target: 5, type: 'coins', amount: 3500 },
    { id: 'w-comp', title: 'Complete 4 matches', metric: 'completed', target: 4, type: 'gems', amount: 80 },
    { id: 'w-multi', title: 'Play 2 multiplayer matches', metric: 'multiplayer', target: 2, type: 'coins', amount: 4000 },
    { id: 'w-win-2', title: 'Win 5 matches', metric: 'won', target: 5, type: 'gems', amount: 150 },
  ],
  month: [
    { id: 'm-play', title: 'Play 15 matches', metric: 'played', target: 15, type: 'coins', amount: 8000 },
    { id: 'm-win', title: 'Win 8 matches', metric: 'won', target: 8, type: 'gems', amount: 200 },
    { id: 'm-cap', title: 'Kill 25 tokens', metric: 'captured', target: 25, type: 'gems', amount: 240 },
    { id: 'm-roll', title: 'Roll the dice 120 times', metric: 'rolls', target: 120, type: 'coins', amount: 6500 },
    { id: 'm-six', title: 'Roll 20 sixes', metric: 'sixes', target: 20, type: 'coins', amount: 6000 },
    { id: 'm-home', title: 'Bring 20 tokens home', metric: 'tokensHome', target: 20, type: 'gems', amount: 220 },
    { id: 'm-comp', title: 'Complete 12 matches', metric: 'completed', target: 12, type: 'coins', amount: 7500 },
    { id: 'm-spin', title: 'Spin Wheel 6 times', metric: 'spins', target: 6, type: 'gems', amount: 150 },
    { id: 'm-multi', title: 'Play 5 multiplayer matches', metric: 'multiplayer', target: 5, type: 'gems', amount: 260 },
    { id: 'm-win-2', title: 'Win 15 matches', metric: 'won', target: 15, type: 'coins', amount: 15000 },
  ],
};

const REWARDS: { type: 'coins' | 'gems' | 'spins'; amount: number }[] = [
  { type: 'coins', amount: 1000 },
  { type: 'spins', amount: 2 },
  { type: 'gems', amount: 500 },
  { type: 'coins', amount: 2000 },
  { type: 'gems', amount: 800 },
  { type: 'coins', amount: 3000 },
  { type: 'coins', amount: 5000 },
];

const PRIZES: { type: 'coins' | 'gems'; amount: number }[] = [
  { type: 'coins', amount: 500 },
  { type: 'gems', amount: 300 },
  { type: 'coins', amount: 1500 },
  { type: 'gems', amount: 350 },
  { type: 'coins', amount: 1000 },
  { type: 'gems', amount: 450 },
  { type: 'coins', amount: 5000 },
  { type: 'gems', amount: 550 },
  { type: 'coins', amount: 800 },
  { type: 'gems', amount: 750 },
  { type: 'coins', amount: 1200 },
  { type: 'gems', amount: 1200 },
  { type: 'coins', amount: 2500 },
  { type: 'gems', amount: 600 },
  { type: 'coins', amount: 3000 },
  { type: 'gems', amount: 900 },
];

function buildEconomyPayload() {
  return {
    rewards: REWARDS,
    prizes: PRIZES,
    goals: GOALS_DEF,
    inviteHost: INVITE_HOST,
    inviteJoin: INVITE_JOIN,
  };
}

const FR_MODES_SLOTS = [3, 4, 5];
const FR_ENTRIES = [50, 100, 250, 500, 1000, 2500, 5000];
const PRIZE_SPLIT = (n: number) => (
  n >= 8 ? [30, 20, 15, 11, 9, 8, 7]
    : n >= 7 ? [35, 22, 16, 11, 9, 7]
      : n >= 6 ? [40, 24, 16, 12, 8]
        : n === 5 ? [45, 25, 18, 12]
          : n === 4 ? [50, 30, 20]
            : n === 3 ? [70, 30]
              : [100]
);

interface FriendLink {
  uid: string;
  addedAt: number;
}

interface PendingSpin {
  index: number;
  type: 'coins' | 'gems';
  amount: number;
  usedFree?: boolean;
}

interface NameHistoryEntry {
  name: string;
  at: number;
}

interface UserRecord {
  uid: string;
  pid: string;
  legacyPid?: string;
  name: string;
  email?: string;
  googleUid?: string;
  googleLinked?: boolean;
  googleBonusClaimed?: boolean;
  verifySalt?: string;
  verifyHash?: string;
  verifyEnc?: string;
  verifyDigest?: string;
  verifyUpdatedAt?: number;
  deviceKeyHash?: string;
  nameHistory?: NameHistoryEntry[];
  avatar: string;
  gender: 'm' | 'f';
  coins: number;
  gems: number;
  spins: number;
  bonusDay: number;
  bonusAt: number | null;
  freeAt: number | null;
  spinAt: number | null;
  spinPending: boolean;
  pendingSpin: PendingSpin | null;
  lastSpinType?: 'coins' | 'gems' | null;
  xp: number;
  won: number;
  lost: number;
  streak: number;
  captured: number;
  killed: number;
  rating: number;
  tournaments: number;
  invite: string;
  invitedBy: string;
  invitePaid: string[];
  goals: Record<GoalPeriod, GoalBucket>;
  friends: FriendLink[];
  countedMatches: string[];
  gameHistory?: GameHistoryEntry[];
  activeRoom: string | null;
  settings?: { music: boolean; sound: boolean };
  savedView?: unknown;
  createdAt: number;
  updatedAt: number;
}

interface GameHistoryPlayer {
  name: string;
  color: string;
  hex: string;
  place: number;
  team?: number;
  kills: number;
  home: number;
  status: 'won' | 'lost' | 'left' | 'kicked' | 'playing';
  you?: boolean;
}

interface GameHistoryEntry {
  id: string;
  at: number;
  startedAt: number;
  durationSec: number;
  source: 'developer' | 'pass' | 'friends';
  board: 'Classic' | '5 Players' | '6 Players' | '7 Players' | '8 Players';
  playersCount: number;
  rule: 'normal' | 'team' | 'kill';
  roomCode: string;
  entry: number;
  prize: number;
  netCoins: number;
  outcome: 'won' | 'lost' | 'quit' | 'kicked' | 'completed';
  myPlace: number;
  myName: string;
  myColor: string;
  winner: string;
  kills: number;
  killed: number;
  tokensHome: number;
  players: GameHistoryPlayer[];
}

interface RoomPlayer {
  uid: string;
  name: string;
  pic: string;
  coins: number;
  gems: number;
}

interface RoomChat {
  id: string;
  uid: string;
  name: string;
  text: string;
  at: number;
  gift?: boolean;
  to?: string;
}

type RoomRule = 'normal' | 'team' | 'kill';

interface RoomRecord {
  code: string;
  at: number;
  host: string;
  mode: number;
  rule?: RoomRule;
  color: number;
  colors?: Record<string, number>;
  teams?: Record<string, 0 | 1>;
  teamsLocked?: boolean;
  entry: number;
  voice: boolean;
  players: RoomPlayer[];
  uids: string[];
  places: Record<string, number>;
  gone: string[];
  round: number;
  rematch: string[];
  started: boolean;
  closed: boolean;
  left: string;
  moves: Record<string, number>;
  chat: RoomChat[];
  updatedAt: number;
}

interface TransferRecord {
  id: string;
  from: string;
  to: string;
  amount: number;
  at: number;
}

interface SessionRecord {
  uid: string;
  name: string;
  createdAt: number;
  expiresAt: number;
}

interface StoreData {
  users: Record<string, UserRecord>;
  playerIdToUid: Record<string, string>;
  verifyDigestToUid: Record<string, string>;
  migratedToPlayerIdV1?: boolean;
  nameToUid: Record<string, string>;
  emailToUid: Record<string, string>;
  googleBonusEmails?: Record<string, number>;
  leaderboardClearedForGoogleV1?: boolean;
  developerUid: string;
  rooms: Record<string, RoomRecord>;
  transfers: TransferRecord[];
  sessions: Record<string, SessionRecord>;
}

interface VerifiedIdentity {
  uid: string;
  name: string;
}

interface AuthedRequest extends Request {
  authUser?: VerifiedIdentity;
  sessionId?: string;
}

function normalizePlayerName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 30);
}

function sanitizeNameHistory(raw: unknown): NameHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: NameHistoryEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { name?: unknown; at?: unknown };
    const clean = normalizePlayerName(rec.name);
    if (!clean) continue;
    const at = Number(rec.at);
    out.push({ name: clean, at: Number.isFinite(at) && at > 0 ? Math.floor(at) : Date.now() });
  }
  return out.slice(-50);
}

function sanitizeGameHistory(raw: unknown): GameHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: GameHistoryEntry[] = [];
  const seen = new Set<string>();
  const allowedSources = new Set(['developer', 'pass', 'friends']);
  const allowedBoards = new Set(['Classic', '5 Players', '6 Players', '7 Players', '8 Players']);
  const allowedRules = new Set(['normal', 'team', 'kill']);
  const allowedOutcomes = new Set(['won', 'lost', 'quit', 'kicked', 'completed']);
  const allowedStatuses = new Set(['won', 'lost', 'left', 'kicked', 'playing']);
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === 'string' ? r.id.trim().slice(0, 80) : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const atNum = Number(r.at);
    const at = Number.isFinite(atNum) && atNum > 0 ? Math.floor(atNum) : Date.now();
    const startNum = Number(r.startedAt);
    const startedAt = Number.isFinite(startNum) && startNum > 0 ? Math.floor(startNum) : at;
    const durNum = Number(r.durationSec);
    const durationSec = Number.isFinite(durNum) && durNum >= 0 ? Math.min(86400, Math.floor(durNum)) : Math.max(0, Math.floor((at - startedAt) / 1000));
    const source = allowedSources.has(String(r.source)) ? (r.source as GameHistoryEntry['source']) : 'developer';
    const board = allowedBoards.has(String(r.board)) ? (r.board as GameHistoryEntry['board']) : 'Classic';
    const rule = allowedRules.has(String(r.rule)) ? (r.rule as GameHistoryEntry['rule']) : 'normal';
    const outcome = allowedOutcomes.has(String(r.outcome)) ? (r.outcome as GameHistoryEntry['outcome']) : 'completed';
    const playersCount = Math.min(8, Math.max(2, Math.floor(Number(r.playersCount) || 2)));
    const entry = Math.max(0, Math.floor(Number(r.entry) || 0));
    const prize = Math.max(0, Math.floor(Number(r.prize) || 0));
    const netCoins = Number.isFinite(Number(r.netCoins)) ? Math.floor(Number(r.netCoins)) : prize - entry;
    const myPlace = Math.min(8, Math.max(0, Math.floor(Number(r.myPlace) || 0)));
    const kills = Math.max(0, Math.floor(Number(r.kills) || 0));
    const killed = Math.max(0, Math.floor(Number(r.killed) || 0));
    const tokensHome = Math.min(4, Math.max(0, Math.floor(Number(r.tokensHome) || 0)));
    const rawPlayers = Array.isArray(r.players) ? r.players.slice(0, 8) : [];
    const players: GameHistoryPlayer[] = [];
    for (const p of rawPlayers) {
      if (!p || typeof p !== 'object') continue;
      const pr = p as Record<string, unknown>;
      const hex = typeof pr.hex === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(pr.hex.trim()) ? pr.hex.trim() : '#29a9f9';
      const pStatus = allowedStatuses.has(String(pr.status)) ? (pr.status as GameHistoryPlayer['status']) : 'playing';
      const teamNum = Number(pr.team);
      players.push({
        name: normalizePlayerName(pr.name) || 'Player',
        color: typeof pr.color === 'string' ? pr.color.trim().slice(0, 20) : '',
        hex,
        place: Math.min(8, Math.max(0, Math.floor(Number(pr.place) || 0))),
        ...(teamNum === 0 || teamNum === 1 ? { team: teamNum } : {}),
        kills: Math.max(0, Math.floor(Number(pr.kills) || 0)),
        home: Math.min(4, Math.max(0, Math.floor(Number(pr.home) || 0))),
        status: pStatus,
        ...(pr.you ? { you: true } : {}),
      });
    }
    out.push({
      id,
      at,
      startedAt,
      durationSec,
      source,
      board,
      playersCount,
      rule,
      roomCode: typeof r.roomCode === 'string' ? r.roomCode.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) : '',
      entry,
      prize,
      netCoins,
      outcome,
      myPlace,
      myName: normalizePlayerName(r.myName) || 'Player',
      myColor: typeof r.myColor === 'string' ? r.myColor.trim().slice(0, 20) : '',
      winner: normalizePlayerName(r.winner) || '',
      kills,
      killed,
      tokensHome,
      players,
    });
  }
  out.sort((a, b) => b.at - a.at);
  return out.slice(0, 50);
}

function mergeGameHistory(a: unknown, b: unknown): GameHistoryEntry[] {
  const listA = sanitizeGameHistory(a);
  const listB = sanitizeGameHistory(b);
  if (!listB.length) return listA;
  if (!listA.length) return listB;
  const byId = new Map<string, GameHistoryEntry>();
  for (const item of [...listA, ...listB]) {
    const prev = byId.get(item.id);
    if (!prev || item.at >= prev.at) {
      byId.set(item.id, item);
    }
  }
  return Array.from(byId.values()).sort((x, y) => y.at - x.at).slice(0, 50);
}

function recordNameChange(user: UserRecord, oldName: string, newName: string, at = Date.now()) {
  const cleanOld = normalizePlayerName(oldName);
  const cleanNew = normalizePlayerName(newName);
  if (!cleanOld || !cleanNew) return;
  if (cleanOld.toLowerCase() === cleanNew.toLowerCase()) return;
  const hist = sanitizeNameHistory(user.nameHistory);
  hist.push({ name: cleanOld, at });
  user.nameHistory = hist.slice(-50);
}

function findUserByNameHistory(nameKey: string): UserRecord | null {
  if (!nameKey) return null;
  let bestUser: UserRecord | null = null;
  let bestAt = -1;
  for (const u of Object.values(store.users)) {
    if (!u || !u.uid || !Array.isArray(u.nameHistory)) continue;
    let matchedAt = -1;
    for (const h of u.nameHistory) {
      const hk = normalizePlayerName(h?.name).toLowerCase();
      if (hk === nameKey) {
        const at = Number(h.at) || 0;
        if (at > matchedAt) matchedAt = at;
      }
    }
    if (matchedAt >= 0) {
      const score = matchedAt || Number(u.updatedAt) || 0;
      if (!bestUser || score > bestAt) {
        bestUser = u;
        bestAt = score;
      }
    }
  }
  return bestUser;
}

function generateUniquePlayerId(taken: Set<string>): string {
  for (let i = 0; i < 10000; i++) {
    const code = String(crypto.randomInt(1000, 10000));
    if (!taken.has(code)) {
      taken.add(code);
      return code;
    }
  }
  throw new Error('Could not allocate unique 4-digit Player ID');
}

function generateUniqueVerifyCode(playerId: string, takenDigests: Set<string>, avoidDigest?: string): { code: string; digest: string } {
  for (let i = 0; i < 10000; i++) {
    const code = String(crypto.randomInt(1000, 10000));
    if (code === playerId) continue;
    const digest = digestVerifyCode(code);
    if (avoidDigest && digest === avoidDigest) continue;
    if (!takenDigests.has(digest)) {
      takenDigests.add(digest);
      return { code, digest };
    }
  }
  throw new Error('Could not allocate unique 4-digit Verification Code');
}

function applyNewVerifyCode(user: UserRecord, takenDigests: Set<string>, avoidOld = false, now = Date.now()): string {
  const oldDigest = user.verifyDigest;
  const { code, digest } = generateUniqueVerifyCode(user.pid, takenDigests, avoidOld ? oldDigest : undefined);
  const salt = crypto.randomBytes(16).toString('hex');
  user.verifySalt = salt;
  user.verifyHash = hashVerifyCode(code, salt);
  user.verifyEnc = encryptVerifyCode(code);
  user.verifyDigest = digest;
  user.verifyUpdatedAt = now;
  if (oldDigest && oldDigest !== digest) {
    takenDigests.delete(oldDigest);
  }
  return code;
}

function loadStore(): StoreData {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(STORE_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
      const now = Date.now();
      const rawUsers = (parsed.users || {}) as Record<string, UserRecord>;
      const nameToUid: Record<string, string> = {};
      const emailToUid: Record<string, string> = {};
      const playerIdToUid: Record<string, string> = {};
      const verifyDigestToUid: Record<string, string> = {};
      const takenPlayerIds = new Set<string>();
      const takenDigests = new Set<string>();
      let migratedCount = 0;

      // Pass 1: preserve existing valid 4-digit Player IDs and fixed 4-digit verification digests
      const sortedUsers = Object.values(rawUsers).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      for (const u of sortedUsers) {
        if (!u || !u.uid) continue;
        if (isFourDigit(u.pid) && !takenPlayerIds.has(u.pid)) {
          takenPlayerIds.add(u.pid);
          playerIdToUid[u.pid] = u.uid;
        }
        if (u.verifyDigest && u.verifySalt && u.verifyHash && u.verifyEnc && !takenDigests.has(u.verifyDigest)) {
          const dec = decryptVerifyCode(u.verifyEnc);
          if (dec && dec !== u.pid && verifyCodeHashMatch(dec, u.verifySalt, u.verifyHash)) {
            takenDigests.add(u.verifyDigest);
            verifyDigestToUid[u.verifyDigest] = u.uid;
          }
        }
      }

      // Pass 2: migrate every existing account cleanly without losing ANY data
      for (const u of sortedUsers) {
        if (!u || !u.uid) continue;
        const clean = normalizePlayerName(u.name) || 'Player';
        u.name = clean;
        u.nameHistory = sanitizeNameHistory(u.nameHistory);
        u.gameHistory = sanitizeGameHistory(u.gameHistory);
        u.goals = normalizeGoals(u.goals);
        if (!Array.isArray(u.friends)) u.friends = [];
        if (!Array.isArray(u.countedMatches)) u.countedMatches = [];
        if (!Array.isArray(u.invitePaid)) u.invitePaid = [];
        if (typeof u.email === 'string' && u.email.trim()) {
          const normEmail = u.email.trim().toLowerCase();
          u.email = normEmail;
          if (!emailToUid[normEmail]) emailToUid[normEmail] = u.uid;
        }
        let changed = false;
        if (!isFourDigit(u.pid) || playerIdToUid[u.pid] !== u.uid) {
          if (u.pid && !u.legacyPid) u.legacyPid = u.pid;
          u.pid = generateUniquePlayerId(takenPlayerIds);
          playerIdToUid[u.pid] = u.uid;
          changed = true;
        }
        if (!isFourDigit(u.invite)) {
          u.invite = String(1000 + crypto.randomInt(0, 9000));
          changed = true;
        }
        const existingDec = decryptVerifyCode(u.verifyEnc);
        const credsValid = Boolean(
          u.verifySalt &&
          u.verifyHash &&
          u.verifyDigest &&
          existingDec &&
          isFourDigit(existingDec) &&
          existingDec !== u.pid &&
          verifyDigestToUid[u.verifyDigest] === u.uid &&
          verifyCodeHashMatch(existingDec, u.verifySalt, u.verifyHash)
        );
        if (!credsValid) {
          applyNewVerifyCode(u, takenDigests, false, now);
          verifyDigestToUid[u.verifyDigest!] = u.uid;
          changed = true;
        }
        if (changed) migratedCount++;
        const key = clean.toLowerCase();
        if (!nameToUid[key]) nameToUid[key] = u.uid;
      }

      const rawRooms = (parsed.rooms || {}) as Record<string, RoomRecord>;
      const rooms: Record<string, RoomRecord> = {};
      for (const [code, room] of Object.entries(rawRooms)) {
        if (room && now - room.at < ROOM_TTL_MS && (!room.closed || now - room.updatedAt < 300000)) {
          room.round = Number(room.round) || 1;
          room.rematch = Array.isArray(room.rematch) ? room.rematch.filter((id) => typeof id === 'string') : [];
          room.colors = room.colors && typeof room.colors === 'object' ? room.colors : {};
          room.teams = room.teams && typeof room.teams === 'object' ? room.teams : {};
          room.teamsLocked = Boolean(room.teamsLocked || (room.started && room.rule === 'team'));
          normalizeRoomColorsAndTeams(room);
          rooms[code] = room;
        }
      }
      const rawSessions = (parsed.sessions || {}) as Record<string, SessionRecord>;
      const sessions: Record<string, SessionRecord> = {};
      for (const [sid, s] of Object.entries(rawSessions)) {
        if (s && s.expiresAt > now && rawUsers[s.uid]) {
          sessions[sid] = s;
        }
      }
      const loaded: StoreData = {
        users: rawUsers,
        playerIdToUid,
        verifyDigestToUid,
        migratedToPlayerIdV1: true,
        nameToUid,
        emailToUid,
        googleBonusEmails: parsed.googleBonusEmails && typeof parsed.googleBonusEmails === 'object' ? parsed.googleBonusEmails : {},
        leaderboardClearedForGoogleV1: true,
        developerUid: parsed.developerUid || '',
        rooms,
        transfers: Array.isArray(parsed.transfers) ? parsed.transfers : [],
        sessions,
      };
      if (migratedCount > 0 || !parsed.migratedToPlayerIdV1) {
        const tmpPath = `${STORE_PATH}.${process.pid}.tmp`;
        fs.writeFileSync(tmpPath, JSON.stringify(loaded), 'utf8');
        fs.renameSync(tmpPath, STORE_PATH);
        console.log(`[migration] Migrated ${migratedCount} player account(s) to permanent 4-digit Player ID + fixed 4-digit Verification Code.`);
      }
      return loaded;
    } catch (err) {
      console.error('[store] FATAL: Failed to read existing store (refusing to overwrite player data):', err);
      throw err;
    }
  }
  return {
    users: {},
    playerIdToUid: {},
    verifyDigestToUid: {},
    migratedToPlayerIdV1: true,
    nameToUid: {},
    emailToUid: {},
    googleBonusEmails: {},
    leaderboardClearedForGoogleV1: true,
    developerUid: '',
    rooms: {},
    transfers: [],
    sessions: {},
  };
}

const store: StoreData = loadStore();

function saveStore() {
  const now = Date.now();
  for (const [code, room] of Object.entries(store.rooms)) {
    if (!room || now - room.at >= ROOM_TTL_MS || (room.closed && now - room.updatedAt > 300000)) {
      delete store.rooms[code];
    }
  }
  for (const [sid, s] of Object.entries(store.sessions)) {
    if (!s || s.expiresAt <= now) {
      delete store.sessions[sid];
    }
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmpPath = `${STORE_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(store), 'utf8');
  fs.renameSync(tmpPath, STORE_PATH);
}

let saveStoreTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSaveStore(delayMs = 250) {
  if (saveStoreTimer) return;
  saveStoreTimer = setTimeout(() => {
    saveStoreTimer = null;
    try {
      saveStore();
    } catch (err) {
      console.error('[ludo-server] Deferred saveStore failed:', err);
    }
  }, delayMs);
}

/* ---------- Origin & Session Helpers ---------- */
function getAppUrl(): string {
  const raw = process.env['APP_URL'] || `http://localhost:${PORT}`;
  return raw.replace(/\/+$/, '');
}

function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

function getRequestHost(req: Request): string {
  const fwd = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  const host = String(req.headers.host || '').split(',')[0].trim();
  return (fwd || host).toLowerCase();
}

function isAllowedRequestOrigin(req: Request): boolean {
  const originHeader = req.headers.origin;
  if (!originHeader) return false;
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader);
  } catch {
    return false;
  }
  if (process.env['APP_URL'] && parsedOrigin.origin === getExpectedOrigin()) {
    return true;
  }
  const reqHost = getRequestHost(req);
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const isHttpsReq = req.secure || fwdProto === 'https';
  if (reqHost && parsedOrigin.host.toLowerCase() === reqHost) {
    if (parsedOrigin.protocol === 'https:') return true;
    if (!isHttpsReq && parsedOrigin.protocol === 'http:') return true;
  }
  return (
    parsedOrigin.origin === `http://localhost:${PORT}` ||
    parsedOrigin.origin === `http://127.0.0.1:${PORT}`
  );
}

function createAppSession(identity: VerifiedIdentity): string {
  const now = Date.now();
  const keys = Object.keys(store.sessions);
  for (const k of keys) {
    if (store.sessions[k].expiresAt <= now) delete store.sessions[k];
  }
  const remaining = Object.entries(store.sessions);
  if (remaining.length >= MAX_SESSIONS) {
    remaining.sort((a, b) => a[1].createdAt - b[1].createdAt);
    const excess = remaining.length - MAX_SESSIONS + 1;
    for (let i = 0; i < excess; i++) {
      delete store.sessions[remaining[i][0]];
    }
  }
  const sid = crypto.randomBytes(32).toString('hex');
  store.sessions[sid] = {
    uid: identity.uid,
    name: identity.name,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  };
  saveStore();
  return sid;
}

function getSessionRecord(sid: string | undefined): SessionRecord | null {
  if (!sid) return null;
  const entry = store.sessions[sid];
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    delete store.sessions[sid];
    saveStore();
    return null;
  }
  return entry;
}

function deleteAppSession(sid: string | undefined): void {
  if (sid && store.sessions[sid]) {
    delete store.sessions[sid];
    saveStore();
  }
}

function signSessionToken(sid: string, uid: string): string {
  const exp = Date.now() + SESSION_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ sid, uid, exp }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token: string): { sid: string; session: SessionRecord } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;
  const expectedSig = crypto.createHmac('sha256', TOKEN_SECRET).update(payloadB64).digest('base64url');
  const a = Buffer.from(sigB64, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      sid?: string;
      uid?: string;
      exp?: number;
    };
    if (!data.sid || !data.uid || typeof data.exp !== 'number' || data.exp <= Date.now()) return null;
    const session = getSessionRecord(data.sid);
    if (!session || session.uid !== data.uid) return null;
    return { sid: data.sid, session };
  } catch {
    return null;
  }
}

function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

function identityFromSession(session: SessionRecord): VerifiedIdentity {
  const existing = store.users[session.uid];
  return {
    uid: session.uid,
    name: existing?.name || session.name || 'Player',
  };
}

/* ---------- Game & Account Helpers ---------- */
function istDay(ms: number): number {
  return Math.floor((ms + IST) / DAY);
}

function goalPeriodKeys(now = Date.now()): Record<GoalPeriod, string> {
  const d = istDay(now);
  const w = Math.floor((d + 3) / 7);
  const m = new Date(now + IST).toISOString().slice(0, 7);
  return { day: String(d), week: String(w), month: m };
}

function normalizeGoals(raw: unknown): Record<GoalPeriod, GoalBucket> {
  const keys = goalPeriodKeys();
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, Partial<GoalBucket>>;
  const out = {} as Record<GoalPeriod, GoalBucket>;
  (['day', 'week', 'month'] as GoalPeriod[]).forEach((p) => {
    const cur = src[p] && src[p]!.key === keys[p] ? src[p]! : null;
    out[p] = {
      key: keys[p],
      played: cur ? Number(cur.played) || 0 : 0,
      won: cur ? Number(cur.won) || 0 : 0,
      captured: cur ? Number(cur.captured) || 0 : 0,
      spins: cur ? Number(cur.spins) || 0 : 0,
      rolls: cur ? Number(cur.rolls) || 0 : 0,
      sixes: cur ? Number(cur.sixes) || 0 : 0,
      tokensHome: cur ? Number(cur.tokensHome) || 0 : 0,
      completed: cur ? Number(cur.completed) || 0 : 0,
      multiplayer: cur ? Number(cur.multiplayer) || 0 : 0,
      claimed: cur && Array.isArray(cur.claimed) ? cur.claimed.slice() : [],
    };
  });
  return out;
}

function bumpGoals(user: UserRecord, bumps: Partial<Record<GoalMetric, number>>) {
  const g = normalizeGoals(user.goals);
  (['day', 'week', 'month'] as GoalPeriod[]).forEach((p) => {
    GOAL_METRICS.forEach((m) => {
      const add = Number(bumps[m] || 0);
      if (add > 0) g[p][m] += add;
    });
  });
  user.goals = g;
}

function allocateUniquePid(_uid: string): string {
  const taken = new Set(Object.values(store.users).map((u) => u.pid).filter((p) => isFourDigit(p)));
  return generateUniquePlayerId(taken);
}

function allocateUniqueInvite(uid: string): string {
  const taken = new Set(Object.values(store.users).filter((u) => u.uid !== uid && u.invite).map((u) => u.invite));
  for (let n = 0; n < 50; n++) {
    let h = 2166136261;
    for (const c of uid + n) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
    const code = String(1000 + (h % 9000));
    if (!taken.has(code)) return code;
  }
  for (let n = 0; n < 500; n++) {
    const code = String(1000 + crypto.randomInt(0, 9000));
    if (!taken.has(code)) return code;
  }
  throw new Error('No free invite code available');
}

function sanitizeAvatar(v: unknown): string {
  if (typeof v !== 'string') return '';
  if (!v) return '';
  if (/^[mfn][1-8]$/.test(v)) return v;
  if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(v) && v.length <= 160000) {
    return v;
  }
  return '';
}

function userPicForRoom(u: UserRecord): string {
  return u.avatar || '';
}

function hashDeviceKey(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function verifyDeviceKeyMatch(raw: string, storedHash: string): boolean {
  if (!raw || !storedHash) return false;
  const a = Buffer.from(hashDeviceKey(raw), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function createNewPlayerAccount(rawName: string): { user: UserRecord; verificationCode: string; deviceKey: string } {
  const cleanName = normalizePlayerName(rawName) || 'Player';
  const uid = `player:${crypto.randomUUID()}`;
  const now = Date.now();
  const takenPids = new Set(Object.keys(store.playerIdToUid));
  const pid = generateUniquePlayerId(takenPids);
  const deviceKey = crypto.randomBytes(32).toString('hex');
  const user: UserRecord = {
    uid,
    pid,
    name: cleanName,
    nameHistory: [],
    avatar: '',
    gender: 'm',
    coins: 1000,
    gems: 10,
    spins: 0,
    bonusDay: 0,
    bonusAt: null,
    freeAt: null,
    spinAt: null,
    spinPending: false,
    pendingSpin: null,
    xp: 0,
    won: 0,
    lost: 0,
    streak: 0,
    captured: 0,
    killed: 0,
    rating: 0,
    tournaments: 0,
    invite: allocateUniqueInvite(uid),
    invitedBy: '',
    invitePaid: [],
    goals: normalizeGoals(null),
    friends: [],
    countedMatches: [],
    gameHistory: [],
    activeRoom: null,
    deviceKeyHash: hashDeviceKey(deviceKey),
    createdAt: now,
    updatedAt: now,
  };
  const takenDigests = new Set(Object.keys(store.verifyDigestToUid));
  const verificationCode = applyNewVerifyCode(user, takenDigests, false, now);
  store.users[uid] = user;
  store.playerIdToUid[pid] = uid;
  if (user.verifyDigest) store.verifyDigestToUid[user.verifyDigest] = uid;
  const nameKey = cleanName.toLowerCase();
  if (nameKey && (!store.nameToUid[nameKey] || !store.users[store.nameToUid[nameKey]])) {
    store.nameToUid[nameKey] = uid;
  }
  saveStore();
  return { user, verificationCode, deviceKey };
}

function findOrCreateUser(identity: VerifiedIdentity): UserRecord {
  const uid = identity.uid;
  const now = Date.now();
  const user = store.users[uid];
  if (user) {
    let changed = false;
    const key = normalizePlayerName(user.name).toLowerCase();
    if (key && store.nameToUid[key] !== uid) {
      store.nameToUid[key] = uid;
      changed = true;
    }
    if (!isFourDigit(user.pid)) {
      const takenPids = new Set(Object.keys(store.playerIdToUid));
      user.legacyPid = user.pid || user.legacyPid;
      user.pid = generateUniquePlayerId(takenPids);
      changed = true;
    }
    if (store.playerIdToUid[user.pid] !== uid) {
      store.playerIdToUid[user.pid] = uid;
      changed = true;
    }
    if (!user.verifySalt || !user.verifyHash || !user.verifyEnc || !user.verifyDigest) {
      const takenDigests = new Set(Object.keys(store.verifyDigestToUid));
      applyNewVerifyCode(user, takenDigests, false, now);
      if (user.verifyDigest) store.verifyDigestToUid[user.verifyDigest] = uid;
      changed = true;
    } else if (store.verifyDigestToUid[user.verifyDigest] !== uid) {
      store.verifyDigestToUid[user.verifyDigest] = uid;
      changed = true;
    }
    if (!user.invite) {
      user.invite = allocateUniqueInvite(uid);
      changed = true;
    }
    if (user.freeAt != null && (user.bonusDay || 0) < 2 && user.spins === 1) {
      user.spins = 0;
      changed = true;
    }
    user.goals = normalizeGoals(user.goals);
    if (changed) {
      user.updatedAt = now;
      saveStore();
    }
    return user;
  }

  const cleanName = normalizePlayerName(identity.name) || 'Player';
  const created: UserRecord = {
    uid,
    pid: allocateUniquePid(uid),
    name: cleanName,
    nameHistory: [],
    avatar: '',
    gender: 'm',
    coins: 1000,
    gems: 10,
    spins: 0,
    bonusDay: 0,
    bonusAt: null,
    freeAt: null,
    spinAt: null,
    spinPending: false,
    pendingSpin: null,
    xp: 0,
    won: 0,
    lost: 0,
    streak: 0,
    captured: 0,
    killed: 0,
    rating: 0,
    tournaments: 0,
    invite: allocateUniqueInvite(uid),
    invitedBy: '',
    invitePaid: [],
    goals: normalizeGoals(null),
    friends: [],
    countedMatches: [],
    gameHistory: [],
    activeRoom: null,
    createdAt: now,
    updatedAt: now,
  };
  store.users[uid] = created;
  store.playerIdToUid[created.pid] = uid;
  const takenDigests = new Set(Object.keys(store.verifyDigestToUid));
  applyNewVerifyCode(created, takenDigests, false, now);
  if (created.verifyDigest) store.verifyDigestToUid[created.verifyDigest] = uid;
  saveStore();
  return created;
}

function publicDeveloperProfile() {
  return {
    uid: '',
    pid: '0000',
    signedIn: false,
    name: 'Developer',
    avatar: '',
    photoURL: '',
    coins: 2350,
    gems: 10,
    xp: 0,
    won: 0,
    lost: 0,
    streak: 0,
    captured: 0,
    killed: 0,
    rating: 0,
    tournaments: 0,
    updatedAt: 0,
  };
}

function publicSelfUser(u: UserRecord) {
  return {
    uid: u.uid,
    pid: u.pid,
    name: u.name,
    nameHistory: sanitizeNameHistory(u.nameHistory),
    avatar: u.avatar,
    photoURL: '',
    gender: u.gender,
    coins: u.coins,
    gems: u.gems,
    spins: u.spins,
    bonusDay: u.bonusDay,
    bonusAt: u.bonusAt,
    freeAt: u.freeAt,
    spinAt: u.spinAt,
    spinPending: u.spinPending,
    pendingSpinIndex: u.pendingSpin ? u.pendingSpin.index : null,
    xp: u.xp,
    won: u.won,
    lost: u.lost,
    streak: u.streak,
    captured: u.captured,
    killed: u.killed,
    rating: u.rating,
    tournaments: u.tournaments,
    invite: u.invite,
    invitedBy: u.invitedBy,
    invitePaid: u.invitePaid,
    goals: normalizeGoals(u.goals),
    gameHistory: sanitizeGameHistory(u.gameHistory),
    activeRoom: u.activeRoom,
    settings: u.settings || null,
    savedView: u.savedView || null,
    updatedAt: u.updatedAt,
  };
}

function hydratedFriends(u: UserRecord) {
  const seen = new Set<string>();
  return u.friends
    .filter((f) => {
      if (!f.uid || seen.has(f.uid) || !store.users[f.uid]) return false;
      seen.add(f.uid);
      return true;
    })
    .map((f) => {
      const target = store.users[f.uid];
      return {
        uid: target.uid,
        name: target.name,
        pid: target.pid,
        avatar: target.avatar,
        photoURL: '',
        coins: target.coins,
        gems: target.gems,
        online: activeConnectionsForUid(target.uid) > 0,
        addedAt: f.addedAt,
      };
    });
}

function bonusState(u: UserRecord) {
  const ms = u.bonusAt || 0;
  const last = ms ? istDay(ms) : null;
  const today = istDay(Date.now());
  const claimed = last !== null && last >= today;
  const curDay = Math.max(0, Math.min(7, Number(u.bonusDay) || 0));
  const day = claimed ? Math.max(1, curDay) : last === today - 1 ? (curDay % 7) + 1 : 1;
  return { claimed, day };
}

function roomPlayerView(p: RoomPlayer): RoomPlayer {
  const u = store.users[p.uid];
  if (!u) return p;
  return {
    uid: u.uid,
    name: u.name,
    pic: userPicForRoom(u),
    coins: u.coins,
    gems: u.gems,
  };
}

function maxColorForMode(mode: number): number {
  return mode === 2 ? 6 : mode === 1 ? 5 : 4;
}

function teamCapacityForRoom(room: RoomRecord): number {
  return room.mode === 2 ? 3 : 2;
}

function clampRoomColor(mode: number, raw: unknown, fallback = 0): number {
  const max = maxColorForMode(mode) - 1;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > max) return Math.max(0, Math.min(max, fallback));
  return n;
}

function countTeams(room: RoomRecord): [number, number] {
  const teams = room.teams || {};
  let c0 = 0;
  let c1 = 0;
  for (const p of room.players) {
    if (teams[p.uid] === 0) c0++;
    else if (teams[p.uid] === 1) c1++;
  }
  return [c0, c1];
}

function autoAssignTeam(room: RoomRecord): 0 | 1 {
  const cap = teamCapacityForRoom(room);
  const [c0, c1] = countTeams(room);
  if (c0 < cap && c0 <= c1) return 0;
  if (c1 < cap) return 1;
  return 0;
}

function normalizeRoomColorsAndTeams(room: RoomRecord) {
  const maxC = maxColorForMode(room.mode);
  const nextColors: Record<string, number> = {};
  const srcColors = room.colors && typeof room.colors === 'object' ? room.colors : {};
  room.players.forEach((p, idx) => {
    const raw = srcColors[p.uid];
    if (Number.isInteger(raw) && raw >= 0 && raw < maxC) {
      nextColors[p.uid] = raw;
    } else if (p.uid === room.host) {
      nextColors[p.uid] = clampRoomColor(room.mode, room.color, 0);
    } else {
      nextColors[p.uid] = idx % maxC;
    }
  });
  room.colors = nextColors;

  if (room.rule === 'team') {
    const srcTeams = room.teams && typeof room.teams === 'object' ? room.teams : {};
    const nextTeams: Record<string, 0 | 1> = {};
    const cap = teamCapacityForRoom(room);
    let c0 = 0;
    let c1 = 0;
    for (const p of room.players) {
      const t = srcTeams[p.uid];
      if ((t === 0 && (room.teamsLocked || c0 < cap)) || (t === 1 && (room.teamsLocked || c1 < cap))) {
        nextTeams[p.uid] = t;
        if (t === 0) c0++;
        else c1++;
      }
    }
    for (const p of room.players) {
      if (nextTeams[p.uid] === 0 || nextTeams[p.uid] === 1) continue;
      if (c0 < cap && c0 <= c1) {
        nextTeams[p.uid] = 0;
        c0++;
      } else {
        nextTeams[p.uid] = 1;
        c1++;
      }
    }
    room.teams = nextTeams;
    if (room.started) room.teamsLocked = true;
  } else {
    room.teams = {};
    room.teamsLocked = false;
  }
}

function serializeRoom(r: RoomRecord) {
  normalizeRoomColorsAndTeams(r);
  const gone = Array.isArray(r.gone) ? r.gone : [];
  const rematch = Array.isArray(r.rematch) ? r.rematch.filter((uid) => !gone.includes(uid)) : [];
  const hostFirst = r.players.slice().sort((a, b) => (a.uid === r.host ? -1 : b.uid === r.host ? 1 : 0));
  const [c0, c1] = countTeams(r);
  return {
    code: r.code,
    at: r.at,
    host: r.host,
    mode: r.mode,
    rule: r.rule === 'team' || r.rule === 'kill' ? r.rule : 'normal',
    color: r.color,
    colors: { ...(r.colors || {}) },
    teams: { ...(r.teams || {}) },
    teamsLocked: Boolean(r.teamsLocked || (r.started && r.rule === 'team')),
    teamCounts: [c0, c1],
    entry: r.entry,
    voice: r.voice,
    players: hostFirst.map(roomPlayerView),
    uids: hostFirst.map((p) => p.uid),
    places: { ...r.places },
    gone: gone.slice(),
    round: Number(r.round) || 1,
    rematch,
    started: r.started,
    closed: r.closed,
    left: r.left,
    moves: { ...r.moves },
    chat: r.chat.slice().map((m) => ({
      ...m,
      name: store.users[m.uid]?.name || m.name,
    })),
    presence: roomPresenceView(r.code),
    updatedAt: r.updatedAt,
  };
}

/* ---------- WebSocket Real-Time Hub ---------- */
interface ClientSocket {
  ws: WebSocket;
  uid: string;
  roomCode: string | null;
  active: boolean;
}

interface RoomPresenceEntry {
  active: boolean;
  lastSeen: number;
  awaySince: number;
}

const ROOM_PRESENCE_STALE_MS = 22000;
const roomPresence = new Map<string, Record<string, RoomPresenceEntry>>();
const clients = new Set<ClientSocket>();

function activeConnectionsForUid(uid: string): number {
  let count = 0;
  for (const c of clients) {
    if (c.uid === uid && c.ws.readyState === WebSocket.OPEN) count++;
  }
  return count;
}

function hasOpenRoomSocket(code: string, uid: string): { open: boolean; active: boolean } {
  let open = false;
  let active = false;
  for (const c of clients) {
    if (c.uid === uid && c.roomCode === code && c.ws.readyState === WebSocket.OPEN) {
      open = true;
      if (c.active) active = true;
    }
  }
  return { open, active };
}

function roomPresenceView(code: string): Record<string, RoomPresenceEntry> {
  const room = store.rooms[code];
  const map = roomPresence.get(code) || {};
  const now = Date.now();
  const out: Record<string, RoomPresenceEntry> = {};
  if (!room) return out;
  for (const uid of room.uids) {
    const gone = Array.isArray(room.gone) && room.gone.includes(uid);
    if (gone) {
      out[uid] = { active: false, lastSeen: map[uid]?.lastSeen || 0, awaySince: map[uid]?.awaySince || now };
      continue;
    }
    const entry = map[uid];
    if (entry) {
      const stale = now - entry.lastSeen > ROOM_PRESENCE_STALE_MS;
      const isAct = entry.active && !stale;
      out[uid] = {
        active: isAct,
        lastSeen: entry.lastSeen,
        awaySince: isAct ? 0 : (entry.awaySince || entry.lastSeen || now),
      };
    } else {
      const online = activeConnectionsForUid(uid) > 0;
      out[uid] = {
        active: online,
        lastSeen: online ? now : 0,
        awaySince: online ? 0 : now,
      };
    }
  }
  return out;
}

function isPlayerInGame(room: RoomRecord, uid: string): boolean {
  if (!room || !uid || !room.uids.includes(uid)) return false;
  if (Array.isArray(room.gone) && room.gone.includes(uid)) return false;
  const view = roomPresenceView(room.code);
  const entry = view[uid];
  return entry ? Boolean(entry.active) : activeConnectionsForUid(uid) > 0;
}

function setRoomPresence(code: string, uid: string, active: boolean, broadcast = true) {
  const room = store.rooms[code];
  if (!room || !uid || !room.uids.includes(uid)) return;
  let map = roomPresence.get(code);
  if (!map) {
    map = {};
    roomPresence.set(code, map);
  }
  const now = Date.now();
  const prev = map[uid];
  const prevActive = prev ? (prev.active && now - prev.lastSeen <= ROOM_PRESENCE_STALE_MS) : false;
  map[uid] = {
    active,
    lastSeen: now,
    awaySince: active ? 0 : (prev && !prevActive && prev.awaySince ? prev.awaySince : now),
  };
  if (broadcast && (!prev || prevActive !== active)) {
    broadcastRoom(code, { type: 'room:presence', code, presence: roomPresenceView(code) });
  }
}

function applyRoomMove(
  room: RoomRecord,
  seq: number,
  val: number,
  opts?: { round?: number; auto?: boolean; targetUid?: string }
): { ok: boolean; val?: number; alreadySet?: boolean; rejected?: string; staleRound?: boolean; error?: string } {
  if (!room.started) return { ok: false, error: 'Game has not started yet' };
  const currentRound = Number(room.round) || 1;
  if (opts?.round !== undefined && Number.isInteger(opts.round) && opts.round !== currentRound) {
    return { ok: false, staleRound: true, error: 'Stale round' };
  }
  if (!Number.isInteger(seq) || seq < 0 || !Number.isInteger(val) || val < -1 || val > 20) {
    return { ok: false, error: 'Invalid move payload' };
  }
  const seqKey = String(seq);
  if (room.moves[seqKey] !== undefined) {
    return { ok: true, val: room.moves[seqKey], alreadySet: true };
  }
  // Never allow an automated away-move to steal or overwrite an active player's turn.
  if (opts?.auto && opts.targetUid && isPlayerInGame(room, opts.targetUid)) {
    return { ok: false, rejected: 'player_active' };
  }
  const now = Date.now();
  room.moves[seqKey] = val;
  room.updatedAt = now;
  broadcastRoom(room.code, {
    type: 'room:move',
    code: room.code,
    round: currentRound,
    seq,
    val,
    updatedAt: now,
  });
  scheduleSaveStore();
  return { ok: true, val };
}

function sendWs(ws: WebSocket, payload: unknown) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastToUid(uid: string, payload: unknown) {
  for (const c of clients) {
    if (c.uid === uid) sendWs(c.ws, payload);
  }
}

function broadcastAll(payload: unknown) {
  for (const c of clients) {
    if (c.uid) sendWs(c.ws, payload);
  }
}

function broadcastRoom(code: string, payload: unknown) {
  const room = store.rooms[code];
  const memberUids = room ? new Set(room.uids) : new Set<string>();
  for (const c of clients) {
    if (c.roomCode === code || (c.uid && memberUids.has(c.uid))) {
      sendWs(c.ws, payload);
    }
  }
}

function applyRoomColor(
  room: RoomRecord,
  uid: string,
  colorNum: number
): { ok: boolean; error?: string; status?: number } {
  if (!room.uids.includes(uid)) return { ok: false, status: 403, error: 'Not a member of this room' };
  if (room.started) return { ok: false, status: 409, error: 'Cannot change color after game start' };
  const maxC = maxColorForMode(room.mode);
  if (!Number.isInteger(colorNum) || colorNum < 0 || colorNum >= maxC) {
    return { ok: false, status: 400, error: 'Invalid color selection' };
  }
  room.colors = room.colors || {};
  room.colors[uid] = colorNum;
  if (room.host === uid) room.color = colorNum;
  room.updatedAt = Date.now();
  const view = serializeRoom(room);
  broadcastRoom(room.code, { type: 'room:update', room: view });
  scheduleSaveStore();
  return { ok: true };
}

function applyRoomTeam(
  room: RoomRecord,
  uid: string,
  team: number
): { ok: boolean; error?: string; status?: number } {
  if (!room.uids.includes(uid)) return { ok: false, status: 403, error: 'Not a member of this room' };
  if (room.rule !== 'team') return { ok: false, status: 400, error: 'Team selection is only available in Team Play mode' };
  if (room.started || room.teamsLocked) return { ok: false, status: 409, error: 'Teams are locked after game start' };
  if (team !== 0 && team !== 1) return { ok: false, status: 400, error: 'Invalid team selection' };
  normalizeRoomColorsAndTeams(room);
  const cap = teamCapacityForRoom(room);
  const currentTeam = room.teams?.[uid];
  if (currentTeam === team) return { ok: true };
  const [c0, c1] = countTeams(room);
  const targetCount = team === 0 ? c0 : c1;
  if (targetCount >= cap) {
    return { ok: false, status: 409, error: `Team ${team + 1} is already full (${cap}/${cap})` };
  }
  room.teams = room.teams || {};
  room.teams[uid] = team;
  room.updatedAt = Date.now();
  const view = serializeRoom(room);
  broadcastRoom(room.code, { type: 'room:update', room: view });
  scheduleSaveStore();
  return { ok: true };
}

function applyRoomChat(
  room: RoomRecord,
  user: UserRecord,
  rawText: unknown,
  gift: boolean,
  to?: string
): { ok: boolean; msg?: RoomChat; error?: string; status?: number } {
  if (!room.uids.includes(user.uid)) return { ok: false, status: 403, error: 'Not a member of this room' };
  const text = typeof rawText === 'string' ? rawText.trim().slice(0, 70) : '';
  if (!text) return { ok: false, status: 400, error: 'Message required' };
  const msg: RoomChat = {
    id: crypto.randomUUID(),
    uid: user.uid,
    name: user.name,
    text,
    at: Date.now(),
    ...(gift ? { gift: true, to } : {}),
  };
  room.chat.push(msg);
  if (room.chat.length > 200) room.chat.shift();
  room.updatedAt = Date.now();
  broadcastRoom(room.code, { type: 'room:chat', code: room.code, msg });
  scheduleSaveStore();
  return { ok: true, msg };
}

function notifyUserChanged(u: UserRecord, options?: { syncBoard?: boolean; skipRoomCode?: string; skipRooms?: boolean }) {
  broadcastToUid(u.uid, {
    type: 'user:update',
    user: publicSelfUser(u),
    friends: hydratedFriends(u),
  });
  if (options?.skipRooms) return;
  // Notify active rooms this user participates in so coins/avatar/name update live
  for (const room of Object.values(store.rooms)) {
    if (options?.skipRoomCode && room.code === options.skipRoomCode) continue;
    if (!room.closed && Date.now() - room.at < ROOM_TTL_MS && room.uids.includes(u.uid)) {
      broadcastRoom(room.code, {
        type: 'room:update',
        room: serializeRoom(room),
      });
    }
  }
}

/* ---------- Express App & API Routes ---------- */
const app = express();
app.set('trust proxy', 1);
app.use(cookieParser());
app.use(express.json({ limit: '512kb' }));

type AppCookieOptions = {
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'none' | 'lax';
  partitioned?: boolean;
  path: string;
};

function cookieOptionsForRequest(req: Request, pathName = '/'): AppCookieOptions {
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const originIsHttps = typeof req.headers.origin === 'string' && req.headers.origin.startsWith('https://');
  const reqHost = getRequestHost(req);
  const isLocalHost =
    reqHost === 'localhost' ||
    reqHost === '127.0.0.1' ||
    reqHost.startsWith('localhost:') ||
    reqHost.startsWith('127.0.0.1:');
  const isHttps =
    req.secure ||
    fwdProto === 'https' ||
    originIsHttps ||
    (!isLocalHost && getAppUrl().startsWith('https://'));
  return {
    httpOnly: true,
    secure: isHttps,
    sameSite: isHttps ? 'none' : 'lax',
    ...(isHttps ? { partitioned: true } : {}),
    path: pathName,
  };
}

function resolveAuthFromRequest(req: Request): { sid: string; session: SessionRecord; viaCookieOnly: boolean } | null {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (match) {
    const verified = verifySessionToken(match[1]);
    if (verified) {
      return { sid: verified.sid, session: verified.session, viaCookieOnly: false };
    }
  }
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getSessionRecord(sid);
  if (sid && session) {
    return { sid, session, viaCookieOnly: true };
  }
  return null;
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const resolved = resolveAuthFromRequest(req);
  if (!resolved) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (resolved.viaCookieOnly && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase())) {
    if (!isAllowedRequestOrigin(req)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return;
    }
  }
  req.sessionId = resolved.sid;
  req.authUser = identityFromSession(resolved.session);
  next();
}

// 1. Auth status check
app.get('/api/auth/status', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const resolved = resolveAuthFromRequest(req);
  if (!resolved || !store.users[resolved.session.uid]) {
    res.json({ connected: false });
    return;
  }
  const user = store.users[resolved.session.uid];
  let issuedDeviceKey: string | undefined;
  if (!user.deviceKeyHash) {
    issuedDeviceKey = crypto.randomBytes(32).toString('hex');
    user.deviceKeyHash = hashDeviceKey(issuedDeviceKey);
    saveStore();
  }
  res.json({
    connected: true,
    authUser: {
      uid: user.uid,
      pid: user.pid,
      name: user.name,
    },
    ...(issuedDeviceKey ? { deviceKey: issuedDeviceKey } : {}),
    token: signSessionToken(resolved.sid, user.uid),
  });
});

// 1b. Create new player account with unique 4-digit Player ID & fixed private 4-digit Verification Code
app.post('/api/auth/create', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isAllowedRequestOrigin(req)) {
    res.status(403).json({ error: 'Forbidden origin. Please reload the app and try again.' });
    return;
  }
  const ip = getClientIp(req);
  const ipLimit = checkRateLimit(createIpLimits, ip);
  if (ipLimit.blocked) {
    res.status(429).json({
      error: `Too many new accounts created recently. Please try again in ${Math.ceil(ipLimit.retryAfterSec / 60)} min.`,
      retryAfterSec: ipLimit.retryAfterSec,
    });
    return;
  }
  const cleanName = normalizePlayerName(req.body?.name) || 'Player';
  recordRateAttempt(createIpLimits, ip, 30, 10 * 60 * 1000, 10 * 60 * 1000);

  const { user, deviceKey } = createNewPlayerAccount(cleanName);
  notifyUserChanged(user, { syncBoard: true });

  const sid = createAppSession({ uid: user.uid, name: user.name });
  res.cookie(SESSION_COOKIE_NAME, sid, {
    ...cookieOptionsForRequest(req, '/'),
    maxAge: SESSION_TTL_MS,
  });
  res.json({
    connected: true,
    isNew: true,
    economy: buildEconomyPayload(),
    authUser: {
      uid: user.uid,
      pid: user.pid,
      name: user.name,
    },
    user: publicSelfUser(user),
    deviceKey,
    token: signSessionToken(sid, user.uid),
  });
});

// 1c. Restore existing account using ONLY the unique 4-digit recovery/device syncing code
app.post('/api/auth/restore', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isAllowedRequestOrigin(req)) {
    res.status(403).json({ error: 'Forbidden origin. Please reload the app and try again.' });
    return;
  }
  const now = Date.now();
  const ip = getClientIp(req);
  const ipCheck = checkRateLimit(restoreIpLimits, ip, now);
  if (ipCheck.blocked) {
    res.status(429).json({
      error: `Too many failed attempts. Please wait ${Math.ceil(ipCheck.retryAfterSec / 60)} min before trying again.`,
      retryAfterSec: ipCheck.retryAfterSec,
    });
    return;
  }

  const rawCode = req.body?.recoveryCode ?? req.body?.verificationCode ?? '';
  const recoveryCode = typeof rawCode === 'string' ? rawCode.trim() : String(rawCode).trim();

  if (!isFourDigit(recoveryCode)) {
    res.status(400).json({ error: 'Enter a valid 4-digit recovery code.' });
    return;
  }

  const digest = digestVerifyCode(recoveryCode);
  const uid = store.verifyDigestToUid[digest];
  const user = uid ? store.users[uid] : undefined;

  let ok = false;
  if (user && user.verifySalt && user.verifyHash) {
    ok = verifyCodeHashMatch(recoveryCode, user.verifySalt, user.verifyHash);
  } else {
    // Constant-shape dummy hash check to avoid timing leaks
    verifyCodeHashMatch(recoveryCode, DUMMY_SALT, DUMMY_HASH);
  }

  if (!ok || !user) {
    const ipRes = recordRateAttempt(restoreIpLimits, ip, 5, 15 * 60 * 1000, 15 * 60 * 1000, now);
    if (ipRes.retryAfterSec > 0) {
      res.status(429).json({
        error: `Too many incorrect attempts. Account restore temporarily locked for ${Math.ceil(ipRes.retryAfterSec / 60)} min.`,
        retryAfterSec: ipRes.retryAfterSec,
      });
      return;
    }
    res.status(401).json({ error: 'Invalid recovery code.' });
    return;
  }

  // Successful verification: clear failure buckets & issue fresh authenticated session
  restoreIpLimits.delete(ip);
  restorePidLimits.delete(user.pid);
  user.goals = normalizeGoals(user.goals);
  user.updatedAt = Math.max(user.updatedAt || 0, now);
  saveStore();
  notifyUserChanged(user, { syncBoard: true });

  const sid = createAppSession({ uid: user.uid, name: user.name });
  res.cookie(SESSION_COOKIE_NAME, sid, {
    ...cookieOptionsForRequest(req, '/'),
    maxAge: SESSION_TTL_MS,
  });
  res.json({
    connected: true,
    restored: true,
    economy: buildEconomyPayload(),
    authUser: {
      uid: user.uid,
      pid: user.pid,
      name: user.name,
    },
    user: publicSelfUser(user),
    token: signSessionToken(sid, user.uid),
  });
});

// 1c-2. Seamlessly resume an authenticated session for a returning device whose
// local profile snapshot exists when the server store was reset. Never overwrites
// or accesses an existing server account without auth.
app.post('/api/auth/session-resume', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isAllowedRequestOrigin(req)) {
    res.status(403).json({ error: 'Forbidden origin. Please reload the app and try again.' });
    return;
  }
  const now = Date.now();
  const ip = getClientIp(req);
  const ipLimit = checkRateLimit(createIpLimits, ip, now);
  if (ipLimit.blocked) {
    res.status(429).json({
      error: `Too many requests. Please try again in ${Math.ceil(ipLimit.retryAfterSec / 60)} min.`,
      retryAfterSec: ipLimit.retryAfterSec,
    });
    return;
  }

  const rawUid = typeof req.body?.uid === 'string' ? req.body.uid.trim() : '';
  if (!rawUid || !/^[a-zA-Z0-9:_-]{4,128}$/.test(rawUid)) {
    res.status(400).json({ error: 'Invalid saved profile.' });
    return;
  }

  // If account already exists on server, require matching 256-bit deviceKey
  const existing = store.users[rawUid];
  if (existing) {
    const rawKey = typeof req.body?.deviceKey === 'string' ? req.body.deviceKey.trim() : '';
    if (!existing.deviceKeyHash || !verifyDeviceKeyMatch(rawKey, existing.deviceKeyHash)) {
      res.status(401).json({ error: 'Could not resume saved Player ID.' });
      return;
    }
    existing.goals = normalizeGoals(existing.goals);
    existing.updatedAt = Math.max(existing.updatedAt || 0, now);
    saveStore();
    const sid = createAppSession({ uid: existing.uid, name: existing.name });
    res.cookie(SESSION_COOKIE_NAME, sid, {
      ...cookieOptionsForRequest(req, '/'),
      maxAge: SESSION_TTL_MS,
    });
    res.json({
      connected: true,
      resumed: true,
      economy: buildEconomyPayload(),
      authUser: {
        uid: existing.uid,
        pid: existing.pid,
        name: existing.name,
      },
      user: publicSelfUser(existing),
      token: signSessionToken(sid, existing.uid),
    });
    return;
  }

  const snap = req.body?.user && typeof req.body.user === 'object' ? req.body.user : {};
  const cleanName = normalizePlayerName(snap.name) || 'Player';
  const clampInt = (v: unknown, min: number, max: number, fallback: number) => {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  const takenPids = new Set(Object.keys(store.playerIdToUid));
  const desiredPid = isFourDigit(snap.pid) && !takenPids.has(snap.pid) ? snap.pid : '';
  const pid = desiredPid || generateUniquePlayerId(takenPids);
  const avatar = typeof snap.avatar === 'string' && snap.avatar.length <= 150000 ? snap.avatar : '';
  const gender: 'm' | 'f' = snap.gender === 'f' ? 'f' : 'm';
  const bonusAt = Number.isFinite(Number(snap.bonusAt)) && Number(snap.bonusAt) > 0 ? Number(snap.bonusAt) : null;
  const freeAt = Number.isFinite(Number(snap.freeAt)) && Number(snap.freeAt) > 0 ? Number(snap.freeAt) : null;
  const spinAt = Number.isFinite(Number(snap.spinAt)) && Number(snap.spinAt) > 0 ? Number(snap.spinAt) : null;
  const deviceKey = crypto.randomBytes(32).toString('hex');

  const user: UserRecord = {
    uid: rawUid,
    pid,
    name: cleanName,
    nameHistory: sanitizeNameHistory(snap.nameHistory),
    avatar,
    gender,
    coins: clampInt(snap.coins, 0, 10000000, 1000),
    gems: clampInt(snap.gems, 0, 1000000, 10),
    spins: clampInt(snap.spins, 0, 1000, 0),
    bonusDay: clampInt(snap.bonusDay, 0, 7, 0),
    bonusAt,
    freeAt,
    spinAt,
    spinPending: false,
    pendingSpin: null,
    xp: clampInt(snap.xp, 0, 10000000, 0),
    won: clampInt(snap.won, 0, 1000000, 0),
    lost: clampInt(snap.lost, 0, 1000000, 0),
    streak: clampInt(snap.streak, 0, 100000, 0),
    captured: clampInt(snap.captured, 0, 1000000, 0),
    killed: clampInt(snap.killed, 0, 1000000, 0),
    rating: clampInt(snap.rating, 0, 100, 0),
    tournaments: clampInt(snap.tournaments, 0, 100000, 0),
    invite: allocateUniqueInvite(rawUid),
    invitedBy: '',
    invitePaid: [],
    goals: normalizeGoals(snap.goals),
    friends: [],
    countedMatches: [],
    gameHistory: sanitizeGameHistory(snap.gameHistory),
    activeRoom: null,
    deviceKeyHash: hashDeviceKey(deviceKey),
    createdAt: now,
    updatedAt: now,
  };

  const takenDigests = new Set(Object.keys(store.verifyDigestToUid));
  applyNewVerifyCode(user, takenDigests, false, now);
  store.users[rawUid] = user;
  store.playerIdToUid[pid] = rawUid;
  if (user.verifyDigest) store.verifyDigestToUid[user.verifyDigest] = rawUid;
  const nameKey = cleanName.toLowerCase();
  if (nameKey && (!store.nameToUid[nameKey] || !store.users[store.nameToUid[nameKey]])) {
    store.nameToUid[nameKey] = rawUid;
  }
  recordRateAttempt(createIpLimits, ip, 30, 10 * 60 * 1000, 10 * 60 * 1000, now);
  saveStore();

  const sid = createAppSession({ uid: user.uid, name: user.name });
  res.cookie(SESSION_COOKIE_NAME, sid, {
    ...cookieOptionsForRequest(req, '/'),
    maxAge: SESSION_TTL_MS,
  });
  res.json({
    connected: true,
    resumed: true,
    economy: buildEconomyPayload(),
    authUser: {
      uid: user.uid,
      pid: user.pid,
      name: user.name,
    },
    user: publicSelfUser(user),
    deviceKey,
    token: signSessionToken(sid, user.uid),
  });
});

// 1d. Owner-only private Sync Data credentials view
app.get('/api/account/sync-credentials', requireAuth, (req: AuthedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const user = store.users[req.authUser!.uid];
  if (!user) {
    res.status(404).json({ error: 'Account not found' });
    return;
  }
  let verificationCode = decryptVerifyCode(user.verifyEnc);
  if (!verificationCode) {
    const takenDigests = new Set(Object.keys(store.verifyDigestToUid));
    if (user.verifyDigest) takenDigests.delete(user.verifyDigest);
    verificationCode = applyNewVerifyCode(user, takenDigests, false, Date.now());
    if (user.verifyDigest) store.verifyDigestToUid[user.verifyDigest] = user.uid;
    saveStore();
  }
  res.json({
    playerId: user.pid,
    verificationCode,
    updatedAt: user.verifyUpdatedAt || user.createdAt || Date.now(),
  });
});

// 1d-2. Owner-only encrypted QR backup token (never puts raw verification code inside QR)
app.get('/api/account/qr-backup', requireAuth, (req: AuthedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const user = store.users[req.authUser!.uid];
  if (!user) {
    res.status(404).json({ error: 'Account not found' });
    return;
  }
  let verificationCode = decryptVerifyCode(user.verifyEnc);
  if (!verificationCode) {
    const takenDigests = new Set(Object.keys(store.verifyDigestToUid));
    if (user.verifyDigest) takenDigests.delete(user.verifyDigest);
    verificationCode = applyNewVerifyCode(user, takenDigests, false, Date.now());
    if (user.verifyDigest) store.verifyDigestToUid[user.verifyDigest] = user.uid;
    saveStore();
  }
  let vd = user.verifyDigest;
  if (!vd) {
    vd = digestVerifyCode(verificationCode);
    user.verifyDigest = vd;
    store.verifyDigestToUid[vd] = user.uid;
    saveStore();
  }
  res.json({
    qrToken: encryptQrBackupToken(user, vd),
    playerId: user.pid,
    playerName: user.name,
  });
});

// 1d-3. Restore existing account using server-encrypted QR backup token
app.post('/api/auth/restore-qr', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!isAllowedRequestOrigin(req)) {
    res.status(403).json({ error: 'Forbidden origin. Please reload the app and try again.' });
    return;
  }
  const now = Date.now();
  const ip = getClientIp(req);
  const ipCheck = checkRateLimit(restoreIpLimits, ip, now);
  if (ipCheck.blocked) {
    res.status(429).json({
      error: `Too many failed attempts. Please wait ${Math.ceil(ipCheck.retryAfterSec / 60)} min before trying again.`,
      retryAfterSec: ipCheck.retryAfterSec,
    });
    return;
  }

  const payload = decryptQrBackupToken(req.body?.token);
  const user = payload ? store.users[payload.uid] : undefined;
  const ok = Boolean(
    payload &&
      user &&
      user.pid === payload.pid &&
      store.playerIdToUid[payload.pid] === user.uid &&
      timingSafeHexEqual(payload.vd, user.verifyDigest || '')
  );

  if (!ok || !user) {
    const ipRes = recordRateAttempt(restoreIpLimits, ip, 15, 10 * 60 * 1000, 10 * 60 * 1000, now);
    if (ipRes.retryAfterSec > 0) {
      res.status(429).json({
        error: `Too many invalid QR attempts. Please wait ${Math.ceil(ipRes.retryAfterSec / 60)} min.`,
        retryAfterSec: ipRes.retryAfterSec,
      });
      return;
    }
    res.status(401).json({ error: 'Invalid or tampered QR backup image. Please use the original downloaded QR.' });
    return;
  }

  restorePidLimits.delete(user.pid);
  user.goals = normalizeGoals(user.goals);
  user.updatedAt = Math.max(user.updatedAt || 0, now);
  saveStore();
  notifyUserChanged(user, { syncBoard: true });

  const sid = createAppSession({ uid: user.uid, name: user.name });
  res.cookie(SESSION_COOKIE_NAME, sid, {
    ...cookieOptionsForRequest(req, '/'),
    maxAge: SESSION_TTL_MS,
  });
  res.json({
    connected: true,
    restored: true,
    viaQr: true,
    economy: buildEconomyPayload(),
    authUser: {
      uid: user.uid,
      pid: user.pid,
      name: user.name,
    },
    user: publicSelfUser(user),
    token: signSessionToken(sid, user.uid),
  });
});

// 1e. Verification Code is permanently fixed and cannot be changed or regenerated
app.post('/api/account/regenerate-code', requireAuth, (_req: AuthedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(403).json({ error: 'Verification Code is permanently fixed and cannot be changed.' });
});

// Legacy Google / name-based auth endpoints permanently disabled
const disabledLegacyAuth = (_req: Request, res: Response) => {
  res.status(410).json({ error: 'This sign-in method has been replaced by Player ID & Verification Code.' });
};
app.post('/api/auth/google', disabledLegacyAuth);
app.post('/api/auth/name', disabledLegacyAuth);
app.post('/api/auth/quick', disabledLegacyAuth);

// 4. Logout
app.post('/api/auth/logout', (req, res) => {
  const header = req.headers.authorization || '';
  const bearerMatch = header.match(/^Bearer\s+(.+)$/i);
  const bearerVerified = bearerMatch ? verifySessionToken(bearerMatch[1]) : null;
  if (!bearerVerified && !isAllowedRequestOrigin(req)) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  if (bearerVerified?.sid) deleteAppSession(bearerVerified.sid);
  if (sid && sid !== bearerVerified?.sid) deleteAppSession(sid);
  res.clearCookie(SESSION_COOKIE_NAME, cookieOptionsForRequest(req, '/'));
  res.json({ ok: true });
});

// Public developer live profile endpoint (no private credentials exposed)
app.get('/api/developer', (_req, res) => {
  res.json({ developer: publicDeveloperProfile() });
});

// Session bootstrap & restoration
app.get('/api/session', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const dev = publicDeveloperProfile();
  let activeRoom: ReturnType<typeof serializeRoom> | null = null;
  if (user.activeRoom && store.rooms[user.activeRoom]) {
    const r = store.rooms[user.activeRoom];
    if (!r.closed && Date.now() - r.at < ROOM_TTL_MS && r.uids.includes(user.uid) && !r.gone.includes(user.uid)) {
      activeRoom = serializeRoom(r);
    } else {
      user.activeRoom = null;
      saveStore();
    }
  }
  res.json({
    user: publicSelfUser(user),
    friends: hydratedFriends(user),
    developer: dev,
    activeRoom,
    savedView: user.savedView || null,
    settings: user.settings || null,
    economy: buildEconomyPayload(),
    token: req.sessionId ? signSessionToken(req.sessionId, user.uid) : '',
  });
});

// Sync saved game & view state across sessions/devices
function handleSaveView(req: AuthedRequest, res: Response) {
  const user = findOrCreateUser(req.authUser!);
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    res.status(400).json({ error: 'Invalid view payload' });
    return;
  }
  const serialized = JSON.stringify(body);
  if (serialized.length > 100000) {
    res.status(413).json({ error: 'View state too large' });
    return;
  }
  user.savedView = JSON.parse(serialized);
  user.updatedAt = Date.now();
  saveStore();
  res.json({ ok: true });
}

app.put('/api/view', requireAuth, handleSaveView);
app.post('/api/view', requireAuth, handleSaveView);

// Update profile (name, gender, avatar, settings)
app.put('/api/profile', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const body = (req.body || {}) as Record<string, unknown>;
  const now = Date.now();
  if (typeof body.name === 'string') {
    const cleanName = normalizePlayerName(body.name);
    if (!cleanName) {
      res.status(400).json({ error: 'Name cannot be empty' });
      return;
    }
    if (cleanName !== user.name) {
      const oldName = user.name;
      const oldKey = normalizePlayerName(oldName).toLowerCase();
      const newKey = cleanName.toLowerCase();
      if (newKey !== oldKey) {
        recordNameChange(user, oldName, cleanName, now);
        if (oldKey && store.nameToUid[oldKey] === user.uid) {
          delete store.nameToUid[oldKey];
        }
        if (!store.nameToUid[newKey] || !store.users[store.nameToUid[newKey]]) {
          store.nameToUid[newKey] = user.uid;
        }
      }
      user.name = cleanName;
      for (const s of Object.values(store.sessions)) {
        if (s && s.uid === user.uid) {
          s.name = cleanName;
        }
      }
    }
  }
  if (Array.isArray(body.nameHistory)) {
    const existing = sanitizeNameHistory(user.nameHistory);
    const incoming = sanitizeNameHistory(body.nameHistory);
    if (incoming.length) {
      const seen = new Set(existing.map((e) => `${e.name.toLowerCase()}:${e.at}`));
      for (const e of incoming) {
        const k = `${e.name.toLowerCase()}:${e.at}`;
        if (!seen.has(k)) {
          seen.add(k);
          existing.push(e);
        }
      }
      existing.sort((a, b) => a.at - b.at);
      user.nameHistory = existing.slice(-50);
    }
  }
  if (body.gender === 'm' || body.gender === 'f') {
    user.gender = body.gender;
  }
  if (typeof body.avatar === 'string') {
    user.avatar = sanitizeAvatar(body.avatar);
  }
  if (body.settings && typeof body.settings === 'object') {
    const s = body.settings as Record<string, unknown>;
    user.settings = {
      music: s.music !== false,
      sound: s.sound !== false,
    };
  }
  user.updatedAt = Date.now();
  saveStore();
  notifyUserChanged(user, { syncBoard: true });
  res.json({ user: publicSelfUser(user), developer: publicDeveloperProfile(), settings: user.settings || null });
});

// Daily bonus claim
app.post('/api/bonus/claim', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const state = bonusState(user);
  if (state.claimed) {
    res.status(409).json({ error: 'Today bonus already claimed', user: publicSelfUser(user) });
    return;
  }
  const reward = REWARDS[state.day - 1] || REWARDS[0];
  user[reward.type] = (Number(user[reward.type]) || 0) + reward.amount;
  user.bonusDay = state.day;
  user.bonusAt = Date.now();
  user.updatedAt = Date.now();
  saveStore();
  notifyUserChanged(user, { syncBoard: reward.type === 'coins' });
  res.json({ reward, user: publicSelfUser(user) });
});

// Goals claim
app.post('/api/goals/claim', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const { period, goalId } = (req.body || {}) as { period?: GoalPeriod; goalId?: string };
  if (!period || !(period in GOALS_DEF) || typeof goalId !== 'string') {
    res.status(400).json({ error: 'Invalid goal claim' });
    return;
  }
  const goal = GOALS_DEF[period].find((g) => g.id === goalId);
  if (!goal) {
    res.status(404).json({ error: 'Goal not found' });
    return;
  }
  const goals = normalizeGoals(user.goals);
  const bucket = goals[period];
  if ((bucket[goal.metric] || 0) < goal.target) {
    res.status(409).json({ error: 'Goal not completed yet' });
    return;
  }
  if (bucket.claimed.includes(goal.id)) {
    res.status(409).json({ error: 'Goal already claimed' });
    return;
  }
  bucket.claimed.push(goal.id);
  user.goals = goals;
  user[goal.type] = (Number(user[goal.type]) || 0) + goal.amount;
  user.updatedAt = Date.now();
  saveStore();
  notifyUserChanged(user, { syncBoard: goal.type === 'coins' });
  res.json({ goal, user: publicSelfUser(user) });
});

// Spin Wheel: start & finish
app.post('/api/spin/start', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const now = Date.now();
  if (user.spinPending && user.pendingSpin) {
    res.json({ index: user.pendingSpin.index, user: publicSelfUser(user) });
    return;
  }
  const freeAtMs = (user.freeAt || 0) + SPIN_WAIT;
  const freeReady = now >= freeAtMs;
  if (!freeReady && user.spins <= 0) {
    res.status(409).json({ error: 'No spins available yet' });
    return;
  }
  const nextType: 'coins' | 'gems' = user.lastSpinType === 'coins' ? 'gems' : 'coins';
  const matchingIndices = PRIZES.map((p, idx) => (p.type === nextType ? idx : -1)).filter((idx) => idx >= 0);
  const index = matchingIndices[crypto.randomInt(0, matchingIndices.length)];
  const prize = PRIZES[index];
  if (!freeReady) {
    user.spins = Math.max(0, user.spins - 1);
  }
  user.spinAt = now;
  user.spinPending = true;
  user.pendingSpin = { index, type: prize.type, amount: prize.amount, usedFree: freeReady };
  user.updatedAt = now;
  saveStore();
  notifyUserChanged(user);
  res.json({ index, user: publicSelfUser(user) });
});

app.post('/api/spin/finish', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  if (!user.spinPending || !user.pendingSpin) {
    res.status(409).json({ error: 'No pending spin to claim', user: publicSelfUser(user) });
    return;
  }
  const now = Date.now();
  const pendingIdx = Number(user.pendingSpin.index);
  const usedFree = user.pendingSpin.usedFree === true;
  const prize = Number.isInteger(pendingIdx) && pendingIdx >= 0 && pendingIdx < PRIZES.length
    ? PRIZES[pendingIdx]
    : user.pendingSpin;
  user[prize.type] = (Number(user[prize.type]) || 0) + prize.amount;
  user.lastSpinType = prize.type;
  if (usedFree) {
    user.freeAt = now;
    if ((user.bonusDay || 0) < 2 && user.spins === 1) user.spins = 0;
  }
  user.spinPending = false;
  user.pendingSpin = null;
  bumpGoals(user, { spins: 1 });
  user.updatedAt = now;
  saveStore();
  notifyUserChanged(user, { syncBoard: prize.type === 'coins' });
  res.json({ prize, user: publicSelfUser(user) });
});

// Stats & match finish
app.post('/api/stats/event', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const { key, count } = (req.body || {}) as { key?: string; count?: number };
  const allowedKeys = new Set(['captured', 'killed', 'rolls', 'sixes', 'tokensHome']);
  if (!key || !allowedKeys.has(key)) {
    res.status(400).json({ error: 'Invalid stat key' });
    return;
  }
  const amount = count === undefined ? 1 : Number(count);
  if (!Number.isInteger(amount) || amount < 1 || amount > 20) {
    res.status(400).json({ error: 'Invalid stat count' });
    return;
  }
  if (key === 'captured' || key === 'killed') {
    user[key] = (Number(user[key]) || 0) + amount;
  }
  if (key === 'captured') bumpGoals(user, { captured: amount });
  else if (key === 'rolls') bumpGoals(user, { rolls: amount });
  else if (key === 'sixes') bumpGoals(user, { sixes: amount });
  else if (key === 'tokensHome') bumpGoals(user, { tokensHome: amount });
  user.updatedAt = Date.now();
  scheduleSaveStore(800);
  notifyUserChanged(user, { skipRooms: true });
  res.json({ user: publicSelfUser(user) });
});

app.post('/api/stats/finish', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const { won, matchId, completed, multiplayer } = (req.body || {}) as {
    won?: boolean;
    matchId?: string;
    completed?: boolean;
    multiplayer?: boolean;
  };
  if (typeof won !== 'boolean') {
    res.status(400).json({ error: 'Invalid match finish payload' });
    return;
  }
  if (matchId && user.countedMatches.includes(matchId)) {
    res.json({ user: publicSelfUser(user) });
    return;
  }
  if (matchId) {
    user.countedMatches.push(matchId);
    if (user.countedMatches.length > 50) user.countedMatches.shift();
  }
  const w = (user.won || 0) + (won ? 1 : 0);
  const l = (user.lost || 0) + (won ? 0 : 1);
  user.won = w;
  user.lost = l;
  user.streak = won ? (user.streak || 0) + 1 : 0;
  user.rating = Math.round((100 * w) / (w + l));
  user.xp = (user.xp || 0) + (won ? 30 : 10);
  bumpGoals(user, {
    played: 1,
    won: won ? 1 : 0,
    completed: completed === false ? 0 : 1,
    multiplayer: multiplayer ? 1 : 0,
  });
  user.updatedAt = Date.now();
  saveStore();
  notifyUserChanged(user);
  res.json({ user: publicSelfUser(user) });
});

app.get('/api/history', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  res.json({ gameHistory: sanitizeGameHistory(user.gameHistory) });
});

app.post('/api/history', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const rawEntry = req.body && typeof req.body === 'object' && 'entry' in req.body ? req.body.entry : req.body;
  const cleaned = sanitizeGameHistory([rawEntry]);
  if (!cleaned.length) {
    res.status(400).json({ error: 'Invalid game history entry' });
    return;
  }
  const entry = cleaned[0];
  user.gameHistory = mergeGameHistory(user.gameHistory, [entry]);
  user.updatedAt = Date.now();
  saveStore();
  notifyUserChanged(user);
  res.json({ entry, gameHistory: user.gameHistory, user: publicSelfUser(user) });
});

app.delete('/api/history', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  user.gameHistory = [];
  user.updatedAt = Date.now();
  saveStore();
  notifyUserChanged(user);
  res.json({ gameHistory: [], user: publicSelfUser(user) });
});

// Friends
app.get('/api/friends', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  res.json({ friends: hydratedFriends(user) });
});

app.post('/api/friends/add', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const pid = typeof req.body?.pid === 'string' ? req.body.pid.trim() : '';
  if (!isFourDigit(pid)) {
    res.status(400).json({ error: 'Enter a 4-digit Player ID' });
    return;
  }
  if (pid === user.pid) {
    res.status(400).json({ error: 'That is your own Player ID' });
    return;
  }
  const targetUid = store.playerIdToUid[pid];
  const target = targetUid && targetUid !== user.uid ? store.users[targetUid] : undefined;
  if (!target) {
    res.status(404).json({ error: 'No player with that ID' });
    return;
  }
  if (user.friends.some((f) => f.uid === target.uid)) {
    res.status(409).json({ error: 'Already your friend' });
    return;
  }
  user.friends.push({ uid: target.uid, addedAt: Date.now() });
  user.updatedAt = Date.now();
  saveStore();
  const friends = hydratedFriends(user);
  notifyUserChanged(user);
  res.json({ added: { uid: target.uid, name: target.name, pid: target.pid }, friends });
});

// Gifts/emojis are free — never deduct coins or gems
app.post('/api/gift/spend', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  res.json({ user: publicSelfUser(user) });
});

// Coin sharing lookup & atomic transfer
app.get('/api/players/lookup', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const pid = typeof req.query.pid === 'string' ? req.query.pid.trim() : '';
  if (!isFourDigit(pid)) {
    res.status(400).json({ error: 'Enter a 4-digit Player ID' });
    return;
  }
  if (pid === user.pid) {
    res.status(400).json({ error: 'That is your own Player ID' });
    return;
  }
  const targetUid = store.playerIdToUid[pid];
  const target = targetUid && targetUid !== user.uid ? store.users[targetUid] : undefined;
  if (!target) {
    res.status(404).json({ error: 'No player with that ID' });
    return;
  }
  res.json({ player: { uid: target.uid, name: target.name, pid: target.pid } });
});

app.post('/api/share', requireAuth, (req: AuthedRequest, res) => {
  const sender = findOrCreateUser(req.authUser!);
  const pid = typeof req.body?.pid === 'string' ? req.body.pid.trim() : '';
  const amount = Number(req.body?.amount);
  if (!isFourDigit(pid)) {
    res.status(400).json({ error: "Enter your friend's 4-digit Player ID" });
    return;
  }
  if (!Number.isInteger(amount) || amount <= 0 || amount > 100000000) {
    res.status(400).json({ error: 'Enter a valid coin amount' });
    return;
  }
  if (pid === sender.pid) {
    res.status(400).json({ error: 'That is your own Player ID' });
    return;
  }
  const recipientUid = store.playerIdToUid[pid];
  const recipient = recipientUid && recipientUid !== sender.uid ? store.users[recipientUid] : undefined;
  if (!recipient) {
    res.status(404).json({ error: 'No player with that ID' });
    return;
  }
  if (sender.coins < amount) {
    res.status(409).json({ error: 'Not enough coins' });
    return;
  }
  const now = Date.now();
  sender.coins -= amount;
  sender.updatedAt = now;
  recipient.coins += amount;
  recipient.updatedAt = now;
  store.transfers.push({
    id: crypto.randomUUID(),
    from: sender.uid,
    to: recipient.uid,
    amount,
    at: now,
  });
  if (store.transfers.length > 500) store.transfers.splice(0, store.transfers.length - 500);
  saveStore();
  notifyUserChanged(sender, { syncBoard: true });
  notifyUserChanged(recipient, { syncBoard: true });
  broadcastToUid(recipient.uid, {
    type: 'toast',
    text: `${sender.name} sent you ${amount.toLocaleString('en-US')} coins!`,
  });
  res.json({ user: publicSelfUser(sender), toName: recipient.name, amount });
});

// Invites
app.get('/api/invite', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const invited = Object.values(store.users)
    .filter((u) => u.invitedBy === user.uid)
    .map((f) => ({
      uid: f.uid,
      name: f.name || 'A friend',
      ready: (f.won || 0) + (f.lost || 0) > 0,
      claimed: user.invitePaid.includes(f.uid),
    }));
  res.json({ code: user.invite, invited });
});

app.post('/api/invite/apply', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
  if (!/^\d{4}$/.test(code)) {
    res.status(400).json({ error: 'Enter the 4-digit invite code.' });
    return;
  }
  if (user.invitedBy || user.won + user.lost > 0) {
    res.status(409).json({ error: 'Invite code can only be applied before your first match.' });
    return;
  }
  const host = Object.values(store.users).find((u) => u.invite === code);
  if (!host) {
    res.status(404).json({ error: 'No player found with that invite code.' });
    return;
  }
  if (host.uid === user.uid) {
    res.status(400).json({ error: 'That is your own invite code.' });
    return;
  }
  user.invitedBy = host.uid;
  user.coins += INVITE_JOIN;
  user.updatedAt = Date.now();
  saveStore();
  notifyUserChanged(user, { syncBoard: true });
  broadcastToUid(host.uid, { type: 'invite:dirty' });
  res.json({ hostName: host.name, coinsAdded: INVITE_JOIN, user: publicSelfUser(user) });
});

app.post('/api/invite/claim', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const friendUid = typeof req.body?.friendUid === 'string' ? req.body.friendUid : '';
  const friend = store.users[friendUid];
  if (!friend || friend.invitedBy !== user.uid) {
    res.status(404).json({ error: 'Invited friend not found.' });
    return;
  }
  if (friend.won + friend.lost <= 0) {
    res.status(409).json({ error: 'Friend must finish 1 game first.' });
    return;
  }
  if (user.invitePaid.includes(friendUid)) {
    res.status(409).json({ error: 'Already claimed.' });
    return;
  }
  user.invitePaid.push(friendUid);
  user.coins += INVITE_HOST;
  user.updatedAt = Date.now();
  saveStore();
  notifyUserChanged(user, { syncBoard: true });
  res.json({ coinsAdded: INVITE_HOST, user: publicSelfUser(user) });
});

// Multiplayer Rooms
app.post('/api/rooms', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const mode = Number(req.body?.mode ?? 0);
  const rawRule = String(req.body?.rule || 'normal');
  const rule: RoomRule = rawRule === 'team' || rawRule === 'kill' ? rawRule : 'normal';
  const entryIndex = Number(req.body?.entry ?? 0);
  const color = Number(req.body?.color ?? 0);
  const voice = Boolean(req.body?.voice);

  if (![0, 1, 2].includes(mode) || !Number.isInteger(entryIndex) || entryIndex < 0 || entryIndex >= FR_ENTRIES.length) {
    res.status(400).json({ error: 'Invalid room options' });
    return;
  }
  if (rule === 'team' && mode === 1) {
    res.status(400).json({ error: 'Team Play supports 4P or 6P mode' });
    return;
  }
  const entry = FR_ENTRIES[entryIndex];
  if (user.coins < entry) {
    res.status(409).json({ error: 'Not enough coins for this entry' });
    return;
  }

  // Clean up any open stale unstarted room from this user before creating
  const now = Date.now();
  for (const prev of Object.values(store.rooms)) {
    if (!prev.closed && !prev.started && prev.host === user.uid) {
      prev.closed = true;
      prev.updatedAt = now;
      for (const uid of prev.uids) {
        if (store.users[uid]?.activeRoom === prev.code) store.users[uid].activeRoom = null;
      }
      broadcastRoom(prev.code, { type: 'room:update', room: serializeRoom(prev) });
    }
  }
  const pickDoubleRoomCode = (): string => {
    const candidates: string[] = [];
    for (let a = 1; a <= 9; a++) {
      for (let b = 0; b <= 9; b++) {
        if (a === b) continue;
        candidates.push(`${a}${a}${b}${b}`);
      }
    }
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = crypto.randomInt(0, i + 1);
      const tmp = candidates[i];
      candidates[i] = candidates[j];
      candidates[j] = tmp;
    }
    for (const candidate of candidates) {
      const existing = store.rooms[candidate];
      if (!existing || existing.closed || now - existing.at >= ROOM_TTL_MS) {
        return candidate;
      }
    }
    for (let b = 1; b <= 9; b++) {
      const candidate = `00${b}${b}`;
      const existing = store.rooms[candidate];
      if (!existing || existing.closed || now - existing.at >= ROOM_TTL_MS) {
        return candidate;
      }
    }
    return '';
  };
  const code = pickDoubleRoomCode();
  if (!code) {
    res.status(503).json({ error: 'No free room code' });
    return;
  }

  const hostPlayer: RoomPlayer = {
    uid: user.uid,
    name: user.name,
    pic: userPicForRoom(user),
    coins: user.coins,
    gems: user.gems,
  };
  const hostColor = clampRoomColor(mode, color, 0);
  const room: RoomRecord = {
    code,
    at: now,
    host: user.uid,
    mode,
    rule,
    color: hostColor,
    colors: { [user.uid]: hostColor },
    teams: rule === 'team' ? { [user.uid]: 0 } : {},
    teamsLocked: false,
    entry,
    voice,
    players: [hostPlayer],
    uids: [user.uid],
    places: {},
    gone: [],
    round: 1,
    rematch: [],
    started: false,
    closed: false,
    left: '',
    moves: {},
    chat: [],
    updatedAt: now,
  };
  store.rooms[code] = room;
  user.activeRoom = code;
  saveStore();
  res.json({ room: serializeRoom(room) });
});

app.get('/api/rooms/:code', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const code = String(req.params.code || '').trim();
  const room = store.rooms[code];
  if (!room || room.closed || Date.now() - room.at >= ROOM_TTL_MS) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }
  if (!room.uids.includes(user.uid)) {
    res.status(403).json({ error: 'Not a member of this room' });
    return;
  }
  res.json({ room: serializeRoom(room) });
});

app.post('/api/rooms/:code/join', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const code = String(req.params.code || '').trim();
  if (!/^\d{4}$/.test(code)) {
    res.status(400).json({ error: 'Enter the 4-digit room code' });
    return;
  }
  const room = store.rooms[code];
  if (!room || room.closed) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }
  if (Date.now() - room.at >= ROOM_TTL_MS) {
    res.status(410).json({ error: 'Room expired' });
    return;
  }
  normalizeRoomColorsAndTeams(room);
  const reqColor = req.body?.color;
  const alreadyMember = room.players.some((p) => p.uid === user.uid);
  if (alreadyMember) {
    if (room.started) {
      res.status(409).json({ error: 'Game already started' });
      return;
    }
    if (reqColor !== undefined && Number.isInteger(Number(reqColor))) {
      room.colors = room.colors || {};
      room.colors[user.uid] = clampRoomColor(room.mode, Number(reqColor), room.colors[user.uid] ?? 0);
    }
    user.activeRoom = code;
    saveStore();
    const view = serializeRoom(room);
    broadcastRoom(code, { type: 'room:update', room: view });
    res.json({ room: view });
    return;
  }
  if (room.started) {
    res.status(409).json({ error: 'Game already started' });
    return;
  }
  if (room.players.length >= maxColorForMode(room.mode)) {
    res.status(409).json({ error: 'Room is full' });
    return;
  }
  if (user.coins < room.entry) {
    res.status(409).json({ error: `Not enough coins. Entry is ${room.entry}` });
    return;
  }

  const maxC = maxColorForMode(room.mode);
  const takenColors = new Set(Object.values(room.colors || {}));
  let fallbackColor = room.players.length % maxC;
  for (let i = 0; i < maxC; i++) {
    if (!takenColors.has(i)) {
      fallbackColor = i;
      break;
    }
  }
  room.colors = room.colors || {};
  room.colors[user.uid] = reqColor !== undefined ? clampRoomColor(room.mode, Number(reqColor), fallbackColor) : fallbackColor;
  if (room.rule === 'team') {
    room.teams = room.teams || {};
    room.teams[user.uid] = autoAssignTeam(room);
  }
  room.players.push({
    uid: user.uid,
    name: user.name,
    pic: userPicForRoom(user),
    coins: user.coins,
    gems: user.gems,
  });
  room.uids = room.players.map((p) => p.uid);
  room.updatedAt = Date.now();
  user.activeRoom = code;
  saveStore();

  const view = serializeRoom(room);
  broadcastRoom(code, { type: 'room:update', room: view });
  res.json({ room: view });
});

app.post('/api/rooms/:code/color', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const code = String(req.params.code || '').trim();
  const room = store.rooms[code];
  if (!room || room.closed || Date.now() - room.at >= ROOM_TTL_MS) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }
  const colorNum = Number(req.body?.color);
  const result = applyRoomColor(room, user.uid, colorNum);
  if (!result.ok) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  res.json({ room: serializeRoom(room) });
});

app.post('/api/rooms/:code/team', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const code = String(req.params.code || '').trim();
  const room = store.rooms[code];
  if (!room || room.closed || Date.now() - room.at >= ROOM_TTL_MS) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }
  const team = Number(req.body?.team);
  const result = applyRoomTeam(room, user.uid, team);
  if (!result.ok) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  res.json({ room: serializeRoom(room) });
});

app.post('/api/rooms/:code/start', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const code = String(req.params.code || '').trim();
  const room = store.rooms[code];
  if (!room || room.closed) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }
  if (room.host !== user.uid) {
    res.status(403).json({ error: 'Only the host can start the room' });
    return;
  }
  if (room.players.length < 2) {
    res.status(409).json({ error: 'Wait for at least one friend to join' });
    return;
  }
  normalizeRoomColorsAndTeams(room);
  if (room.rule === 'team') {
    if (room.players.length !== 4 && room.players.length !== 6) {
      res.status(409).json({ error: 'Team Play requires 4 players (2v2) or 6 players (3v3)' });
      return;
    }
    const [c0, c1] = countTeams(room);
    const half = room.players.length / 2;
    if (c0 !== half || c1 !== half) {
      res.status(409).json({ error: `Teams must be balanced (${half} vs ${half}) to start` });
      return;
    }
    for (const p of room.players) {
      const t = room.teams?.[p.uid];
      if (t !== 0 && t !== 1) {
        res.status(409).json({ error: 'Every player must select a team before starting' });
        return;
      }
    }
  }
  if (!room.started) {
    const now = Date.now();
    // Deduct entry coins once when the match begins
    for (const p of room.players) {
      const member = store.users[p.uid];
      if (member) {
        if (member.coins < room.entry) {
          res.status(409).json({ error: `${member.name} does not have enough coins` });
          return;
        }
      }
    }
    for (const p of room.players) {
      const member = store.users[p.uid];
      if (member) {
        member.coins -= room.entry;
        member.updatedAt = now;
        notifyUserChanged(member, { syncBoard: true, skipRoomCode: code });
      }
    }
    room.started = true;
    if (room.rule === 'team') room.teamsLocked = true;
    room.updatedAt = now;
    saveStore();
  }
  const view = serializeRoom(room);
  broadcastRoom(code, { type: 'room:update', room: view });
  res.json({ room: view });
});

app.post('/api/rooms/:code/move', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const code = String(req.params.code || '').trim();
  const room = store.rooms[code];
  if (!room || room.closed || !room.uids.includes(user.uid)) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }
  if (!room.started) {
    res.status(409).json({ error: 'Game has not started yet' });
    return;
  }
  const seq = Number(req.body?.seq);
  const val = Number(req.body?.val);
  const round = req.body?.round !== undefined ? Number(req.body.round) : undefined;
  const auto = Boolean(req.body?.auto);
  const targetUid = typeof req.body?.targetUid === 'string' ? req.body.targetUid.trim() : undefined;
  if (!auto) {
    setRoomPresence(code, user.uid, true, true);
  }
  const result = applyRoomMove(room, seq, val, { round, auto, targetUid });
  if (!result.ok) {
    const status = result.rejected === 'player_active' || result.staleRound ? 409 : 400;
    res.status(status).json(result);
    return;
  }
  res.json(result);
});

app.post('/api/rooms/:code/chat', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const code = String(req.params.code || '').trim();
  const room = store.rooms[code];
  if (!room || room.closed || !room.uids.includes(user.uid)) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }
  const gift = Boolean(req.body?.gift);
  const to = typeof req.body?.to === 'string' ? req.body.to : undefined;
  const result = applyRoomChat(room, user, req.body?.text, gift, to);
  if (!result.ok) {
    res.status(result.status || 400).json({ error: result.error });
    return;
  }
  res.json({ ok: true, msg: result.msg, user: publicSelfUser(user) });
});

app.post('/api/rooms/:code/claim', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const code = String(req.params.code || '').trim();
  const room = store.rooms[code];
  if (!room || !room.uids.includes(user.uid)) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }
  if (!room.started) {
    res.status(409).json({ error: 'Game has not started yet' });
    return;
  }
  const place = Number(req.body?.place);
  if (!Number.isInteger(place) || place < 1 || place > room.players.length) {
    res.status(400).json({ error: 'Invalid place' });
    return;
  }
  if (room.places[user.uid]) {
    res.json({ coinsAdded: 0, user: publicSelfUser(user) });
    return;
  }
  if (room.rule !== 'team' && Object.values(room.places).includes(place)) {
    res.status(409).json({ error: 'Place already claimed by another player' });
    return;
  }
  const n = room.players.length;
  const pct = PRIZE_SPLIT(n)[place - 1] || 0;
  const prize = room.rule === 'team'
    ? (place === 1 ? Math.floor((room.entry * n) / Math.max(1, Math.floor(n / 2))) : 0)
    : Math.floor((room.entry * n * pct) / 100);
  room.places[user.uid] = place;
  room.updatedAt = Date.now();
  if (prize > 0) {
    user.coins += prize;
    user.updatedAt = Date.now();
  }
  saveStore();
  notifyUserChanged(user, { syncBoard: prize > 0, skipRoomCode: code });
  broadcastRoom(code, { type: 'room:update', room: serializeRoom(room) });
  res.json({ coinsAdded: prize, user: publicSelfUser(user) });
});

function tryStartRematch(room: RoomRecord): { started: boolean; error?: string } {
  if (!room.started || room.closed) return { started: false };
  const goneSet = new Set(room.gone || []);
  const activePlayers = room.players.filter((p) => !goneSet.has(p.uid));
  room.rematch = (room.rematch || []).filter((uid) => !goneSet.has(uid) && activePlayers.some((p) => p.uid === uid));
  if (activePlayers.length < 2) return { started: false };
  if (!activePlayers.every((p) => room.rematch.includes(p.uid))) return { started: false };

  const now = Date.now();
  for (const p of activePlayers) {
    const member = store.users[p.uid];
    if (!member || member.coins < room.entry) {
      room.rematch = room.rematch.filter((id) => id !== p.uid);
      return {
        started: false,
        error: `${member ? member.name : p.name} does not have enough coins for a rematch`,
      };
    }
  }
  for (const p of activePlayers) {
    const member = store.users[p.uid];
    if (member) {
      member.coins -= room.entry;
      member.activeRoom = room.code;
      member.updatedAt = now;
      notifyUserChanged(member, { syncBoard: true, skipRoomCode: room.code });
    }
  }
  room.players = activePlayers.map(roomPlayerView);
  room.uids = room.players.map((p) => p.uid);
  if (!room.uids.includes(room.host) && room.uids[0]) {
    room.host = room.uids[0];
  }
  if (room.rule === 'team') {
    const [c0, c1] = countTeams(room);
    const validTeamSize = (room.players.length === 4 && c0 === 2 && c1 === 2)
      || (room.players.length === 6 && c0 === 3 && c1 === 3);
    if (!validTeamSize) {
      room.rule = 'normal';
      room.teams = {};
      room.teamsLocked = false;
    } else {
      room.teamsLocked = true;
    }
  }
  room.places = {};
  room.gone = [];
  room.left = '';
  room.moves = {};
  room.rematch = [];
  room.round = (Number(room.round) || 1) + 1;
  room.at = now;
  room.updatedAt = now;
  return { started: true };
}

app.post('/api/rooms/:code/rematch', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const code = String(req.params.code || '').trim();
  const room = store.rooms[code];
  if (!room || room.closed || Date.now() - room.at >= ROOM_TTL_MS || !room.uids.includes(user.uid)) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }
  if (!room.started) {
    res.status(409).json({ error: 'Match has not started yet' });
    return;
  }
  if (room.gone.includes(user.uid)) {
    res.status(409).json({ error: 'You already left this room' });
    return;
  }
  const activeCount = room.players.filter((p) => !room.gone.includes(p.uid)).length;
  if (activeCount < 2) {
    res.status(409).json({ error: 'Not enough players left in the room for a rematch' });
    return;
  }
  room.rematch = Array.isArray(room.rematch) ? room.rematch : [];
  if (!room.rematch.includes(user.uid)) {
    if (user.coins < room.entry) {
      res.status(409).json({ error: `Need ${room.entry.toLocaleString('en-US')} coins for a rematch` });
      return;
    }
    room.rematch.push(user.uid);
  }
  user.activeRoom = code;
  room.updatedAt = Date.now();
  const result = tryStartRematch(room);
  saveStore();
  const view = serializeRoom(room);
  broadcastRoom(code, { type: 'room:update', room: view });
  if (result.error) {
    res.status(409).json({ error: result.error, room: view });
    return;
  }
  res.json({ room: view, started: result.started });
});

app.post('/api/rooms/:code/leave', requireAuth, (req: AuthedRequest, res) => {
  const user = findOrCreateUser(req.authUser!);
  const code = String(req.params.code || '').trim();
  const room = store.rooms[code];
  if (user.activeRoom === code) user.activeRoom = null;
  if (!room) {
    saveStore();
    res.json({ ok: true });
    return;
  }
  if (!room.uids.includes(user.uid)) {
    saveStore();
    res.status(403).json({ error: 'Not a member of this room' });
    return;
  }
  if (room.started) {
    if (!room.gone.includes(user.uid)) room.gone.push(user.uid);
    room.rematch = (room.rematch || []).filter((uid) => uid !== user.uid);
    room.left = user.name.slice(0, 40);
    tryStartRematch(room);
  } else if (room.host === user.uid) {
    room.closed = true;
    for (const uid of room.uids) {
      if (store.users[uid]?.activeRoom === code) store.users[uid].activeRoom = null;
    }
  } else {
    room.players = room.players.filter((p) => p.uid !== user.uid);
    room.uids = room.players.map((p) => p.uid);
    if (room.colors) delete room.colors[user.uid];
    if (room.teams && !room.teamsLocked) delete room.teams[user.uid];
  }
  room.updatedAt = Date.now();
  if (room.closed) {
    roomPresence.delete(code);
  } else {
    setRoomPresence(code, user.uid, false, false);
  }
  saveStore();
  broadcastRoom(code, { type: 'room:update', room: serializeRoom(room) });
  res.json({ ok: true });
});

/* ---------- Social Preview Metadata Helper ---------- */
function getPublicOrigin(req: Request): string {
  const rawHost = getRequestHost(req);
  const safeHost = /^[a-z0-9.-]+(:\d{1,5})?$/i.test(rawHost) ? rawHost : '';
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const isLocal =
    !safeHost ||
    safeHost === 'localhost' ||
    safeHost === '127.0.0.1' ||
    safeHost.startsWith('localhost:') ||
    safeHost.startsWith('127.0.0.1:');
  if (safeHost) {
    const proto = fwdProto === 'https' || req.secure || !isLocal ? 'https' : 'http';
    return `${proto}://${safeHost}`;
  }
  return getAppUrl();
}

function escapeHtmlAttr(val: string): string {
  return val.replace(/[&"<>]/g, (c) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' }[c] || c));
}

function injectSocialMeta(html: string, req: Request): string {
  const origin = getPublicOrigin(req);
  const rawPath = (req.path || '/').replace(/[\s"'<>\\]/g, '') || '/';
  const safePath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  const pageUrl = escapeHtmlAttr(`${origin}${safePath}`);
  const iconUrl = escapeHtmlAttr(`${origin}/pwa-512x512.png`);
  const jsonIconUrl = `${origin}/pwa-512x512.png`;

  let out = html
    .replace(/(<meta\s+property="og:url"\s+content=")[^"]*(")/i, (_m, a, b) => `${a}${pageUrl}${b}`)
    .replace(/(<meta\s+property="og:image"\s+content=")[^"]*(")/i, (_m, a, b) => `${a}${iconUrl}${b}`)
    .replace(/(<meta\s+name="twitter:image"\s+content=")[^"]*(")/i, (_m, a, b) => `${a}${iconUrl}${b}`)
    .replace(/(<link\s+rel="image_src"\s+href=")[^"]*(")/i, (_m, a, b) => `${a}${iconUrl}${b}`)
    .replace(/"image":\s*"\/pwa-512x512\.png"/i, () => `"image": ${JSON.stringify(jsonIconUrl)}`);

  if (/<link\s+rel="canonical"/i.test(out)) {
    out = out.replace(/(<link\s+rel="canonical"\s+href=")[^"]*(")/i, (_m, a, b) => `${a}${pageUrl}${b}`);
  } else {
    out = out.replace(/<\/head>/i, () => `    <link rel="canonical" href="${pageUrl}" />\n  </head>`);
  }

  if (origin.startsWith('https://')) {
    out = out.replace(/(<meta\s+property="og:image:secure_url"\s+content=")[^"]*(")/i, (_m, a, b) => `${a}${iconUrl}${b}`);
  } else {
    out = out.replace(/\s*<meta\s+property="og:image:secure_url"[^>]*\/?>/i, '');
  }
  return out;
}

/* ---------- Vite Dev Middleware / Production Static Assets ---------- */
async function startServer() {
  const distDir = path.resolve(process.cwd(), 'dist');
  const distIndex = path.resolve(distDir, 'index.html');
  const useDist =
    fs.existsSync(distIndex) &&
    (process.env.NODE_ENV === 'production' || process.env.npm_lifecycle_event === 'start');

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found' });
  });
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const msg = err && typeof err === 'object' && 'message' in err ? String((err as Error).message) : 'Server error';
    const status = err && typeof err === 'object' && 'status' in err ? Number((err as { status?: number }).status) : 500;
    const code = Number.isInteger(status) && status >= 400 && status < 600 ? status : 500;
    res.status(code).json({ error: code === 400 ? 'Invalid request payload' : msg });
  });

  if (useDist) {
    const distHtmlTemplate = fs.readFileSync(distIndex, 'utf8');
    app.use(express.static(distDir, { index: false }));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/ws')) {
        next();
        return;
      }
      res.type('html').send(injectSocialMeta(distHtmlTemplate, req));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: false,
        ws: {
          server,
          path: '/__vite_hmr',
        },
      },
      appType: 'spa',
    });
    const devIndexPath = path.resolve(process.cwd(), 'index.html');
    app.use(async (req, res, next) => {
      if (req.method !== 'GET') {
        next();
        return;
      }
      const p = req.path || '/';
      if (
        p.startsWith('/api/') ||
        p.startsWith('/ws') ||
        p.startsWith('/@') ||
        p.startsWith('/src/') ||
        p.startsWith('/node_modules/') ||
        path.posix.extname(p) !== ''
      ) {
        next();
        return;
      }
      try {
        const rawHtml = fs.readFileSync(devIndexPath, 'utf8');
        const withMeta = injectSocialMeta(rawHtml, req);
        const transformed = await vite.transformIndexHtml(req.originalUrl, withMeta);
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).type('html').send(transformed);
      } catch (err) {
        next(err);
      }
    });
    app.use(vite.middlewares);
  }

  server.on('upgrade', (req, socket, head) => {
    const reqUrl = req.url || '';
    if (reqUrl.startsWith('/ws')) {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
      return;
    }
    if (!useDist && reqUrl.startsWith('/__vite_hmr')) {
      return;
    }
    socket.destroy();
  });

  const authenticateWsClient = (client: ClientSocket, u: UserRecord) => {
    client.uid = u.uid;
    sendWs(client.ws, {
      type: 'auth:ok',
      user: publicSelfUser(u),
      friends: hydratedFriends(u),
      developer: publicDeveloperProfile(),
    });
    for (const other of Object.values(store.users)) {
      if (other.friends.some((f) => f.uid === u.uid)) {
        broadcastToUid(other.uid, {
          type: 'friends:update',
          friends: hydratedFriends(other),
        });
      }
    }
  };

  wss.on('connection', (ws, req) => {
    const client: ClientSocket = { ws, uid: '', roomCode: null, active: true };
    clients.add(client);

    const cookies = parseCookieHeader(req.headers.cookie);
    const cookieSession = getSessionRecord(cookies[SESSION_COOKIE_NAME]);
    if (cookieSession) {
      const u = findOrCreateUser(identityFromSession(cookieSession));
      authenticateWsClient(client, u);
    }

    const pingInterval = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        sendWs(ws, { type: 'pong', ts: Date.now() });
      }
    }, 25000);

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as Record<string, unknown>;
        if (msg.type === 'ping') {
          if (client.uid && client.roomCode) {
            setRoomPresence(client.roomCode, client.uid, client.active, true);
          }
          sendWs(ws, { type: 'pong', ts: Date.now() });
          return;
        }
        if (msg.type === 'auth' && typeof msg.token === 'string') {
          const verified = verifySessionToken(msg.token);
          if (!verified) return;
          const u = findOrCreateUser(identityFromSession(verified.session));
          if (client.uid !== u.uid) {
            authenticateWsClient(client, u);
          }
          return;
        }
        if (!client.uid) return;
        if (msg.type === 'room:watch') {
          const code = typeof msg.code === 'string' ? msg.code.trim() : '';
          const prevCode = client.roomCode;
          const room = code ? store.rooms[code] : undefined;
          const active = msg.active === undefined ? true : Boolean(msg.active);
          if (prevCode && prevCode !== code) {
            client.roomCode = null;
            const rem = hasOpenRoomSocket(prevCode, client.uid);
            if (!rem.open) setRoomPresence(prevCode, client.uid, false, true);
          }
          if (room && room.uids.includes(client.uid)) {
            client.roomCode = code;
            client.active = active;
            setRoomPresence(code, client.uid, active, true);
            sendWs(ws, { type: 'room:update', room: serializeRoom(room) });
          } else {
            client.roomCode = null;
          }
        } else if (msg.type === 'room:unwatch') {
          const prevCode = client.roomCode;
          client.roomCode = null;
          if (prevCode) {
            const rem = hasOpenRoomSocket(prevCode, client.uid);
            setRoomPresence(prevCode, client.uid, rem.open && rem.active, true);
          }
        } else if (msg.type === 'room:presence') {
          const code = typeof msg.code === 'string' ? msg.code.trim() : (client.roomCode || '');
          const room = code ? store.rooms[code] : undefined;
          if (room && room.uids.includes(client.uid)) {
            const active = Boolean(msg.active);
            client.roomCode = code;
            client.active = active;
            const rem = hasOpenRoomSocket(code, client.uid);
            setRoomPresence(code, client.uid, rem.active || active, true);
          }
        } else if (msg.type === 'room:move') {
          const code = typeof msg.code === 'string' ? msg.code.trim() : (client.roomCode || '');
          const room = code ? store.rooms[code] : undefined;
          const seq = Number(msg.seq);
          const val = Number(msg.val);
          const round = msg.round !== undefined ? Number(msg.round) : undefined;
          const auto = Boolean(msg.auto);
          const targetUid = typeof msg.targetUid === 'string' ? msg.targetUid.trim() : undefined;
          if (!room || room.closed || !room.uids.includes(client.uid)) {
            sendWs(ws, { type: 'room:move:ack', code, round, seq, ok: false, error: 'Room not found' });
            return;
          }
          if (!auto) {
            client.roomCode = code;
            client.active = true;
            setRoomPresence(code, client.uid, true, true);
          }
          const result = applyRoomMove(room, seq, val, { round, auto, targetUid });
          sendWs(ws, {
            type: 'room:move:ack',
            code,
            round: Number(room.round) || 1,
            seq,
            ...result,
          });
        } else if (msg.type === 'room:team') {
          const code = typeof msg.code === 'string' ? msg.code.trim() : (client.roomCode || '');
          const room = code ? store.rooms[code] : undefined;
          const team = Number(msg.team);
          if (!room || room.closed || Date.now() - room.at >= ROOM_TTL_MS) {
            sendWs(ws, { type: 'room:team:ack', code, ok: false, error: 'Room not found' });
            return;
          }
          const result = applyRoomTeam(room, client.uid, team);
          sendWs(ws, { type: 'room:team:ack', code, ok: result.ok, error: result.error });
        } else if (msg.type === 'room:color') {
          const code = typeof msg.code === 'string' ? msg.code.trim() : (client.roomCode || '');
          const room = code ? store.rooms[code] : undefined;
          const colorNum = Number(msg.color);
          if (!room || room.closed || Date.now() - room.at >= ROOM_TTL_MS) {
            sendWs(ws, { type: 'room:color:ack', code, ok: false, error: 'Room not found' });
            return;
          }
          const result = applyRoomColor(room, client.uid, colorNum);
          sendWs(ws, { type: 'room:color:ack', code, ok: result.ok, error: result.error });
        } else if (msg.type === 'room:chat') {
          const code = typeof msg.code === 'string' ? msg.code.trim() : (client.roomCode || '');
          const room = code ? store.rooms[code] : undefined;
          const user = store.users[client.uid];
          if (!room || room.closed || !user) {
            sendWs(ws, { type: 'room:chat:ack', code, ok: false, error: 'Room not found' });
            return;
          }
          const result = applyRoomChat(room, user, msg.text, Boolean(msg.gift), typeof msg.to === 'string' ? msg.to : undefined);
          sendWs(ws, { type: 'room:chat:ack', code, ok: result.ok, msg: result.msg, error: result.error });
        }
      } catch {
        // ignore invalid WS frames
      }
    });

    ws.on('close', () => {
      clearInterval(pingInterval);
      const prevCode = client.roomCode;
      clients.delete(client);
      if (client.uid) {
        if (prevCode) {
          const rem = hasOpenRoomSocket(prevCode, client.uid);
          setRoomPresence(prevCode, client.uid, rem.open && rem.active, true);
        }
        for (const other of Object.values(store.users)) {
          if (other.friends.some((f) => f.uid === client.uid)) {
            broadcastToUid(other.uid, {
              type: 'friends:update',
              friends: hydratedFriends(other),
            });
          }
        }
      }
    });
  });

  // Periodically notify active rooms when a player's connection goes stale.
  setInterval(() => {
    const now = Date.now();
    for (const [code, map] of roomPresence.entries()) {
      const room = store.rooms[code];
      if (!room || room.closed || now - room.at >= ROOM_TTL_MS) {
        roomPresence.delete(code);
        continue;
      }
      let changed = false;
      for (const [uid, entry] of Object.entries(map)) {
        if (entry.active && now - entry.lastSeen > ROOM_PRESENCE_STALE_MS) {
          entry.active = false;
          entry.awaySince = entry.lastSeen || now;
          changed = true;
        }
      }
      if (changed) {
        broadcastRoom(code, { type: 'room:presence', code, presence: roomPresenceView(code) });
      }
    }
  }, 5000);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[ludo-server] Listening on http://0.0.0.0:${PORT} (${useDist ? 'prod' : 'dev'})`);
  });
}

startServer().catch((err) => {
  console.error('[ludo-server] Fatal startup error:', err);
  process.exit(1);
});
