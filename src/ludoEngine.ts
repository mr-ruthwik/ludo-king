import jsQR from "jsqr";
import QRCode from "qrcode";

const AUTO_DEVELOPER = false; /* true: Developer joins automatically in all modes; false: real players only */

let initialized = false;

export function initLudoGame(): void {
    if (initialized) return;
    initialized = true;
    let sessionToken = "";
    const setSessionToken = (tok: string) => {
        sessionToken = tok || "";
        try { localStorage.removeItem("ludo-session-token"); } catch { /* ignore */ }
    };
    const PLAYER_DEVICE_KEY = "ludo-player-device-v1";
    const LAST_PID_KEY = "ludo-last-pid";
    const readDeviceCred = (): { uid: string; pid: string; deviceKey: string } | null => {
        try {
            const raw = localStorage.getItem(PLAYER_DEVICE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed.uid === "string" && typeof parsed.deviceKey === "string") {
                return { uid: parsed.uid, pid: String(parsed.pid || ""), deviceKey: parsed.deviceKey };
            }
        } catch { /* ignore */ }
        return null;
    };
    const writeDeviceCred = (uid: string, pid: string, deviceKey?: string) => {
        try {
            const prev = readDeviceCred();
            const keyToSave = deviceKey || (prev && prev.uid === uid ? prev.deviceKey : "");
            if (uid) localStorage.setItem(LAST_PID_KEY, String(pid || ""));
            if (uid && keyToSave) {
                localStorage.setItem(PLAYER_DEVICE_KEY, JSON.stringify({ uid, pid: String(pid || ""), deviceKey: keyToSave }));
            }
        } catch { /* ignore */ }
    };
    let settingsSyncPending = false;
    const PROFILES_KEY = "ludo-profiles-v1";
    const LAST_NAME_KEY = "ludo-last-name";
    const SIGNED_OUT_KEY = "ludo-signed-out";
    const LEGACY_LOCAL_SAVE_KEY = "ludo-local-save-v1";
    const LEGACY_VIEW_KEY = "beatzen-view";
    let localAuthoritative = false;
    let offlineMode = false;
    let pendingLocalRestore: any = null;
    let authCheckPromise: Promise<boolean> | null = null;
    let sessionResumePromise: Promise<boolean> | null = null;
    let lastResumeStatus = 0;
    let authBusy = false;
    let syncCodeCache = "";
    let syncPidCache = "";
    let syncQrTokenCache = "";
    let syncQrNameCache = "";

    const normalizePlayerName = (raw: unknown): string =>
        typeof raw === "string"
            ? raw.replace(/[\x00-\x1f\x7f]/g, "").replace(/\s+/g, " ").trim().slice(0, 30)
            : "";
    const nameKeyOf = (raw: unknown): string => normalizePlayerName(raw).toLowerCase();
    const viewKeyFor = (rawName: unknown): string => `beatzen-view:${nameKeyOf(rawName) || "player"}`;

    interface NameHistoryEntry {
        name: string;
        at: number;
    }

    function sanitizeNameHistory(raw: unknown): NameHistoryEntry[] {
        if (!Array.isArray(raw)) return [];
        const out: NameHistoryEntry[] = [];
        for (const item of raw) {
            if (!item || typeof item !== "object") continue;
            const rec = item as { name?: unknown; at?: unknown };
            const clean = normalizePlayerName(rec.name);
            if (!clean) continue;
            const at = Number(rec.at);
            out.push({ name: clean, at: Number.isFinite(at) && at > 0 ? Math.floor(at) : Date.now() });
        }
        return out.slice(-50);
    }

    function mergeNameHistory(a: unknown, b: unknown): NameHistoryEntry[] {
        const listA = sanitizeNameHistory(a);
        const listB = sanitizeNameHistory(b);
        if (!listB.length) return listA;
        if (!listA.length) return listB;
        const out: NameHistoryEntry[] = [];
        const seen = new Set<string>();
        for (const item of [...listA, ...listB]) {
            const k = `${nameKeyOf(item.name)}:${item.at}`;
            if (!seen.has(k)) {
                seen.add(k);
                out.push(item);
            }
        }
        out.sort((x, y) => x.at - y.at);
        return out.slice(-50);
    }

    function appendNameHistory(history: unknown, oldName: string, newName: string, at = Date.now()): NameHistoryEntry[] {
        const list = sanitizeNameHistory(history);
        const cleanOld = normalizePlayerName(oldName);
        const cleanNew = normalizePlayerName(newName);
        if (cleanOld && cleanNew && cleanOld.toLowerCase() !== cleanNew.toLowerCase()) {
            list.push({ name: cleanOld, at });
        }
        return list.slice(-50);
    }

    const GUEST_HISTORY_KEY = "ludo-guest-history-v1";

    interface GameHistoryPlayer {
        name: string;
        color: string;
        hex: string;
        place: number;
        team?: number;
        kills: number;
        home: number;
        status: "won" | "lost" | "left" | "kicked" | "playing";
        you?: boolean;
    }

    interface GameHistoryEntry {
        id: string;
        at: number;
        startedAt: number;
        durationSec: number;
        source: "developer" | "pass" | "friends";
        board: "Classic" | "5 Players" | "6 Players" | "7 Players" | "8 Players";
        playersCount: number;
        rule: "normal" | "team" | "kill";
        roomCode: string;
        entry: number;
        prize: number;
        netCoins: number;
        outcome: "won" | "lost" | "quit" | "kicked" | "completed";
        myPlace: number;
        myName: string;
        myColor: string;
        winner: string;
        kills: number;
        killed: number;
        tokensHome: number;
        players: GameHistoryPlayer[];
    }

    function sanitizeGameHistory(raw: unknown): GameHistoryEntry[] {
        if (!Array.isArray(raw)) return [];
        const out: GameHistoryEntry[] = [];
        const seen = new Set<string>();
        const allowedSources = new Set(["developer", "pass", "friends"]);
        const allowedBoards = new Set(["Classic", "5 Players", "6 Players", "7 Players", "8 Players"]);
        const allowedRules = new Set(["normal", "team", "kill"]);
        const allowedOutcomes = new Set(["won", "lost", "quit", "kicked", "completed"]);
        const allowedStatuses = new Set(["won", "lost", "left", "kicked", "playing"]);
        for (const item of raw) {
            if (!item || typeof item !== "object") continue;
            const r = item as Record<string, unknown>;
            const id = typeof r.id === "string" ? r.id.trim().slice(0, 80) : "";
            if (!id || seen.has(id)) continue;
            seen.add(id);
            const atNum = Number(r.at);
            const at = Number.isFinite(atNum) && atNum > 0 ? Math.floor(atNum) : Date.now();
            const startNum = Number(r.startedAt);
            const startedAt = Number.isFinite(startNum) && startNum > 0 ? Math.floor(startNum) : at;
            const durNum = Number(r.durationSec);
            const durationSec = Number.isFinite(durNum) && durNum >= 0 ? Math.min(86400, Math.floor(durNum)) : Math.max(0, Math.floor((at - startedAt) / 1000));
            const source = allowedSources.has(String(r.source)) ? (r.source as GameHistoryEntry["source"]) : "developer";
            const board = allowedBoards.has(String(r.board)) ? (r.board as GameHistoryEntry["board"]) : "Classic";
            const rule = allowedRules.has(String(r.rule)) ? (r.rule as GameHistoryEntry["rule"]) : "normal";
            const outcome = allowedOutcomes.has(String(r.outcome)) ? (r.outcome as GameHistoryEntry["outcome"]) : "completed";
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
                if (!p || typeof p !== "object") continue;
                const pr = p as Record<string, unknown>;
                const hex = typeof pr.hex === "string" && /^#[0-9a-fA-F]{3,8}$/.test(pr.hex.trim()) ? pr.hex.trim() : "#29a9f9";
                const pStatus = allowedStatuses.has(String(pr.status)) ? (pr.status as GameHistoryPlayer["status"]) : "playing";
                const teamNum = Number(pr.team);
                players.push({
                    name: normalizePlayerName(pr.name) || "Player",
                    color: typeof pr.color === "string" ? pr.color.trim().slice(0, 20) : "",
                    hex,
                    place: Math.min(8, Math.max(0, Math.floor(Number(pr.place) || 0))),
                    ...(teamNum === 0 || teamNum === 1 ? { team: teamNum } : {}),
                    kills: Math.max(0, Math.floor(Number(pr.kills) || 0)),
                    home: Math.min(4, Math.max(0, Math.floor(Number(pr.home) || 0))),
                    status: pStatus,
                    ...(pr.you ? { you: true } : {})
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
                roomCode: typeof r.roomCode === "string" ? r.roomCode.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 12) : "",
                entry,
                prize,
                netCoins,
                outcome,
                myPlace,
                myName: normalizePlayerName(r.myName) || "Player",
                myColor: typeof r.myColor === "string" ? r.myColor.trim().slice(0, 20) : "",
                winner: normalizePlayerName(r.winner) || "",
                kills,
                killed,
                tokensHome,
                players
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

    function readGuestHistory(): GameHistoryEntry[] {
        try {
            const raw = localStorage.getItem(GUEST_HISTORY_KEY);
            return raw ? sanitizeGameHistory(JSON.parse(raw)) : [];
        } catch {
            return [];
        }
    }

    function writeGuestHistory(list: GameHistoryEntry[]) {
        try {
            localStorage.setItem(GUEST_HISTORY_KEY, JSON.stringify(sanitizeGameHistory(list)));
        } catch { /* ignore */ }
    }

    /* ---------- sounds and music ---------- */
    const SOUND_CUSTOM_KEY = "ludo-sound-custom";
    const SOUND_CATALOG: { group: string; items: { id: string; label: string; presets: string[] }[] }[] = [
        {
            group: "Board & Dice",
            items: [
                { id: "dice", label: "Dice Roll", presets: ["Royal Ivory", "Mahogany Box", "Suede Mat", "Obsidian Tile", "Oak Shaker", "Silk Runner", "Jade Tray", "Slate Arena", "Copper Tin", "Emerald Cloth"] },
                { id: "step", label: "Coin Step", presets: ["Ivory Hop", "Teak Knock", "Pearl Drop", "Thumb Snap", "Cork Plop", "Satin Glide", "Chime Pip", "Token Skip", "Spring Bounce", "Velvet Brush"] },
                { id: "out", label: "Leave Base", presets: ["Gate Open", "Boost Pad", "Lyre Sweep", "Wind Rush", "Aurora Lift", "Trumpet Call", "Comet Dash", "Vault Jump", "Horn Surge", "Prism Rise"] },
                { id: "safe", label: "Safe Point", presets: ["Castle Ward", "Beacon Ping", "Safe Harbor", "Crown Aura", "Lute Bloom", "Temple Gong", "Platinum Ring", "Velvet Guard", "Amber Chord", "Royal Crest"] },
                { id: "kill", label: "Capture Coin", presets: ["Board Slam", "Shatter Hit", "Meteor Drop", "Cannon Boom", "Swoosh Cut", "Whip Crack", "Vault Lock", "Hammer Strike", "Sonic Snap", "Storm Crash"] },
                { id: "home", label: "Reach Home", presets: ["Palace Chime", "Golden Harp", "Hero Bugle", "Celesta Spin", "Tower Bells", "Grand Chord", "Ocarina Run", "Star Shower", "Xylo Triumph", "Monarch March"] },
                { id: "six", label: "Rolled Six", presets: ["Jackpot Pip", "Lucky Surge", "Kalimba Leap", "Solar Chime", "Neon Pop", "Stab Brass", "Pixel Glitter", "Twin Spark", "Royal Fifth", "Bonus Beam"] }
            ]
        },
        {
            group: "Turn & Alerts",
            items: [
                { id: "turn", label: "Your Turn", presets: ["Turn Cue", "Balafon Tap", "Cloister Bell", "Signal Tone", "Panpipe Note", "Bronze Hum", "Sonar Cue", "Koto Pluck", "Ivory Triad", "Double Rap"] },
                { id: "tick", label: "Timer Tick", presets: ["Pawn Tap", "Grandfather", "Quartz Pip", "Soft Heart", "Pendulum", "Wrist Sweep", "Bass Beat", "Reed Click", "Muted Dot", "Suede Tock"] },
                { id: "tickLast", label: "Final Countdown", presets: ["Crunch Beep", "Fast Pulse", "Timer Siren", "Echo Lock", "Bronze Toll", "Swell Tone", "Clack Pair", "Volt Warning", "Horn Jolt", "Laser Pip"] },
                { id: "bad", label: "Warning / Skip", presets: ["Penalty Tone", "Foghorn Low", "Dull Impact", "Slip Trombone", "Block Thud", "Air Exhale", "Deny Chirp", "Cello Mute", "Empty Thunk", "Brake Halt"] }
            ]
        },
        {
            group: "Social & Rewards",
            items: [
                { id: "click", label: "Button Click", presets: ["Tactile Pop", "Dew Drop", "Cherry Switch", "Crystal Dot", "Rivet Click", "Cushion Tap", "Stone Pip", "Crisp Latch", "Hollow Thock", "Brush Flick"] },
                { id: "msg", label: "Chat Message", presets: ["Inbox Chime", "Water Blip", "Twin Note", "Guitar Nip", "Icicle Ping", "Xylo Tap", "Mandolin", "Silver Whisper", "Bird Chirp", "Plink Fall"] },
                { id: "gift", label: "Gift & Emoji", presets: ["Confetti Pop", "Honey Bell", "Champagne", "Pixie Bell", "Bongos Joy", "Giggle Arp", "Lyre Flourish", "Sugar Ding", "Nova Blink", "Shimmer Wave"] },
                { id: "coin", label: "Coin Reward", presets: ["Bullion Clink", "Token Bank", "Vault Triad", "Till Chime", "Mint Cascade", "Crown Gleam", "Pocket Chink", "Diamond Ping", "Bronze Coin", "Imperial Ding"] },
                { id: "spin", label: "Spin Wheel", presets: ["Fortune Peg", "Cedar Click", "Razor Tick", "Velvet Flap", "Midway Bell", "Clockwork", "Crystal Peg", "Gilded Pin", "Leather Tab", "Satin Gear"] },
                { id: "win", label: "Game Win", presets: ["Crown Anthem", "Island Fiesta", "Celestial Arp", "Retro Champ", "Citadel Brass", "Cathedral Ring", "Pipe Jubilee", "Sapphire Glow", "Piper Parade", "Empire Finale"] },
                { id: "lose", label: "Game Lose", presets: ["Dusk Chord", "Velvet Cello", "Distant Horn", "Evening Toll", "Game Over", "Minor Cadence", "Temple Fade", "Drift Reed", "Amber Sunset", "Curtain Drop"] }
            ]
        }
    ];
    const ALL_SOUND_IDS = SOUND_CATALOG.flatMap(c => c.items.map(i => i.id));
    const clampSoundVol = (v: any) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 100;
    };
    const clampStyle = (v: any) => {
        const n = Math.floor(Number(v));
        return Number.isFinite(n) ? Math.max(0, Math.min(9, n)) : 0;
    };
    const soundCustom: { musicVol: number; sfxVol: number; disabled: Record<string, boolean>; styles: Record<string, number> } = {
        musicVol: 100,
        sfxVol: 100,
        disabled: {},
        styles: {}
    };
    try {
        const raw = localStorage.getItem(SOUND_CUSTOM_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === "object") {
                soundCustom.musicVol = clampSoundVol(parsed.musicVol);
                soundCustom.sfxVol = clampSoundVol(parsed.sfxVol);
                if (parsed.disabled && typeof parsed.disabled === "object") {
                    const clean: Record<string, boolean> = {};
                    ALL_SOUND_IDS.forEach(id => { if (parsed.disabled[id]) clean[id] = true; });
                    soundCustom.disabled = clean;
                }
                if (parsed.styles && typeof parsed.styles === "object") {
                    const cleanStyles: Record<string, number> = {};
                    ALL_SOUND_IDS.forEach(id => {
                        if (parsed.styles[id] !== undefined) cleanStyles[id] = clampStyle(parsed.styles[id]);
                    });
                    soundCustom.styles = cleanStyles;
                }
            }
        }
    } catch { /* storage blocked */ }
    function cloneSoundState(src: { musicVol: number; sfxVol: number; disabled: Record<string, boolean>; styles: Record<string, number> }) {
        return {
            musicVol: clampSoundVol(src.musicVol),
            sfxVol: clampSoundVol(src.sfxVol),
            disabled: { ...src.disabled },
            styles: { ...src.styles }
        };
    }
    function serializeSoundState(src: { musicVol: number; sfxVol: number; disabled: Record<string, boolean>; styles: Record<string, number> }) {
        const disabled = ALL_SOUND_IDS.filter(id => !!src.disabled[id]);
        const styles: Record<string, number> = {};
        ALL_SOUND_IDS.forEach(id => {
            const st = clampStyle(src.styles[id] || 0);
            if (st > 0) styles[id] = st;
        });
        return JSON.stringify({
            musicVol: clampSoundVol(src.musicVol),
            sfxVol: clampSoundVol(src.sfxVol),
            disabled,
            styles
        });
    }
    const savedSoundState = cloneSoundState(soundCustom);
    let draftMaster: { music: boolean; sound: boolean } | null = null;
    function saveSoundCustom() {
        try { localStorage.setItem(SOUND_CUSTOM_KEY, JSON.stringify(soundCustom)); } catch { /* storage blocked */ }
        savedSoundState.musicVol = clampSoundVol(soundCustom.musicVol);
        savedSoundState.sfxVol = clampSoundVol(soundCustom.sfxVol);
        savedSoundState.disabled = { ...soundCustom.disabled };
        savedSoundState.styles = { ...soundCustom.styles };
    }

    const SFX = (() => {
        let ctx: AudioContext | null = null,
            fx: GainNode | null = null,
            bg: GainNode | null = null,
            noise: AudioBuffer | null = null,
            timer: any = null,
            step = 0,
            nextAt = 0;
        const AC = window.AudioContext || (window as any).webkitAudioContext;
        const on = (key: string) => typeof settings === "undefined" || settings[key];
        const hz = (n: number) => 440 * Math.pow(2, (n - 69) / 12);

        function applyGains() {
            if (fx) fx.gain.value = 1.5 * (soundCustom.sfxVol / 100);
            if (bg) bg.gain.value = (on("music") && !document.hidden && timer) ? .48 * (soundCustom.musicVol / 100) : 0;
        }

        function init() {
            if (ctx || !AC) return;
            ctx = new AC();
            const limit = ctx!.createDynamicsCompressor();
            limit.threshold.value = -6;
            limit.knee.value = 4;
            limit.ratio.value = 16;
            limit.attack.value = .002;
            limit.release.value = .15;
            limit.connect(ctx!.destination);
            fx = ctx!.createGain();
            fx.gain.value = 1.5 * (soundCustom.sfxVol / 100);
            fx.connect(limit);
            bg = ctx!.createGain();
            bg.gain.value = .48 * (soundCustom.musicVol / 100);
            bg.connect(limit);
            noise = ctx!.createBuffer(1, ctx!.sampleRate / 4, ctx!.sampleRate);
            const d = noise.getChannelData(0);
            for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
        }

        function tone(out: AudioNode, t: number, f: number, len: number, type: OscillatorType, vol: number, slide?: number) {
            if (!ctx) return;
            const o = ctx.createOscillator(), g = ctx.createGain();
            o.type = type;
            o.frequency.setValueAtTime(f, t);
            if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + len);
            g.gain.setValueAtTime(.0001, t);
            g.gain.exponentialRampToValueAtTime(vol, t + .008);
            g.gain.exponentialRampToValueAtTime(.0001, t + len);
            o.connect(g);
            g.connect(out);
            o.onended = () => { try { o.disconnect(); g.disconnect(); } catch { /* ignore */ } };
            o.start(t);
            o.stop(t + len + .02);
        }

        function hit(out: AudioNode, t: number, freq: number, len: number, vol: number) {
            if (!ctx) return;
            const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
            s.buffer = noise;
            f.type = "bandpass";
            f.frequency.value = freq;
            g.gain.setValueAtTime(vol, t);
            g.gain.exponentialRampToValueAtTime(.0001, t + len);
            s.connect(f);
            f.connect(g);
            g.connect(out);
            s.onended = () => { try { s.disconnect(); f.disconnect(); g.disconnect(); } catch { /* ignore */ } };
            s.start(t);
            s.stop(t + len);
        }

        function diceHit(out: AudioNode, at: number, bodyHz: number, edgeHz: number, vol: number, dur: number, qBody: number, qEdge: number, subHz = 0, ringHz = 0) {
            if (!ctx || !noise) return;
            const offset = Math.random() * 0.21;
            const s1 = ctx.createBufferSource(), f1 = ctx.createBiquadFilter(), g1 = ctx.createGain();
            s1.buffer = noise;
            f1.type = "bandpass";
            f1.frequency.setValueAtTime(bodyHz, at);
            f1.Q.value = qBody;
            g1.gain.setValueAtTime(0.0001, at);
            g1.gain.linearRampToValueAtTime(vol * 0.72, at + 0.0022);
            g1.gain.exponentialRampToValueAtTime(0.0001, at + dur);
            s1.connect(f1); f1.connect(g1); g1.connect(out);
            s1.onended = () => { try { s1.disconnect(); f1.disconnect(); g1.disconnect(); } catch { /* ignore */ } };
            s1.start(at, offset, dur + 0.018);

            const s2 = ctx.createBufferSource(), f2 = ctx.createBiquadFilter(), g2 = ctx.createGain();
            s2.buffer = noise;
            f2.type = "bandpass";
            f2.frequency.setValueAtTime(edgeHz, at);
            f2.Q.value = qEdge;
            g2.gain.setValueAtTime(0.0001, at);
            g2.gain.linearRampToValueAtTime(vol * 0.44, at + 0.0014);
            g2.gain.exponentialRampToValueAtTime(0.0001, at + dur * 0.65);
            s2.connect(f2); f2.connect(g2); g2.connect(out);
            s2.onended = () => { try { s2.disconnect(); f2.disconnect(); g2.disconnect(); } catch { /* ignore */ } };
            s2.start(at, (offset + 0.065) % 0.24, dur + 0.015);

            if (subHz > 0) {
                const o = ctx.createOscillator(), og = ctx.createGain();
                o.type = "sine";
                o.frequency.setValueAtTime(subHz + (Math.random() - 0.5) * 14, at);
                o.frequency.exponentialRampToValueAtTime(subHz * 0.52, at + 0.045);
                og.gain.setValueAtTime(0.0001, at);
                og.gain.linearRampToValueAtTime(vol * 0.34, at + 0.0028);
                og.gain.exponentialRampToValueAtTime(0.0001, at + 0.052);
                o.connect(og); og.connect(out);
                o.onended = () => { try { o.disconnect(); og.disconnect(); } catch { /* ignore */ } };
                o.start(at); o.stop(at + 0.065);
            }
            if (ringHz > 0) {
                tone(out, at, ringHz + (Math.random() - 0.5) * 28, Math.min(0.095, dur * 2.4), "sine", vol * 0.16, ringHz * 0.96);
            }
        }

        function playDicePreset(t: number, style: number) {
            if (!ctx || !noise || !fx) return;
            // 10 brand-new tactile dice acoustics with unique resonance and tumble rhythms
            const cfgs = [
                // 0: Royal Ivory
                { lp: 2850, qB: 3.6, qE: 2.9, toss: [640, 1280, 0.068], sub: 168, ring: 980, taps: [[0.030, 520, 1580, 0.42, 0.024, 0], [0.074, 590, 1760, 0.46, 0.021, 0], [0.126, 480, 1440, 0.40, 0.024, 1], [0.184, 550, 1620, 0.44, 0.023, 0], [0.258, 460, 1380, 0.40, 0.026, 1], [0.342, 420, 1260, 0.34, 0.028, 1], [0.422, 470, 1360, 0.22, 0.022, 0]] },
                // 1: Mahogany Box
                { lp: 2350, qB: 5.2, qE: 2.4, toss: [360, 920, 0.095], sub: 138, ring: 380, taps: [[0.034, 380, 1180, 0.48, 0.030, 1], [0.082, 440, 1340, 0.50, 0.026, 0], [0.138, 350, 1080, 0.46, 0.029, 1], [0.208, 410, 1240, 0.48, 0.028, 1], [0.288, 330, 1020, 0.42, 0.032, 1], [0.376, 310, 940, 0.32, 0.035, 1], [0.448, 340, 1040, 0.18, 0.028, 0]] },
                // 2: Suede Mat
                { lp: 1620, qB: 2.0, qE: 1.5, toss: [310, 680, 0.105], sub: 118, ring: 0, taps: [[0.044, 270, 760, 0.40, 0.036, 1], [0.104, 310, 840, 0.44, 0.033, 1], [0.172, 260, 720, 0.38, 0.035, 1], [0.252, 285, 790, 0.36, 0.036, 1], [0.346, 240, 670, 0.30, 0.040, 1], [0.436, 255, 700, 0.20, 0.036, 1]] },
                // 3: Obsidian Tile
                { lp: 5400, qB: 4.5, qE: 4.8, toss: [1150, 2600, 0.055], sub: 225, ring: 1740, taps: [[0.022, 980, 3200, 0.38, 0.014, 0], [0.054, 1120, 3550, 0.44, 0.013, 0], [0.092, 920, 2980, 0.42, 0.014, 0], [0.136, 1060, 3360, 0.45, 0.015, 0], [0.192, 880, 2840, 0.40, 0.016, 1], [0.258, 940, 3040, 0.34, 0.017, 0], [0.330, 840, 2720, 0.28, 0.016, 0], [0.398, 900, 2880, 0.20, 0.014, 0], [0.448, 860, 2760, 0.14, 0.012, 0]] },
                // 4: Oak Shaker
                { lp: 3350, qB: 5.8, qE: 3.1, toss: [490, 1520, 0.088], sub: 184, ring: 540, taps: [[0.026, 610, 1840, 0.44, 0.022, 0], [0.058, 700, 2020, 0.42, 0.019, 0], [0.098, 560, 1680, 0.48, 0.023, 1], [0.148, 640, 1900, 0.44, 0.021, 0], [0.212, 520, 1560, 0.46, 0.024, 1], [0.284, 490, 1480, 0.40, 0.026, 1], [0.362, 530, 1580, 0.28, 0.024, 0], [0.428, 460, 1380, 0.18, 0.022, 1]] },
                // 5: Silk Runner
                { lp: 2050, qB: 2.5, qE: 2.0, toss: [720, 1580, 0.09], sub: 142, ring: 0, taps: [[0.036, 420, 1340, 0.34, 0.028, 0], [0.080, 460, 1480, 0.38, 0.025, 0], [0.130, 390, 1220, 0.36, 0.028, 0], [0.188, 440, 1380, 0.38, 0.026, 0], [0.256, 370, 1180, 0.32, 0.030, 1], [0.334, 345, 1100, 0.28, 0.032, 1], [0.418, 380, 1180, 0.18, 0.028, 0]] },
                // 6: Jade Tray
                { lp: 4700, qB: 7.2, qE: 4.4, toss: [940, 2150, 0.062], sub: 196, ring: 1560, taps: [[0.028, 920, 2860, 0.36, 0.020, 0], [0.070, 1080, 3140, 0.42, 0.018, 0], [0.116, 860, 2680, 0.38, 0.020, 0], [0.172, 1010, 2980, 0.40, 0.019, 0], [0.240, 820, 2540, 0.36, 0.022, 0], [0.318, 790, 2460, 0.30, 0.023, 0], [0.400, 890, 2720, 0.20, 0.020, 0]] },
                // 7: Slate Arena
                { lp: 3750, qB: 3.9, qE: 3.3, toss: [560, 1640, 0.074], sub: 176, ring: 1120, taps: [[0.024, 680, 2240, 0.42, 0.018, 0], [0.048, 760, 2480, 0.36, 0.016, 0], [0.088, 640, 2120, 0.46, 0.020, 1], [0.132, 720, 2360, 0.42, 0.019, 0], [0.190, 610, 1980, 0.44, 0.022, 1], [0.254, 650, 2080, 0.38, 0.021, 0], [0.326, 580, 1880, 0.32, 0.024, 1], [0.398, 600, 1940, 0.20, 0.020, 0]] },
                // 8: Copper Tin
                { lp: 3900, qB: 6.4, qE: 4.1, toss: [780, 1920, 0.082], sub: 156, ring: 1290, taps: [[0.028, 740, 2480, 0.44, 0.022, 0], [0.066, 860, 2740, 0.48, 0.020, 0], [0.110, 690, 2320, 0.44, 0.023, 1], [0.164, 810, 2600, 0.46, 0.022, 0], [0.228, 650, 2180, 0.42, 0.025, 1], [0.304, 610, 2040, 0.36, 0.026, 1], [0.384, 680, 2240, 0.24, 0.024, 0]] },
                // 9: Emerald Cloth
                { lp: 2450, qB: 3.1, qE: 2.3, toss: [460, 1120, 0.082], sub: 148, ring: 0, taps: [[0.032, 430, 1320, 0.42, 0.026, 0], [0.072, 490, 1480, 0.45, 0.024, 0], [0.120, 395, 1210, 0.43, 0.027, 1], [0.178, 455, 1360, 0.44, 0.025, 0], [0.248, 380, 1160, 0.40, 0.029, 1], [0.326, 355, 1090, 0.34, 0.032, 1], [0.408, 390, 1180, 0.22, 0.027, 0]] }
            ];
            const c = cfgs[clampStyle(style)];
            const bus = ctx.createBiquadFilter();
            bus.type = "lowpass";
            bus.frequency.setValueAtTime(c.lp, t);
            bus.Q.value = 0.72;
            bus.connect(fx);
            setTimeout(() => { try { bus.disconnect(); } catch { /* ignore */ } }, 850);

            const ws = ctx.createBufferSource(), wf = ctx.createBiquadFilter(), wg = ctx.createGain();
            ws.buffer = noise;
            wf.type = "bandpass";
            wf.frequency.setValueAtTime(c.toss[0], t);
            wf.frequency.exponentialRampToValueAtTime(c.toss[1], t + c.toss[2]);
            wf.Q.value = 1.35;
            wg.gain.setValueAtTime(0.0001, t);
            wg.gain.linearRampToValueAtTime(0.09, t + 0.018);
            wg.gain.exponentialRampToValueAtTime(0.0001, t + c.toss[2] + 0.018);
            ws.connect(wf); wf.connect(wg); wg.connect(bus);
            ws.onended = () => { try { ws.disconnect(); wf.disconnect(); wg.disconnect(); } catch { /* ignore */ } };
            ws.start(t, Math.random() * 0.1, c.toss[2] + 0.035);

            c.taps.forEach(([dt, bHz, eHz, vol, dur, useSub]) => {
                const tj = (Math.random() - 0.5) * 0.006;
                const bj = (Math.random() - 0.5) * 32;
                const ej = (Math.random() - 0.5) * 85;
                diceHit(bus, t + dt + tj, bHz + bj, eHz + ej, vol, dur, c.qB, c.qE, useSub ? c.sub : 0, c.ring);
            });
        }

        function fmPing(out: AudioNode, t: number, freq: number, ratio: number, depth: number, len: number, vol: number) {
            if (!ctx) return;
            const car = ctx.createOscillator(), mod = ctx.createOscillator(), mg = ctx.createGain(), g = ctx.createGain();
            car.type = "sine";
            mod.type = "sine";
            car.frequency.setValueAtTime(freq, t);
            mod.frequency.setValueAtTime(freq * ratio, t);
            mg.gain.setValueAtTime(depth, t);
            mg.gain.exponentialRampToValueAtTime(0.01, t + len * 0.72);
            g.gain.setValueAtTime(0.0001, t);
            g.gain.exponentialRampToValueAtTime(vol, t + 0.006);
            g.gain.exponentialRampToValueAtTime(0.0001, t + len);
            mod.connect(mg); mg.connect(car.frequency);
            car.connect(g); g.connect(out);
            car.onended = () => { try { mod.disconnect(); mg.disconnect(); car.disconnect(); g.disconnect(); } catch { /* ignore */ } };
            mod.start(t); car.start(t);
            mod.stop(t + len + 0.02); car.stop(t + len + 0.02);
        }

        function filteredNote(out: AudioNode, t: number, f: number, len: number, type: OscillatorType, vol: number, cutoff: number, slide?: number) {
            if (!ctx) return;
            const o = ctx.createOscillator(), fl = ctx.createBiquadFilter(), g = ctx.createGain();
            o.type = type;
            o.frequency.setValueAtTime(f, t);
            if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + len);
            fl.type = "lowpass";
            fl.frequency.setValueAtTime(cutoff, t);
            fl.frequency.exponentialRampToValueAtTime(Math.max(220, cutoff * 0.35), t + len);
            fl.Q.value = 1.6;
            g.gain.setValueAtTime(0.0001, t);
            g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
            g.gain.exponentialRampToValueAtTime(0.0001, t + len);
            o.connect(fl); fl.connect(g); g.connect(out);
            o.onended = () => { try { o.disconnect(); fl.disconnect(); g.disconnect(); } catch { /* ignore */ } };
            o.start(t); o.stop(t + len + 0.025);
        }

        const run = (t: number, notes: number[], gap: number, len: number, type: OscillatorType, vol: number) =>
            notes.forEach((n, i) => tone(fx!, t + i * gap, hz(n), len, type, vol));
        const runFM = (t: number, notes: number[], gap: number, len: number, ratio: number, depth: number, vol: number) =>
            notes.forEach((n, i) => fmPing(fx!, t + i * gap, hz(n), ratio, depth, len, vol));
        const runWarm = (t: number, notes: number[], gap: number, len: number, type: OscillatorType, vol: number, cutoff: number) =>
            notes.forEach((n, i) => filteredNote(fx!, t + i * gap, hz(n), len, type, vol, cutoff));

        const PRESET_SYNTHS: Record<string, (t: number, s: number) => void> = {
            dice: (t, s) => playDicePreset(t, s),
            step: (t, s) => {
                if (s === 0) { fmPing(fx!, t, 620, 2.1, 140, 0.055, 0.42); hit(fx!, t, 2200, 0.015, 0.22); }
                else if (s === 1) { filteredNote(fx!, t, 290, 0.058, "triangle", 0.56, 1100, 145); hit(fx!, t, 980, 0.022, 0.34); }
                else if (s === 2) { tone(fx!, t, 1540, 0.068, "sine", 0.36, 980); fmPing(fx!, t, 2310, 1.5, 90, 0.045, 0.16); }
                else if (s === 3) { hit(fx!, t, 2950, 0.018, 0.58); filteredNote(fx!, t, 1120, 0.026, "square", 0.2, 2600, 520); }
                else if (s === 4) { tone(fx!, t, 380, 0.075, "sine", 0.52, 920); tone(fx!, t + 0.02, 540, 0.04, "triangle", 0.22, 760); }
                else if (s === 5) { hit(fx!, t, 1950, 0.055, 0.24); filteredNote(fx!, t, 540, 0.065, "sine", 0.32, 1600, 740); }
                else if (s === 6) { fmPing(fx!, t, hz(86), 3.0, 120, 0.095, 0.34); }
                else if (s === 7) { tone(fx!, t, 560, 0.038, "triangle", 0.46, 320); tone(fx!, t + 0.024, 880, 0.035, "sine", 0.26, 620); }
                else if (s === 8) { filteredNote(fx!, t, 220, 0.12, "triangle", 0.48, 1200, 680); tone(fx!, t + 0.055, 590, 0.065, "sine", 0.22, 390); }
                else { hit(fx!, t, 1300, 0.032, 0.3); tone(fx!, t, 490, 0.04, "sine", 0.26, 380); }
            },
            out: (t, s) => {
                if (s === 0) { runFM(t, [62, 69, 74], 0.055, 0.2, 2, 120, 0.34); }
                else if (s === 1) { filteredNote(fx!, t, 240, 0.22, "sawtooth", 0.24, 1800, 960); run(t + 0.04, [67, 74, 79], 0.045, 0.14, "sine", 0.34); }
                else if (s === 2) { run(t, [64, 68, 71, 76, 80], 0.038, 0.24, "sine", 0.36); }
                else if (s === 3) { hit(fx!, t, 1100, 0.16, 0.3); runWarm(t, [69, 73, 76, 81], 0.048, 0.18, "triangle", 0.36, 2200); }
                else if (s === 4) { runFM(t, [60, 64, 67, 74], 0.058, 0.26, 1.5, 95, 0.32); }
                else if (s === 5) { runWarm(t, [62, 66, 69, 74], 0.055, 0.2, "sawtooth", 0.22, 2400); }
                else if (s === 6) { tone(fx!, t, 320, 0.18, "sine", 0.34, 1140); run(t + 0.03, [76, 83, 88], 0.04, 0.15, "sine", 0.32); }
                else if (s === 7) { runWarm(t, [60, 67, 72, 76], 0.046, 0.16, "triangle", 0.42, 2600); }
                else if (s === 8) { runWarm(t, [57, 64, 69, 76], 0.06, 0.24, "sawtooth", 0.2, 1650); }
                else { runFM(t, [74, 78, 81, 86], 0.044, 0.26, 2.5, 160, 0.26); }
            },
            safe: (t, s) => {
                if (s === 0) { runFM(t, [67, 74, 79], 0.05, 0.34, 2, 110, 0.32); }
                else if (s === 1) { fmPing(fx!, t, hz(88), 3, 210, 0.3, 0.34); fmPing(fx!, t + 0.06, hz(95), 2, 120, 0.26, 0.2); }
                else if (s === 2) { runWarm(t, [64, 71, 76], 0.07, 0.36, "triangle", 0.34, 1800); }
                else if (s === 3) { run(t, [76, 80, 83, 88], 0.04, 0.32, "sine", 0.3); }
                else if (s === 4) { runFM(t, [69, 73, 76, 81], 0.042, 0.28, 1.5, 90, 0.28); }
                else if (s === 5) { fmPing(fx!, t, hz(60), 2.71, 140, 0.56, 0.38); tone(fx!, t, hz(72), 0.42, "sine", 0.2); }
                else if (s === 6) { fmPing(fx!, t, hz(84), 3.5, 220, 0.36, 0.28); tone(fx!, t, hz(91), 0.28, "sine", 0.18); }
                else if (s === 7) { runWarm(t, [62, 69, 74, 78], 0.025, 0.42, "sine", 0.3, 1400); }
                else if (s === 8) { run(t, [74, 78, 81, 86], 0.055, 0.3, "triangle", 0.32); }
                else { runFM(t, [72, 76, 79, 84], 0.045, 0.34, 2, 150, 0.28); }
            },
            kill: (t, s) => {
                if (s === 0) { filteredNote(fx!, t, 280, 0.24, "sawtooth", 0.42, 1400, 56); hit(fx!, t, 360, 0.18, 0.85); }
                else if (s === 1) { hit(fx!, t, 4200, 0.14, 0.68); hit(fx!, t + 0.035, 2600, 0.16, 0.52); filteredNote(fx!, t, 1400, 0.16, "triangle", 0.28, 3800, 360); }
                else if (s === 2) { tone(fx!, t, 1180, 0.28, "sine", 0.44, 140); hit(fx!, t + 0.14, 260, 0.2, 0.78); }
                else if (s === 3) { tone(fx!, t, 150, 0.34, "sine", 0.86, 38); hit(fx!, t, 220, 0.24, 0.9); }
                else if (s === 4) { hit(fx!, t, 2400, 0.15, 0.6); filteredNote(fx!, t, 960, 0.18, "sawtooth", 0.26, 3200, 220); }
                else if (s === 5) { hit(fx!, t, 3200, 0.075, 0.82); tone(fx!, t, 780, 0.09, "square", 0.24, 160); }
                else if (s === 6) { fmPing(fx!, t, 220, 1.4, 240, 0.18, 0.5); hit(fx!, t + 0.04, 720, 0.12, 0.62); }
                else if (s === 7) { tone(fx!, t, 210, 0.14, "triangle", 0.76, 62); hit(fx!, t, 540, 0.12, 0.72); }
                else if (s === 8) { filteredNote(fx!, t, 1480, 0.14, "square", 0.28, 2800, 180); hit(fx!, t, 1800, 0.08, 0.48); }
                else { hit(fx!, t, 160, 0.36, 0.95); hit(fx!, t + 0.05, 980, 0.22, 0.58); filteredNote(fx!, t, 240, 0.32, "sawtooth", 0.26, 1200, 48); }
            },
            home: (t, s) => {
                if (s === 0) { runFM(t, [72, 76, 79, 84, 88], 0.06, 0.3, 2, 130, 0.3); }
                else if (s === 1) { run(t, [69, 73, 76, 81, 85, 88], 0.046, 0.28, "sine", 0.34); }
                else if (s === 2) { runWarm(t, [62, 66, 69, 74, 78], 0.072, 0.28, "sawtooth", 0.22, 2400); }
                else if (s === 3) { runFM(t, [84, 88, 91, 95, 96], 0.06, 0.26, 3, 180, 0.24); }
                else if (s === 4) { runFM(t, [74, 78, 81, 86], 0.048, 0.42, 2.5, 190, 0.28); }
                else if (s === 5) { runWarm(t, [64, 68, 71, 76, 80], 0.018, 0.48, "triangle", 0.32, 2200); }
                else if (s === 6) { run(t, [76, 78, 80, 83, 88], 0.055, 0.24, "sine", 0.36); }
                else if (s === 7) { runFM(t, [79, 83, 86, 91, 95], 0.042, 0.3, 2, 150, 0.26); }
                else if (s === 8) { run(t, [72, 76, 79, 84, 86, 88], 0.054, 0.16, "triangle", 0.42); }
                else { runWarm(t, [60, 64, 67, 72, 76, 79, 84], 0.052, 0.36, "sawtooth", 0.2, 2600); }
            },
            six: (t, s) => {
                if (s === 0) { runFM(t, [74, 78, 81, 86], 0.048, 0.24, 2, 150, 0.3); }
                else if (s === 1) { filteredNote(fx!, t, 320, 0.16, "sawtooth", 0.22, 2400, 1280); run(t + 0.03, [72, 79, 84], 0.045, 0.2, "triangle", 0.36); }
                else if (s === 2) { runFM(t, [69, 73, 76, 81], 0.052, 0.2, 1.5, 110, 0.34); }
                else if (s === 3) { runFM(t, [79, 86, 91, 95], 0.05, 0.3, 2.5, 170, 0.26); }
                else if (s === 4) { runWarm(t, [67, 74, 79, 84], 0.042, 0.15, "square", 0.22, 2800); }
                else if (s === 5) { runWarm(t, [62, 69, 74, 78], 0.038, 0.24, "sawtooth", 0.22, 2500); }
                else if (s === 6) { run(t, [84, 86, 88, 91, 96], 0.034, 0.2, "sine", 0.28); }
                else if (s === 7) { fmPing(fx!, t, hz(81), 2, 140, 0.2, 0.32); fmPing(fx!, t + 0.075, hz(93), 2, 180, 0.26, 0.3); }
                else if (s === 8) { run(t, [64, 71, 76, 83], 0.054, 0.26, "triangle", 0.38); }
                else { tone(fx!, t, 420, 0.12, "sine", 0.34, 1260); runWarm(t + 0.04, [74, 81, 86], 0.045, 0.18, "square", 0.18, 2600); }
            },
            turn: (t, s) => {
                if (s === 0) { runFM(t, [67, 71, 74], 0.062, 0.28, 1.5, 90, 0.36); }
                else if (s === 1) { run(t, [62, 67, 71], 0.06, 0.18, "triangle", 0.52); }
                else if (s === 2) { fmPing(fx!, t, hz(78), 2.76, 150, 0.36, 0.36); fmPing(fx!, t + 0.09, hz(85), 2, 95, 0.3, 0.24); }
                else if (s === 3) { run(t, [86, 93], 0.052, 0.22, "sine", 0.36); }
                else if (s === 4) { runWarm(t, [74, 76, 81], 0.075, 0.24, "sine", 0.44, 1900); }
                else if (s === 5) { fmPing(fx!, t, hz(57), 2.1, 80, 0.5, 0.36); }
                else if (s === 6) { run(t, [81, 86], 0.1, 0.1, "sine", 0.4); }
                else if (s === 7) { runFM(t, [71, 74, 78, 83], 0.042, 0.22, 3, 130, 0.26); }
                else if (s === 8) { run(t, [64, 68, 71], 0.056, 0.28, "triangle", 0.48); }
                else { filteredNote(fx!, t, 460, 0.05, "triangle", 0.52, 1600, 260); filteredNote(fx!, t + 0.075, 640, 0.06, "triangle", 0.56, 1900, 380); }
            },
            tick: (t, s) => {
                if (s === 0) { filteredNote(fx!, t, 520, 0.036, "triangle", 0.46, 1500, 260); hit(fx!, t, 1900, 0.014, 0.24); }
                else if (s === 1) { tone(fx!, t, 820, 0.052, "sine", 0.44, 540); hit(fx!, t, 2400, 0.018, 0.28); }
                else if (s === 2) { fmPing(fx!, t, 2450, 2, 120, 0.036, 0.24); }
                else if (s === 3) { tone(fx!, t, 145, 0.068, "sine", 0.62, 74); }
                else if (s === 4) { tone(fx!, t, 640, 0.046, "triangle", 0.46, 410); hit(fx!, t, 1600, 0.016, 0.28); }
                else if (s === 5) { hit(fx!, t, 5200, 0.012, 0.34); tone(fx!, t, 2100, 0.018, "sine", 0.22); }
                else if (s === 6) { tone(fx!, t, 240, 0.056, "triangle", 0.58, 150); }
                else if (s === 7) { hit(fx!, t, 2600, 0.02, 0.38); tone(fx!, t, 940, 0.028, "triangle", 0.32, 620); }
                else if (s === 8) { tone(fx!, t, 1020, 0.04, "sine", 0.28); }
                else { hit(fx!, t, 1180, 0.024, 0.4); tone(fx!, t, 420, 0.03, "sine", 0.24, 300); }
            },
            tickLast: (t, s) => {
                if (s === 0) { runWarm(t, [84, 88], 0.085, 0.075, "square", 0.2, 2600); }
                else if (s === 1) { tone(fx!, t, 128, 0.085, "sine", 0.84, 62); tone(fx!, t + 0.125, 112, 0.09, "sine", 0.68, 54); }
                else if (s === 2) { filteredNote(fx!, t, 980, 0.15, "sawtooth", 0.24, 2400, 1460); }
                else if (s === 3) { fmPing(fx!, t, 1580, 1.5, 160, 0.14, 0.34); }
                else if (s === 4) { fmPing(fx!, t, hz(76), 2.71, 220, 0.24, 0.42); }
                else if (s === 5) { tone(fx!, t, 680, 0.19, "triangle", 0.42, 1380); }
                else if (s === 6) { tone(fx!, t, 590, 0.04, "triangle", 0.56, 330); tone(fx!, t + 0.08, 760, 0.045, "triangle", 0.6, 420); }
                else if (s === 7) { runWarm(t, [82, 86], 0.075, 0.08, "sawtooth", 0.22, 2800); }
                else if (s === 8) { runWarm(t, [72, 77], 0.07, 0.12, "sawtooth", 0.22, 2000); }
                else { hit(fx!, t, 3100, 0.025, 0.5); fmPing(fx!, t, 1720, 2, 140, 0.08, 0.32); }
            },
            bad: (t, s) => {
                if (s === 0) { runWarm(t, [58, 53], 0.12, 0.22, "triangle", 0.46, 1200); }
                else if (s === 1) { filteredNote(fx!, t, 135, 0.32, "sawtooth", 0.34, 720, 112); }
                else if (s === 2) { tone(fx!, t, 165, 0.18, "sine", 0.68, 78); hit(fx!, t, 460, 0.08, 0.4); }
                else if (s === 3) { filteredNote(fx!, t, 290, 0.14, "sawtooth", 0.24, 1100, 240); filteredNote(fx!, t + 0.14, 235, 0.24, "sawtooth", 0.26, 950, 145); }
                else if (s === 4) { tone(fx!, t, 240, 0.09, "triangle", 0.58, 120); tone(fx!, t + 0.085, 190, 0.11, "triangle", 0.56, 92); }
                else if (s === 5) { hit(fx!, t, 920, 0.22, 0.36); tone(fx!, t, 380, 0.22, "sine", 0.26, 220); }
                else if (s === 6) { runWarm(t, [60, 56], 0.085, 0.09, "square", 0.2, 1600); }
                else if (s === 7) { filteredNote(fx!, t, 146, 0.26, "sawtooth", 0.28, 760, 118); }
                else if (s === 8) { tone(fx!, t, 310, 0.12, "triangle", 0.54, 130); }
                else { filteredNote(fx!, t, 260, 0.18, "sawtooth", 0.24, 920, 95); }
            },
            click: (t, s) => {
                if (s === 0) { tone(fx!, t, 680, 0.042, "triangle", 0.36, 360); }
                else if (s === 1) { tone(fx!, t, 540, 0.05, "sine", 0.4, 920); }
                else if (s === 2) { hit(fx!, t, 3400, 0.014, 0.52); filteredNote(fx!, t, 1180, 0.022, "square", 0.16, 2400, 580); }
                else if (s === 3) { fmPing(fx!, t, 2140, 2, 110, 0.044, 0.2); }
                else if (s === 4) { hit(fx!, t, 2900, 0.016, 0.5); tone(fx!, t, 760, 0.024, "triangle", 0.32, 340); }
                else if (s === 5) { tone(fx!, t, 270, 0.048, "sine", 0.4, 160); }
                else if (s === 6) { tone(fx!, t, 780, 0.032, "triangle", 0.36, 460); }
                else if (s === 7) { hit(fx!, t, 4100, 0.012, 0.44); tone(fx!, t, 1460, 0.022, "sine", 0.26, 920); }
                else if (s === 8) { filteredNote(fx!, t, 320, 0.05, "triangle", 0.48, 1200, 160); }
                else { hit(fx!, t, 1650, 0.026, 0.24); tone(fx!, t, 880, 0.026, "sine", 0.18, 680); }
            },
            msg: (t, s) => {
                if (s === 0) { runFM(t, [84, 91], 0.095, 0.28, 2, 110, 0.3); }
                else if (s === 1) { tone(fx!, t, 560, 0.075, "sine", 0.42, 1120); tone(fx!, t + 0.06, 780, 0.08, "sine", 0.32, 1260); }
                else if (s === 2) { run(t, [74, 81], 0.08, 0.24, "triangle", 0.42); }
                else if (s === 3) { runFM(t, [69, 76], 0.055, 0.18, 1.5, 95, 0.34); }
                else if (s === 4) { fmPing(fx!, t, hz(93), 3, 180, 0.24, 0.24); }
                else if (s === 5) { run(t, [76, 83], 0.068, 0.16, "triangle", 0.44); }
                else if (s === 6) { runFM(t, [81, 84, 88], 0.044, 0.2, 2.5, 130, 0.26); }
                else if (s === 7) { run(t, [91, 86], 0.095, 0.26, "sine", 0.28); }
                else if (s === 8) { tone(fx!, t, 1480, 0.06, "sine", 0.3, 2120); tone(fx!, t + 0.065, 1680, 0.06, "sine", 0.26, 2320); }
                else { run(t, [84, 77], 0.075, 0.2, "sine", 0.4); }
            },
            gift: (t, s) => {
                if (s === 0) { hit(fx!, t, 3200, 0.06, 0.4); runFM(t + 0.015, [79, 83, 86, 91], 0.046, 0.2, 2, 130, 0.28); }
                else if (s === 1) { runFM(t, [83, 87, 90], 0.065, 0.32, 2.5, 150, 0.26); }
                else if (s === 2) { tone(fx!, t, 460, 0.09, "sine", 0.4, 980); hit(fx!, t + 0.05, 4400, 0.09, 0.3); run(t + 0.06, [84, 91], 0.05, 0.22, "sine", 0.28); }
                else if (s === 3) { runFM(t, [88, 92, 95, 100], 0.036, 0.24, 3, 180, 0.22); }
                else if (s === 4) { run(t, [67, 71, 74, 79], 0.05, 0.16, "triangle", 0.44); }
                else if (s === 5) { run(t, [72, 76, 79, 84, 88], 0.04, 0.14, "sine", 0.36); }
                else if (s === 6) { runFM(t, [74, 78, 81, 86, 90], 0.04, 0.28, 1.5, 100, 0.26); }
                else if (s === 7) { runFM(t, [86, 90, 93], 0.058, 0.24, 2, 140, 0.28); }
                else if (s === 8) { run(t, [79, 86, 91, 95], 0.048, 0.26, "sine", 0.3); }
                else { hit(fx!, t, 4600, 0.2, 0.22); run(t, [74, 78, 81, 86, 90, 93], 0.034, 0.2, "sine", 0.26); }
            },
            coin: (t, s) => {
                if (s === 0) { fmPing(fx!, t, hz(86), 2.5, 170, 0.24, 0.3); fmPing(fx!, t + 0.06, hz(93), 2.5, 190, 0.28, 0.28); }
                else if (s === 1) { runWarm(t, [81, 86], 0.065, 0.26, "square", 0.18, 2800); }
                else if (s === 2) { runFM(t, [83, 87, 90], 0.052, 0.26, 2, 140, 0.28); }
                else if (s === 3) { hit(fx!, t, 3800, 0.03, 0.36); runFM(t + 0.015, [84, 91, 96], 0.04, 0.32, 3, 210, 0.24); }
                else if (s === 4) { runFM(t, [88, 93, 95, 100], 0.035, 0.2, 2.5, 150, 0.24); }
                else if (s === 5) { run(t, [79, 83, 86, 91, 98], 0.042, 0.24, "sine", 0.28); }
                else if (s === 6) { run(t, [84, 91], 0.052, 0.16, "triangle", 0.36); }
                else if (s === 7) { fmPing(fx!, t, hz(91), 3.2, 220, 0.3, 0.24); fmPing(fx!, t + 0.05, hz(98), 2.5, 190, 0.28, 0.22); }
                else if (s === 8) { fmPing(fx!, t, hz(78), 2.1, 140, 0.32, 0.3); }
                else { runFM(t, [76, 83, 88], 0.058, 0.32, 2, 150, 0.3); }
            },
            spin: (t, s) => {
                const count = s === 5 ? 26 : s === 3 ? 30 : 34;
                const base = [1240, 620, 1680, 760, 1920, 980, 2280, 920, 460, 1420][s];
                for (let i = 0, at = 0; i < count; i++, at += 0.042 + i * 0.0046) {
                    if (s === 3 || s === 8) hit(fx!, t + at, base + (i % 2) * 140, 0.015, 0.26);
                    else if (s === 4 || s === 6) fmPing(fx!, t + at, base + (i % 4) * 120, 2, 85, 0.028, 0.16);
                    else if (s === 2 || s === 7) filteredNote(fx!, t + at, base, 0.022, "square", 0.13, 2800);
                    else tone(fx!, t + at, base + (s === 9 ? (i % 3) * 90 : 0), 0.026, s === 0 ? "triangle" : "sine", 0.22);
                }
            },
            win: (t, s) => {
                if (s === 0) { runFM(t, [72, 76, 79, 84, 79, 84, 88], 0.11, 0.34, 2, 130, 0.3); }
                else if (s === 1) { run(t, [69, 73, 76, 81, 85, 88], 0.09, 0.26, "triangle", 0.42); }
                else if (s === 2) { run(t, [74, 78, 81, 85, 86, 90, 93], 0.08, 0.38, "sine", 0.32); }
                else if (s === 3) { runWarm(t, [60, 64, 67, 72, 67, 72, 76], 0.1, 0.26, "square", 0.18, 2800); }
                else if (s === 4) { runWarm(t, [62, 69, 74, 78, 81, 86], 0.105, 0.4, "sawtooth", 0.2, 2400); }
                else if (s === 5) { runFM(t, [76, 80, 83, 88, 92], 0.11, 0.46, 2.5, 190, 0.28); }
                else if (s === 6) { runWarm(t, [65, 69, 72, 77, 81], 0.115, 0.42, "triangle", 0.36, 2200); }
                else if (s === 7) { runFM(t, [79, 83, 86, 91, 95, 98], 0.088, 0.38, 2, 150, 0.26); }
                else if (s === 8) { run(t, [76, 80, 83, 88, 83, 88, 92], 0.095, 0.28, "sine", 0.34); }
                else { runWarm(t, [60, 64, 67, 72, 76, 79, 84, 88], 0.09, 0.42, "sawtooth", 0.18, 2600); }
            },
            lose: (t, s) => {
                if (s === 0) { runWarm(t, [64, 60, 57, 52], 0.2, 0.4, "triangle", 0.38, 1200); }
                else if (s === 1) { runWarm(t, [62, 60, 58, 55], 0.22, 0.44, "sawtooth", 0.18, 950); }
                else if (s === 2) { runWarm(t, [59, 57, 54, 50], 0.2, 0.38, "sawtooth", 0.16, 880); }
                else if (s === 3) { runFM(t, [71, 68, 64, 59], 0.22, 0.44, 2.5, 110, 0.26); }
                else if (s === 4) { runWarm(t, [67, 66, 65, 64], 0.18, 0.34, "square", 0.16, 1500); }
                else if (s === 5) { run(t, [67, 64, 60, 55], 0.22, 0.42, "triangle", 0.36); }
                else if (s === 6) { fmPing(fx!, t, hz(53), 2.1, 90, 0.68, 0.38); fmPing(fx!, t + 0.24, hz(48), 2.1, 70, 0.62, 0.34); }
                else if (s === 7) { run(t, [72, 69, 65, 60], 0.19, 0.36, "sine", 0.34); }
                else if (s === 8) { run(t, [60, 57, 53], 0.24, 0.5, "sine", 0.36); }
                else { runWarm(t, [58, 53, 46], 0.24, 0.46, "triangle", 0.38, 1050); }
            }
        };

        function runSound(name: string, styleOverride?: number) {
            if (!ctx) return;
            const fn = PRESET_SYNTHS[name];
            if (!fn) return;
            const st = styleOverride !== undefined ? clampStyle(styleOverride) : clampStyle(soundCustom.styles[name] || 0);
            fn(ctx.currentTime + .01, st);
        }

        function play(name: string, force?: boolean) {
            if (!on("sound") || soundCustom.disabled[name] || (document.hidden && !force)) return;
            if (!ctx) init();
            if (!ctx) return;
            applyGains();
            if (ctx.state === "running") {
                runSound(name);
            } else {
                ctx.resume().then(() => {
                    if (ctx && ctx.state === "running") runSound(name);
                }).catch(() => {});
            }
        }

        function preview(name: string, styleOverride?: number) {
            if (!ctx) init();
            if (!ctx || !fx) return;
            fx.gain.value = 1.5 * (soundCustom.sfxVol / 100);
            if (ctx.state === "running") {
                runSound(name, styleOverride);
            } else {
                ctx.resume().then(() => {
                    if (ctx && ctx.state === "running") runSound(name, styleOverride);
                }).catch(() => {});
            }
        }

        const MELODY = [
            81, 0, 81, 84, 0, 83, 81, 76, 77, 0, 77, 81, 0, 79, 77, 72,
            76, 0, 76, 79, 0, 77, 76, 72, 74, 0, 74, 79, 0, 81, 83, 0,
            88, 86, 84, 0, 81, 0, 84, 0, 84, 81, 77, 0, 81, 0, 84, 0,
            84, 83, 79, 0, 76, 0, 79, 0, 83, 0, 81, 79, 0, 74, 76, 79
        ];
        const CHORDS = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]];
        const BEAT = 60 / 128 / 2;

        function schedule() {
            if (!ctx || !bg || ctx.state !== "running") return;
            if (nextAt < ctx.currentTime - 0.1) nextAt = ctx.currentTime + 0.05;
            let scheduled = 0;
            while (nextAt < ctx.currentTime + .2 && scheduled++ < 8) {
                const i = step % MELODY.length, chord = CHORDS[Math.floor(i / 8) % 4];
                if (MELODY[i]) tone(bg, nextAt, hz(MELODY[i]), .2, "square", .16);
                tone(bg, nextAt, hz(chord[0] - (i % 2 ? 0 : 12)), .18, "triangle", .55);
                if (i % 2) chord.forEach(n => tone(bg!, nextAt, hz(n + 12), .1, "sine", .18));
                if (i % 2 === 0) tone(bg, nextAt, 130, .14, "sine", .9, 45);
                if (i % 4 === 2) hit(bg, nextAt, 1800, .09, .7);
                hit(bg, nextAt, 8000, .03, .18);
                step++;
                nextAt += BEAT;
            }
        }

        function sync() {
            if (!ctx || !bg) return;
            const want = on("music") && !document.hidden;
            if (want && !timer) {
                nextAt = ctx.currentTime + .05;
                timer = setInterval(schedule, 50);
            } else if (!want && timer) {
                clearInterval(timer);
                timer = null;
            }
            applyGains();
        }

        function unlock() {
            init();
            if (!ctx) return;
            if (ctx.state !== "running") ctx.resume();
            sync();
        }
        ["pointerdown", "touchend", "keydown"].forEach(e => document.addEventListener(e, unlock, true));
        document.addEventListener("visibilitychange", sync);
        document.addEventListener("click", (e: any) => {
            unlock();
            const b = e.target && e.target.closest ? e.target.closest("button") : null;
            if (b && !/^(g-dice|five-dice|btn-wheel)$/.test(b.id) && !b.classList.contains("cooldown") && !b.hasAttribute("data-sound-preview") && !b.hasAttribute("data-sound-copy")) play("click");
        }, true);

        return { play, sync, preview, applyGains };
    })();

    const BOT_COINS = 2350;
    const DEV: any = {
        uid: "",
        pid: "0000",
        signedIn: false,
        name: "Developer",
        avatar: "",
        photoURL: "",
        coins: BOT_COINS,
        gems: 10,
        data: {}
    };
    const devPic = () => {
        if (DEV.avatar && String(DEV.avatar).startsWith("data:")) return DEV.avatar;
        return "";
    };
    const devName = (n: number, total = 2) => {
        if (n === 1) {
            const custom = DEV.name && DEV.name !== "Developer" && DEV.name !== "Developer 1" ? DEV.name : "";
            return custom || (total <= 2 ? "Developer" : "Developer 1");
        }
        return `Developer ${n}`;
    };

    function readAllProfiles(): Record<string, any> {
        let map: Record<string, any> = {};
        try {
            const raw = localStorage.getItem(PROFILES_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                    map = parsed;
                }
            }
        } catch { /* ignore */ }
        // One-time migration from legacy single-slot local save
        try {
            const legacyRaw = localStorage.getItem(LEGACY_LOCAL_SAVE_KEY);
            if (legacyRaw) {
                const legacy = JSON.parse(legacyRaw);
                if (legacy && typeof legacy === "object" && legacy.user && typeof legacy.user === "object") {
                    const cname = normalizePlayerName(legacy.user.name) || "Player";
                    const key = cname.toLowerCase();
                    if (!map[key]) {
                        legacy.user.name = cname;
                        map[key] = legacy;
                        localStorage.setItem(PROFILES_KEY, JSON.stringify(map));
                    }
                    const legacyViewRaw = localStorage.getItem(LEGACY_VIEW_KEY);
                    if (legacyViewRaw && !localStorage.getItem(viewKeyFor(cname))) {
                        localStorage.setItem(viewKeyFor(cname), legacyViewRaw);
                    }
                    if (!localStorage.getItem(LAST_NAME_KEY)) {
                        localStorage.setItem(LAST_NAME_KEY, key);
                    }
                }
                localStorage.removeItem(LEGACY_LOCAL_SAVE_KEY);
                localStorage.removeItem(LEGACY_VIEW_KEY);
            }
        } catch { /* ignore */ }
        return map;
    }

    function writeAllProfiles(map: Record<string, any>) {
        try {
            localStorage.setItem(PROFILES_KEY, JSON.stringify(map));
        } catch (e) {
            console.warn("[local-save]", e);
        }
    }

    function readProfileSave(nameOrKey: string): any {
        const key = nameKeyOf(nameOrKey);
        if (!key) return null;
        const map = readAllProfiles();
        const entry = map[key];
        if (entry && typeof entry === "object" && entry.user) return entry;

        // Fall back to matching historical names for accounts that were renamed
        let bestEntry: any = null;
        let bestScore = -1;
        for (const candidate of Object.values(map)) {
            if (!candidate || typeof candidate !== "object" || !candidate.user) continue;
            const hist = sanitizeNameHistory(candidate.user.nameHistory);
            let matchedAt = -1;
            for (const h of hist) {
                if (nameKeyOf(h.name) === key && h.at > matchedAt) {
                    matchedAt = h.at;
                }
            }
            if (matchedAt >= 0) {
                const score = matchedAt || Number(candidate.updatedAt) || 0;
                if (!bestEntry || score > bestScore) {
                    bestEntry = candidate;
                    bestScore = score;
                }
            }
        }
        return bestEntry;
    }

    function migrateLocalProfileKey(oldKeyRaw: string, newKeyRaw: string, uid?: string) {
        const oldKey = nameKeyOf(oldKeyRaw);
        const newKey = nameKeyOf(newKeyRaw);
        if (!newKey) return;
        const map = readAllProfiles();
        let dirty = false;
        let carried = oldKey && map[oldKey] ? map[oldKey] : null;
        if (oldKey && oldKey !== newKey && map[oldKey]) {
            delete map[oldKey];
            dirty = true;
        }
        if (uid) {
            for (const [k, entry] of Object.entries(map)) {
                if (k !== newKey && entry && entry.uid === uid) {
                    if (!carried) carried = entry;
                    delete map[k];
                    dirty = true;
                }
            }
        }
        if (carried && !map[newKey]) {
            carried.user = carried.user ? { ...carried.user, name: normalizePlayerName(newKeyRaw) || carried.user.name } : carried.user;
            map[newKey] = carried;
            dirty = true;
        }
        if (dirty) writeAllProfiles(map);
        if (oldKey && oldKey !== newKey) {
            try {
                const oldView = localStorage.getItem(viewKeyFor(oldKey));
                if (oldView) {
                    localStorage.setItem(viewKeyFor(newKey), oldView);
                    localStorage.removeItem(viewKeyFor(oldKey));
                }
            } catch { /* ignore */ }
        }
        try {
            localStorage.setItem(LAST_NAME_KEY, newKey);
        } catch { /* ignore */ }
    }

    function readLastProfileSave(): any {
        try {
            const map = readAllProfiles();
            const lastPid = localStorage.getItem(LAST_PID_KEY) || "";
            if (lastPid && map[`pid:${lastPid}`]?.user) {
                return map[`pid:${lastPid}`];
            }
            const lastKey = localStorage.getItem(LAST_NAME_KEY) || "";
            if (lastKey) {
                const found = readProfileSave(lastKey);
                if (found) return found;
            }
            for (const entry of Object.values(map)) {
                if (entry && typeof entry === "object" && entry.user) return entry;
            }
        } catch { /* ignore */ }
        return null;
    }

    let lastLocalSaveSig = "";
    let localSaveTimer: any = null;
    function writeLocalSave(force = false) {
        if (!user || !me) return;
        if (!force) {
            if (localSaveTimer) return;
            localSaveTimer = setTimeout(() => {
                localSaveTimer = null;
                flushLocalSave(false);
            }, 600);
            return;
        }
        if (localSaveTimer) { clearTimeout(localSaveTimer); localSaveTimer = null; }
        flushLocalSave(true);
    }
    function flushLocalSave(force = false) {
        if (!user || !me) return;
        const cleanName = normalizePlayerName(me.name || user.name) || "Player";
        const pidStr = /^\d{4}$/.test(String(me.pid || user.pid || "")) ? String(me.pid || user.pid) : "";
        const key = pidStr ? `pid:${pidStr}` : cleanName.toLowerCase();
        const sig = force ? "" : JSON.stringify({
            uid: user.uid,
            name: cleanName,
            coins: me.coins,
            gems: me.gems,
            spins: me.spins,
            xp: me.xp,
            won: me.won,
            lost: me.lost,
            streak: me.streak,
            captured: me.captured,
            killed: me.killed,
            rating: me.rating,
            avatar: me.avatar,
            photoURL: me.photoURL,
            bonusDay: me.bonusDay,
            bonusAt: me.bonusAt,
            spinAt: me.spinAt,
            spinPending: me.spinPending,
            goals: me.goals,
            nhLen: Array.isArray(me.nameHistory) ? me.nameHistory.length : 0,
            ghLen: Array.isArray(me.gameHistory) ? me.gameHistory.length : 0,
            ghLast: Array.isArray(me.gameHistory) && me.gameHistory.length ? me.gameHistory[0]?.id : "",
            frLen: Array.isArray(myFriends) ? myFriends.length : 0,
            dev: DEV && DEV.data ? DEV.data.coins : null,
            music: !!settings.music,
            sound: !!settings.sound
        });
        if (!force && sig === lastLocalSaveSig) return;
        try {
            const map = readAllProfiles();
            let existingHist: NameHistoryEntry[] = [];
            for (const [k, entry] of Object.entries(map)) {
                if (k !== key && entry && entry.uid === user.uid) {
                    existingHist = mergeNameHistory(existingHist, entry.user?.nameHistory);
                    delete map[k];
                }
            }
            const mergedHist = mergeNameHistory(existingHist, me.nameHistory);
            const mergedGames = sanitizeGameHistory(me.gameHistory);
            me.nameHistory = mergedHist;
            me.gameHistory = mergedGames;
            map[key] = {
                uid: user.uid,
                user: { ...me, name: cleanName, nameHistory: mergedHist, gameHistory: mergedGames },
                friends: Array.isArray(myFriends) ? myFriends.slice() : [],
                developer: DEV && DEV.data ? { ...DEV.data } : null,
                settings: { music: !!settings.music, sound: !!settings.sound },
                updatedAt: Date.now()
            };
            writeAllProfiles(map);
            if (pidStr) localStorage.setItem(LAST_PID_KEY, pidStr);
            localStorage.setItem(LAST_NAME_KEY, cleanName.toLowerCase());
            lastLocalSaveSig = sig || JSON.stringify({
                uid: user.uid,
                name: cleanName,
                coins: me.coins,
                gems: me.gems,
                spins: me.spins,
                xp: me.xp,
                won: me.won,
                lost: me.lost,
                streak: me.streak,
                captured: me.captured,
                killed: me.killed,
                rating: me.rating,
                avatar: me.avatar,
                photoURL: me.photoURL,
                bonusDay: me.bonusDay,
                bonusAt: me.bonusAt,
                spinAt: me.spinAt,
                spinPending: me.spinPending,
                goals: me.goals,
                nhLen: mergedHist.length,
                ghLen: mergedGames.length,
                ghLast: mergedGames.length ? mergedGames[0]?.id : "",
                frLen: Array.isArray(myFriends) ? myFriends.length : 0,
                dev: DEV && DEV.data ? DEV.data.coins : null,
                music: !!settings.music,
                sound: !!settings.sound
            });
        } catch (e) {
            console.warn("[local-save]", e);
        }
    }

    function removeLocalProfile(nameKey: string) {
        const key = nameKeyOf(nameKey);
        if (!key) return;
        const map = readAllProfiles();
        delete map[key];
        writeAllProfiles(map);
        try {
            localStorage.removeItem(viewKeyFor(key));
            if (localStorage.getItem(LAST_NAME_KEY) === key) {
                localStorage.removeItem(LAST_NAME_KEY);
            }
        } catch { /* ignore */ }
    }


    function applyDeveloperPayload(d: any) {
        if (!d) return;
        Object.assign(DEV, {
            uid: d.uid || "",
            pid: d.pid || "0000",
            signedIn: !!d.signedIn,
            name: d.name || "Developer",
            avatar: d.avatar || "",
            photoURL: d.photoURL || "",
            coins: Number(d.coins) || 0,
            gems: Number(d.gems) || 0,
            data: d
        });
        refreshLiveDeveloperCards();
        if (user && me) writeLocalSave();
    }

    function resetDeveloper() {
        Object.assign(DEV, {
            uid: "",
            pid: "0000",
            signedIn: false,
            name: "Developer",
            avatar: "",
            photoURL: "",
            coins: BOT_COINS,
            gems: 10,
            data: {}
        });
    }

    async function apiFetch(path: string, init: RequestInit = {}, retried401 = false, timeoutMs = 0): Promise<any> {
        const headers = new Headers(init.headers || {});
        if (init.body && !headers.has("Content-Type")) {
            headers.set("Content-Type", "application/json");
        }
        if (sessionToken) {
            headers.set("Authorization", `Bearer ${sessionToken}`);
        }
        const ctrl = timeoutMs > 0 && typeof AbortController !== "undefined" ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
        let res: Response;
        try {
            res = await fetch(path, { ...init, headers, credentials: "include", ...(ctrl ? { signal: ctrl.signal } : {}) });
        } finally {
            if (timer) clearTimeout(timer);
        }
        const text = await res.text();
        let data: any = {};
        if (text) {
            try { data = JSON.parse(text); } catch { data = { error: text }; }
        }
        if (!res.ok) {
            if (res.status === 401 && user && !path.startsWith("/api/auth/")) {
                const signedOut = (() => {
                    try { return localStorage.getItem(SIGNED_OUT_KEY) === "1"; } catch { return false; }
                })();
                setSessionToken("");
                if (!signedOut && !retried401) {
                    const resumed = await ensureServerSession();
                    if (resumed) {
                        return apiFetch(path, init, true);
                    }
                }
                const saved = !signedOut ? readLastProfileSave() : null;
                if (saved && saved.uid && saved.user) {
                    offlineMode = true;
                    localAuthoritative = true;
                    if (!me) pendingLocalRestore = saved;
                    else paintProfile();
                    const msg = path.startsWith("/api/rooms")
                        ? "Reconnecting your session. Please try again."
                        : (data.error || "Reconnecting your Player ID. Please try again.");
                    const err: any = new Error(msg);
                    err.status = res.status;
                    err.data = data;
                    err.offlineFallback = true;
                    throw err;
                }
                onAuth(null);
            }
            const err: any = new Error(data.error || `Request failed (${res.status})`);
            err.status = res.status;
            err.data = data;
            throw err;
        }
        return data;
    }

    function applySelfUser(uData: any) {
        if (!uData) return;
        const normalized = {
            ...uData,
            nameHistory: sanitizeNameHistory(uData.nameHistory),
            gameHistory: mergeGameHistory(me?.gameHistory, uData.gameHistory)
        };
        if (normalized.freeAt != null && (Number(normalized.bonusDay) || 0) < 2 && Number(normalized.spins) === 1) {
            normalized.spins = 0;
        }
        me = normalized;
        if (normalized.goals) checkGoalCompletionPopups(normalized.goals, !goalsSeeded);
        if (user && normalized.name) {
            const prevKey = nameKeyOf(user.name);
            const nextKey = nameKeyOf(normalized.name);
            user.name = normalized.name;
            if (prevKey && nextKey && prevKey !== nextKey) {
                migrateLocalProfileKey(prevKey, normalized.name, user.uid);
            }
        }
        if (user && normalized.pid) {
            user.pid = normalized.pid;
        }
        if (!settingsSyncPending && normalized.settings && typeof normalized.settings === "object") {
            applySettingsObj(normalized.settings);
        }
        if (isPlayingNow()) {
            dirtyOffscreenPaint = true;
            refreshLiveRoomCards();
            writeLocalSave();
        } else {
            dirtyOffscreenPaint = false;
            paintProfile();
            paintBonus();
            paintGoals();
            paintSpin();
            paintFriends();
            if (!$("popup-invite").classList.contains("hidden")) paintInvite();
            if ($("popup-history") && !$("popup-history").classList.contains("hidden")) paintHistory();
            refreshLiveRoomCards();
            writeLocalSave();
        }
    }

    const LiveSync = (() => {
        let ws: WebSocket | null = null;
        let retryTimer: any = null;
        let retryMs = 1000;
        let activeUid = "";
        const pendingMoves = new Map<string, { resolve: (v: any) => void; timer: any }>();
        const pendingTeam = new Map<string, { resolve: (v: any) => void; timer: any }>();
        const pendingColor = new Map<string, { resolve: (v: any) => void; timer: any }>();
        const pendingChat = new Map<string, { resolve: (v: any) => void; timer: any }[]>();

        function clearRetry() {
            if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        }

        function flushPendingMap(map: Map<string, { resolve: (v: any) => void; timer: any }>) {
            map.forEach((p, k) => {
                clearTimeout(p.timer);
                map.delete(k);
                p.resolve(null);
            });
        }

        function flushPendingMoves() {
            flushPendingMap(pendingMoves);
            flushPendingMap(pendingTeam);
            flushPendingMap(pendingColor);
            pendingChat.forEach((list, k) => {
                list.forEach(p => {
                    clearTimeout(p.timer);
                    p.resolve(null);
                });
                pendingChat.delete(k);
            });
        }

        function send(msg: any): boolean {
            if (ws && ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify(msg));
                return true;
            }
            return false;
        }

        async function openSocket() {
            clearRetry();
            if (!user) return;
            const uid = user.uid;
            activeUid = uid;
            const proto = location.protocol === "https:" ? "wss:" : "ws:";
            const sock = new WebSocket(`${proto}//${location.host}/ws`);
            ws = sock;

            sock.onopen = () => {
                if (ws !== sock || !user || user.uid !== uid) {
                    sock.close();
                    return;
                }
                retryMs = 1000;
                try {
                    if (sessionToken) send({ type: "auth", token: sessionToken });
                    if (Net.on && Net.code) {
                        const isActive = !document.hidden;
                        send({ type: "room:watch", code: Net.code, active: isActive });
                        send({ type: "room:presence", code: Net.code, active: isActive });
                        Net.sync().catch(() => {});
                    }
                } catch {
                    sock.close();
                }
            };

            sock.onmessage = (ev) => {
                if (ws !== sock || !user || user.uid !== uid) return;
                let msg: any = null;
                try { msg = JSON.parse(String(ev.data)); } catch { return; }
                if (!msg || !msg.type) return;
                if (msg.type === "auth:ok") {
                    if (msg.developer) applyDeveloperPayload(msg.developer);
                    if (Array.isArray(msg.friends)) {
                        myFriends = msg.friends;
                        if (isPlayingNow()) dirtyOffscreenPaint = true;
                        else paintFriends();
                    }
                    if (msg.user) applySelfUser(msg.user);
                    if (Net.on && Net.code) {
                        const isActive = !document.hidden;
                        send({ type: "room:watch", code: Net.code, active: isActive });
                    }
                } else if (msg.type === "user:update") {
                    if (Array.isArray(msg.friends)) { myFriends = msg.friends; }
                    if (msg.user) applySelfUser(msg.user);
                } else if (msg.type === "friends:update") {
                    if (Array.isArray(msg.friends)) {
                        myFriends = msg.friends;
                        if (isPlayingNow()) dirtyOffscreenPaint = true;
                        else paintFriends();
                    }
                } else if (msg.type === "dev:update") {
                    if (msg.developer) applyDeveloperPayload(msg.developer);
                } else if (msg.type === "room:move") {
                    Net.applyMove(msg);
                } else if (msg.type === "room:move:ack") {
                    const key = `${msg.code}:${msg.round}:${msg.seq}`;
                    const pend = pendingMoves.get(key);
                    if (pend) {
                        clearTimeout(pend.timer);
                        pendingMoves.delete(key);
                        pend.resolve(msg);
                    }
                } else if (msg.type === "room:presence") {
                    Net.applyPresence(msg);
                } else if (msg.type === "room:chat") {
                    Net.applyChat(msg);
                } else if (msg.type === "room:team:ack") {
                    const key = String(msg.code || "");
                    const pend = pendingTeam.get(key);
                    if (pend) {
                        clearTimeout(pend.timer);
                        pendingTeam.delete(key);
                        pend.resolve(msg);
                    }
                } else if (msg.type === "room:color:ack") {
                    const key = String(msg.code || "");
                    const pend = pendingColor.get(key);
                    if (pend) {
                        clearTimeout(pend.timer);
                        pendingColor.delete(key);
                        pend.resolve(msg);
                    }
                } else if (msg.type === "room:chat:ack") {
                    const key = String(msg.code || "");
                    const list = pendingChat.get(key);
                    if (list && list.length) {
                        const pend = list.shift()!;
                        if (!list.length) pendingChat.delete(key);
                        clearTimeout(pend.timer);
                        pend.resolve(msg);
                    }
                } else if (msg.type === "room:update") {
                    if (msg.room) Net.applyRoom(msg.room);
                } else if (msg.type === "invite:dirty") {
                    if (!$("popup-invite").classList.contains("hidden")) paintInvite();
                } else if (msg.type === "toast" && msg.text) {
                    toast(String(msg.text));
                    SFX.play("coin");
                }
            };

            sock.onclose = () => {
                if (ws === sock) ws = null;
                flushPendingMoves();
                if (user && user.uid === activeUid) {
                    retryTimer = setTimeout(() => {
                        retryMs = Math.min(5000, Math.round(retryMs * 1.5));
                        openSocket();
                    }, retryMs);
                }
            };
        }

        return {
            connect() {
                if (!user) return;
                this.disconnect();
                activeUid = user.uid;
                openSocket();
            },
            disconnect() {
                activeUid = "";
                clearRetry();
                flushPendingMoves();
                if (ws) {
                    const old = ws;
                    ws = null;
                    try { old.close(); } catch { /* ignore */ }
                }
            },
            isOpen() {
                return Boolean(ws && ws.readyState === WebSocket.OPEN);
            },
            watchRoom(code: string, active = !document.hidden) {
                send({ type: "room:watch", code, active });
            },
            unwatchRoom() {
                send({ type: "room:unwatch" });
            },
            sendPresence(code: string, active: boolean) {
                if (!code) return;
                send({ type: "room:presence", code, active });
            },
            sendMove(code: string, round: number, seq: number, val: number, opts?: { auto?: boolean; targetUid?: string }, timeoutMs = 900): Promise<any> {
                if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.resolve(null);
                const key = `${code}:${round}:${seq}`;
                const prev = pendingMoves.get(key);
                if (prev) {
                    clearTimeout(prev.timer);
                    pendingMoves.delete(key);
                    prev.resolve(null);
                }
                return new Promise(resolve => {
                    const timer = setTimeout(() => {
                        pendingMoves.delete(key);
                        resolve(null);
                    }, timeoutMs);
                    pendingMoves.set(key, { resolve, timer });
                    const sent = send({
                        type: "room:move",
                        code,
                        round,
                        seq,
                        val,
                        auto: Boolean(opts?.auto),
                        targetUid: opts?.targetUid || undefined
                    });
                    if (!sent) {
                        clearTimeout(timer);
                        pendingMoves.delete(key);
                        resolve(null);
                    }
                });
            },
            sendTeam(code: string, team: number, timeoutMs = 1200): Promise<any> {
                if (!ws || ws.readyState !== WebSocket.OPEN || !code) return Promise.resolve(null);
                const prev = pendingTeam.get(code);
                if (prev) {
                    clearTimeout(prev.timer);
                    pendingTeam.delete(code);
                    prev.resolve(null);
                }
                return new Promise(resolve => {
                    const timer = setTimeout(() => {
                        pendingTeam.delete(code);
                        resolve(null);
                    }, timeoutMs);
                    pendingTeam.set(code, { resolve, timer });
                    const sent = send({ type: "room:team", code, team });
                    if (!sent) {
                        clearTimeout(timer);
                        pendingTeam.delete(code);
                        resolve(null);
                    }
                });
            },
            sendColor(code: string, color: number, timeoutMs = 1200): Promise<any> {
                if (!ws || ws.readyState !== WebSocket.OPEN || !code) return Promise.resolve(null);
                const prev = pendingColor.get(code);
                if (prev) {
                    clearTimeout(prev.timer);
                    pendingColor.delete(code);
                    prev.resolve(null);
                }
                return new Promise(resolve => {
                    const timer = setTimeout(() => {
                        pendingColor.delete(code);
                        resolve(null);
                    }, timeoutMs);
                    pendingColor.set(code, { resolve, timer });
                    const sent = send({ type: "room:color", code, color });
                    if (!sent) {
                        clearTimeout(timer);
                        pendingColor.delete(code);
                        resolve(null);
                    }
                });
            },
            sendChat(code: string, text: string, extra?: any, timeoutMs = 1200): Promise<any> {
                if (!ws || ws.readyState !== WebSocket.OPEN || !code) return Promise.resolve(null);
                return new Promise(resolve => {
                    const entry: { resolve: (v: any) => void; timer: any } = { resolve, timer: null };
                    entry.timer = setTimeout(() => {
                        const list = pendingChat.get(code);
                        if (list) {
                            const idx = list.indexOf(entry);
                            if (idx >= 0) list.splice(idx, 1);
                            if (!list.length) pendingChat.delete(code);
                        }
                        resolve(null);
                    }, timeoutMs);
                    const list = pendingChat.get(code) || [];
                    list.push(entry);
                    pendingChat.set(code, list);
                    const sent = send({
                        type: "room:chat",
                        code,
                        text,
                        gift: Boolean(extra?.gift),
                        to: typeof extra?.to === "string" ? extra.to : undefined
                    });
                    if (!sent) {
                        clearTimeout(entry.timer);
                        const cur = pendingChat.get(code);
                        if (cur) {
                            const idx = cur.indexOf(entry);
                            if (idx >= 0) cur.splice(idx, 1);
                            if (!cur.length) pendingChat.delete(code);
                        }
                        resolve(null);
                    }
                });
            }
        };
    })();

    let liveDevRefreshFn: (() => void) | null = null;
    function refreshLiveDeveloperCards() {
        if (liveDevRefreshFn) liveDevRefreshFn();
    }
    let liveRoomRefreshFn: (() => void) | null = null;
    function refreshLiveRoomCards() {
        if (liveRoomRefreshFn) liveRoomRefreshFn();
    }

    function toMillis(v: any): number {
        if (!v) return 0;
        if (typeof v === "number") return v;
        if (typeof v.toMillis === "function") return v.toMillis();
        return 0;
    }

    let REWARDS: { type: "coins" | "gems" | "spins"; amount: number }[] = [
        { type: "coins", amount: 1000 },
        { type: "spins", amount: 2 },
        { type: "gems", amount: 500 },
        { type: "coins", amount: 2000 },
        { type: "gems", amount: 800 },
        { type: "coins", amount: 3000 },
        { type: "coins", amount: 5000 }
    ];
    const IST = 330 * 60000, DAY = 86400000;

    const $ = (id: string): any => document.getElementById(id);
    const show = (id: string, on: boolean) => {
        const el = $(id);
        if (el) el.classList.toggle("hidden", !on);
    };
    let busyCount = 0;
    function showBusy(text = "Loading...") {
        busyCount++;
        const el = $("busy-overlay");
        const txt = $("busy-text");
        if (txt) txt.textContent = text;
        if (el) el.classList.remove("hidden");
    }
    function hideBusy(force = false) {
        busyCount = force ? 0 : Math.max(0, busyCount - 1);
        if (busyCount === 0) {
            const el = $("busy-overlay");
            if (el) el.classList.add("hidden");
        }
    }
    function setBtnBusy(btn: any, busy: boolean, label?: string) {
        if (!btn) return;
        if (busy) {
            if (!btn.classList.contains("is-busy")) {
                btn.dataset.origHtml = btn.innerHTML;
            }
            btn.classList.add("is-busy");
            btn.disabled = true;
            btn.setAttribute("aria-busy", "true");
            btn.innerHTML = label !== undefined
                ? `<span class="btn-spin" aria-hidden="true"></span><span>${esc(label)}</span>`
                : `<span class="btn-spin" aria-hidden="true"></span>`;
        } else {
            btn.classList.remove("is-busy");
            btn.disabled = false;
            btn.removeAttribute("aria-busy");
            if (btn.dataset.origHtml !== undefined) {
                btn.innerHTML = btn.dataset.origHtml;
                delete btn.dataset.origHtml;
            }
        }
    }
    let dirtyOffscreenPaint = false;
    function isPlayingNow(): boolean {
        const g = $("screen-game"), f = $("screen-five");
        return Boolean((g && !g.classList.contains("hidden")) || (f && !f.classList.contains("hidden")));
    }
    function flushOffscreenPaints() {
        if (!dirtyOffscreenPaint) return;
        dirtyOffscreenPaint = false;
        paintProfile();
        paintBonus();
        paintGoals();
        paintSpin();
        paintFriends();
        if (!$("popup-invite").classList.contains("hidden")) paintInvite();
        if ($("popup-history") && !$("popup-history").classList.contains("hidden")) paintHistory();
    }
    const esc = (t: any) => String(t).replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";");
    const icHtml = (id: string, cls = "ic") => `<svg class="${cls}" aria-hidden="true"><use href="#${id}"/></svg>`;
    function svgUse(id: string, cls = "ic"): SVGSVGElement {
        const ns = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(ns, "svg");
        svg.setAttribute("class", cls);
        svg.setAttribute("aria-hidden", "true");
        const use = document.createElementNS(ns, "use");
        use.setAttribute("href", `#${id}`);
        svg.appendChild(use);
        return svg;
    }

    const DICE_GLYPH_MAP: Record<string, number> = {
        "⚀": 1, "⚁": 2, "⚂": 3, "⚃": 4, "⚄": 5, "⚅": 6
    };
    const DICE_GLYPHS = ["⚀", "⚁", "⚂", "⚃", "⚄", "⚅"];
    function appendRichChatText(target: Element, text: string, iconCls = "ic chat-dice-msg-ic") {
        const str = String(text || "");
        let buf = "";
        for (const ch of str) {
            const n = DICE_GLYPH_MAP[ch];
            if (n) {
                if (buf) { target.appendChild(document.createTextNode(buf)); buf = ""; }
                const wrap = document.createElement("span");
                wrap.className = "chat-dice-pop";
                wrap.setAttribute("aria-label", `Dice ${n}`);
                wrap.appendChild(svgUse(`dice-face-${n}`, iconCls));
                target.appendChild(wrap);
            } else {
                buf += ch;
            }
        }
        if (buf) target.appendChild(document.createTextNode(buf));
    }

    const GIFT_FX: Record<string, any> = {
        "🌹": { sym: "gf-rose", label: "Rose", burst: "gf-rose", mode: "fall", n: 9 },
        "😘": { sym: "gf-heart", label: "Heart", burst: "gf-heart", mode: "rise", n: 8 },
        "👄": { sym: "gf-kiss", label: "Kiss", burst: "gf-kiss", mode: "rise", n: 7 },
        "🔥": { sym: "gf-fire", label: "Fire", burst: "gf-fire", mode: "rise", n: 8 },
        "🎉": { sym: "gf-party", label: "Party", burst: "ic-party", mode: "burst", n: 12 },
        "😭": { sym: "gf-cry", label: "Cry", burst: "gf-cry", mode: "fall", n: 8 },
        "😠": { sym: "gf-angry", label: "Angry", burst: "ic-burst", mode: "burst", n: 6, shake: true },
        "🥿": { sym: "gf-slipper", label: "Slipper", burst: "ic-burst", mode: "burst", n: 6, spin: 3, shake: true },
        "🎲": { sym: "gf-dice", label: "Lucky Dice", burst: "ic-star", mode: "burst", n: 9, spin: 4 },
        "💪": { sym: "gf-flex", label: "Power", burst: "ic-burst", mode: "burst", n: 6, pump: true },
        "👍": { sym: "gf-thumb", label: "Thumbs Up", burst: "ic-star", mode: "burst", n: 7, pump: true },
        "👏": { sym: "gf-clap", label: "Clap", burst: "ic-star", mode: "burst", n: 9, pump: true },
        "😂": { sym: "gf-laugh", label: "Laugh", burst: "gf-laugh", mode: "rise", n: 6, shake: true },
        "😎": { sym: "gf-cool", label: "Cool", burst: "ic-star", mode: "burst", n: 8, pump: true },
        "💔": { sym: "gf-broken", label: "Heartbreak", burst: "gf-broken", mode: "fall", n: 5, shake: true },
        "🤝": { sym: "gf-handshake", label: "Handshake", burst: "ic-star", mode: "burst", n: 8, pump: true },
        "⚀": { sym: "dice-face-1", label: "Dice 1", burst: "ic-star", mode: "burst", n: 6, spin: 2 },
        "⚁": { sym: "dice-face-2", label: "Dice 2", burst: "ic-star", mode: "burst", n: 6, spin: 2 },
        "⚂": { sym: "dice-face-3", label: "Dice 3", burst: "ic-star", mode: "burst", n: 6, spin: 2 },
        "⚃": { sym: "dice-face-4", label: "Dice 4", burst: "ic-star", mode: "burst", n: 6, spin: 2 },
        "⚄": { sym: "dice-face-5", label: "Dice 5", burst: "ic-star", mode: "burst", n: 6, spin: 2 },
        "⚅": { sym: "dice-face-6", label: "Dice 6", burst: "ic-star", mode: "burst", n: 6, spin: 2 }
    };
    const giftMeta = (key: string) => GIFT_FX[key] || { sym: "ic-gift", label: "Gift", burst: "ic-star", mode: "burst", n: 8 };

    let giftFxLayer: HTMLDivElement | null = null;
    let activeGiftFlights = 0;
    const activeGiftNodes: HTMLElement[] = [];
    const MAX_GIFT_NODES = 24;
    let lastGiftSfxAt = 0;
    let lastGiftToastAt = 0;

    function getGiftFxLayer(): HTMLDivElement {
        if (giftFxLayer && giftFxLayer.isConnected) return giftFxLayer;
        const layer = document.createElement("div");
        layer.id = "gift-fx-layer";
        layer.setAttribute("aria-hidden", "true");
        document.body.appendChild(layer);
        giftFxLayer = layer;
        return layer;
    }

    function removeGiftNode(el: HTMLElement) {
        const idx = activeGiftNodes.indexOf(el);
        if (idx >= 0) activeGiftNodes.splice(idx, 1);
        if ((el as any).__gfTimer) { clearTimeout((el as any).__gfTimer); (el as any).__gfTimer = null; }
        if (el.isConnected) el.remove();
    }

    function pruneGiftNodes() {
        while (activeGiftNodes.length >= MAX_GIFT_NODES) {
            const old = activeGiftNodes.shift();
            if (!old) break;
            if ((old as any).__gfTimer) { clearTimeout((old as any).__gfTimer); (old as any).__gfTimer = null; }
            try { old.getAnimations().forEach(a => a.cancel()); } catch { /* ignore */ }
            if (old.isConnected) old.remove();
        }
    }

    function giftFx(anchor: any, icon: string, fromAnchor: any) {
        if (!anchor || (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches)) return;
        const target = anchor.closest(".p5") || (anchor.closest(".pp-pin") || anchor).querySelector(".p5") || anchor;
        const cfg = giftMeta(icon);
        const layer = getGiftFxLayer();
        const tr = target.getBoundingClientRect();
        const ex = tr.left + tr.width / 2, ey = tr.top + tr.height / 2;
        const cardOf = (a: any) => a && (a.closest(".p5") || (a.closest(".pp-pin") || a).querySelector(".p5"));
        const src = fromAnchor ? cardOf(fromAnchor) : document.querySelector(".p5.me");
        const mine = src && (src.querySelector(".p5-card") || src);
        let sx = innerWidth / 2, sy = innerHeight - 90;
        if (mine && src !== target) { const r = mine.getBoundingClientRect(); sx = r.left + r.width / 2; sy = r.top + r.height / 2; }
        const mk = (symId: string, size: number) => {
            pruneGiftNodes();
            const d = document.createElement("div");
            d.className = "gift-fx-item";
            const el = svgUse(symId, "ic");
            el.style.width = `${size}px`;
            el.style.height = `${size}px`;
            d.appendChild(el);
            d.style.width = `${size}px`;
            d.style.height = `${size}px`;
            layer.appendChild(d);
            activeGiftNodes.push(d);
            (d as any).__gfTimer = setTimeout(() => removeGiftNode(d), 1750);
            return d;
        };
        const spin = cfg.spin || 0;
        const at = (x: number, y: number, sc: number, rot?: number, half = 22) => `translate3d(${x - half}px,${y - half}px,0) scale(${sc}) rotate(${rot || 0}deg)`;
        const flightsNow = ++activeGiftFlights;
        const main = mk(cfg.sym, 44);
        const flyAnim = main.animate([
            { transform: at(sx, sy, .45, 0), opacity: 0 },
            { transform: at(sx + (ex - sx) * .5, sy + (ey - sy) * .5 - 62, 1.15, spin * 180), opacity: 1, offset: .52 },
            { transform: at(ex, ey, 1.45, spin * 360), opacity: 1 }
        ], { duration: 540, easing: "ease-out" });
        const releaseFlight = () => { activeGiftFlights = Math.max(0, activeGiftFlights - 1); };
        flyAnim.oncancel = () => { releaseFlight(); removeGiftNode(main); };
        flyAnim.onfinish = () => {
            releaseFlight();
            const fadeAnim = main.animate([
                { transform: at(ex, ey, 1.45, spin * 360), opacity: 1 },
                { transform: at(ex, ey, 2.15, spin * 360), opacity: 0 }
            ], { duration: 260, easing: "ease-out" });
            fadeAnim.onfinish = fadeAnim.oncancel = () => removeGiftNode(main);

            if (cfg.shake || cfg.pump) {
                try { (target as any).__gfAct?.cancel(); } catch { /* ignore */ }
                const fxAnim = cfg.shake
                    ? target.animate([{ translate: "0 0" }, { translate: "-5px 0" }, { translate: "5px 0" }, { translate: "-3px 0" }, { translate: "0 0" }], { duration: 300 })
                    : target.animate([{ scale: 1 }, { scale: 1.14 }, { scale: 1 }], { duration: 280, easing: "ease-out" });
                (target as any).__gfAct = fxAnim;
                fxAnim.onfinish = fxAnim.oncancel = () => { if ((target as any).__gfAct === fxAnim) (target as any).__gfAct = null; };
            }

            // Adaptive burst density so continuous emoji spam stays buttery smooth at 60fps
            const burstCount = flightsNow >= 4 ? 0 : flightsNow >= 2 ? 3 : Math.min(6, cfg.n);
            for (let i = 0; i < burstCount; i++) {
                const sz = Math.round(18 + Math.random() * 8);
                const half = sz / 2;
                const p = mk(cfg.burst, sz);
                const a = i / burstCount * Math.PI * 2;
                const dist = 46 + Math.random() * 28;
                const rx = ex + (Math.random() - .5) * 76;
                const to = cfg.mode === "rise" ? [rx, ey - 72 - Math.random() * 34] : cfg.mode === "fall" ? [rx, ey + 60 + Math.random() * 24] : [ex + Math.cos(a) * dist, ey + Math.sin(a) * dist];
                const from = cfg.mode === "fall" ? [rx, ey - 36] : cfg.mode === "rise" ? [rx, ey + 8] : [ex, ey];
                const pAnim = p.animate([
                    { transform: at(from[0], from[1], .35, 0, half), opacity: 1 },
                    { transform: at(to[0], to[1], .95, cfg.mode === "burst" ? 0 : (Math.random() - .5) * 70, half), opacity: 0 }
                ], { duration: 540 + Math.random() * 200, delay: i * 28, easing: "ease-out" });
                pAnim.onfinish = pAnim.oncancel = () => removeGiftNode(p);
            }
        };
    }

    type GoalPeriod = "day" | "week" | "month";
    type GoalMetric = "played" | "won" | "captured" | "spins" | "rolls" | "sixes" | "tokensHome" | "completed" | "multiplayer";
    interface GoalDef {
        id: string;
        label: string;
        metric: GoalMetric;
        target: number;
        type: "coins" | "gems";
        amount: number;
    }

    const GOAL_METRICS: GoalMetric[] = ["played", "won", "captured", "spins", "rolls", "sixes", "tokensHome", "completed", "multiplayer"];

    const GOALS_DEF: Record<GoalPeriod, GoalDef[]> = {
        day: [
            { id: "d-play", label: "Play 1 Match", metric: "played", target: 1, type: "coins", amount: 600 },
            { id: "d-cap", label: "Kill 1 Token", metric: "captured", target: 1, type: "gems", amount: 40 },
            { id: "d-win", label: "Win 1 Match", metric: "won", target: 1, type: "coins", amount: 1000 },
            { id: "d-roll", label: "Roll Dice 8 Times", metric: "rolls", target: 8, type: "coins", amount: 500 },
            { id: "d-six", label: "Roll 1 Six", metric: "sixes", target: 1, type: "coins", amount: 700 },
            { id: "d-home", label: "Bring 1 Token Home", metric: "tokensHome", target: 1, type: "gems", amount: 35 },
            { id: "d-comp", label: "Complete 1 Match", metric: "completed", target: 1, type: "coins", amount: 450 },
            { id: "d-spin", label: "Spin Wheel", metric: "spins", target: 1, type: "coins", amount: 600 },
            { id: "d-multi", label: "Play 1 Multiplayer", metric: "multiplayer", target: 1, type: "gems", amount: 50 },
            { id: "d-cap-2", label: "Kill 3 Tokens", metric: "captured", target: 3, type: "coins", amount: 1500 }
        ],
        week: [
            { id: "w-play", label: "Play 5 Matches", metric: "played", target: 5, type: "coins", amount: 3000 },
            { id: "w-spin", label: "Spin Wheel 2 Times", metric: "spins", target: 2, type: "gems", amount: 60 },
            { id: "w-win", label: "Win 2 Matches", metric: "won", target: 2, type: "gems", amount: 90 },
            { id: "w-cap", label: "Kill 8 Tokens", metric: "captured", target: 8, type: "coins", amount: 2500 },
            { id: "w-roll", label: "Roll Dice 40 Times", metric: "rolls", target: 40, type: "coins", amount: 2200 },
            { id: "w-six", label: "Roll 6 Sixes", metric: "sixes", target: 6, type: "gems", amount: 70 },
            { id: "w-home", label: "Bring 5 Tokens Home", metric: "tokensHome", target: 5, type: "coins", amount: 3500 },
            { id: "w-comp", label: "Complete 4 Matches", metric: "completed", target: 4, type: "gems", amount: 80 },
            { id: "w-multi", label: "Play 2 Multiplayer", metric: "multiplayer", target: 2, type: "coins", amount: 4000 },
            { id: "w-win-2", label: "Win 5 Matches", metric: "won", target: 5, type: "gems", amount: 150 }
        ],
        month: [
            { id: "m-play", label: "Play 15 Matches", metric: "played", target: 15, type: "coins", amount: 8000 },
            { id: "m-win", label: "Win 8 Matches", metric: "won", target: 8, type: "gems", amount: 200 },
            { id: "m-cap", label: "Kill 25 Tokens", metric: "captured", target: 25, type: "gems", amount: 240 },
            { id: "m-roll", label: "Roll Dice 120 Times", metric: "rolls", target: 120, type: "coins", amount: 6500 },
            { id: "m-six", label: "Roll 20 Sixes", metric: "sixes", target: 20, type: "coins", amount: 6000 },
            { id: "m-home", label: "Bring 20 Tokens Home", metric: "tokensHome", target: 20, type: "gems", amount: 220 },
            { id: "m-comp", label: "Complete 12 Matches", metric: "completed", target: 12, type: "coins", amount: 7500 },
            { id: "m-spin", label: "Spin Wheel 6 Times", metric: "spins", target: 6, type: "gems", amount: 150 },
            { id: "m-multi", label: "Play 5 Multiplayer", metric: "multiplayer", target: 5, type: "gems", amount: 260 },
            { id: "m-win-2", label: "Win 15 Matches", metric: "won", target: 15, type: "coins", amount: 15000 }
        ]
    };

    let activeGoalPeriod: GoalPeriod = "day";
    let goalsSeeded = false;
    let goalsSeedUid = "";
    interface RewardPopupItem {
        ribbon: string;
        title: string;
        subtitle: string;
        type: "coins" | "gems" | "spins";
        amount: number;
        extraType?: "coins" | "gems" | "spins";
        extraAmount?: number;
    }
    const rewardQueue: RewardPopupItem[] = [];

    function notifiedGoalsKey() {
        return `ludo-notified-goals:${user ? user.uid : "anon"}`;
    }

    function readNotifiedGoals(): Set<string> {
        try {
            const raw = localStorage.getItem(notifiedGoalsKey());
            if (!raw) return new Set();
            const arr = JSON.parse(raw);
            return new Set(Array.isArray(arr) ? arr.filter((x: any) => typeof x === "string") : []);
        } catch {
            return new Set();
        }
    }

    function saveNotifiedGoals(set: Set<string>) {
        try {
            localStorage.setItem(notifiedGoalsKey(), JSON.stringify(Array.from(set).slice(-300)));
        } catch { /* ignore */ }
    }

    function isGameActive(): boolean {
        const g = $("screen-game");
        const f = $("screen-five");
        const gEnd = $("g-end");
        const fEnd = $("five-end");
        const inSquare = Boolean(g && !g.classList.contains("hidden") && (!gEnd || gEnd.classList.contains("hidden")));
        const inFive = Boolean(f && !f.classList.contains("hidden") && (!fEnd || fEnd.classList.contains("hidden")));
        return inSquare || inFive;
    }

    function flushRewardPopups(delayMs = 420) {
        if (!rewardQueue.length || isGameActive()) return;
        setTimeout(() => {
            if (rewardQueue.length && !isGameActive()) {
                const hadQueue = $("popup-reward")?.classList.contains("hidden");
                showNextRewardPopup();
                if (hadQueue) SFX.play("win");
            }
        }, delayMs);
    }

    function showNextRewardPopup() {
        const pop = $("popup-reward");
        if (!pop) return;
        if (!pop.classList.contains("hidden")) return;
        if (isGameActive()) return;
        const item = rewardQueue.shift();
        if (!item) return;
        const isGems = item.type === "gems";
        const isSpins = item.type === "spins";
        if ($("rw-ribbon")) $("rw-ribbon").textContent = item.ribbon || "REWARD!";
        if ($("rw-title")) $("rw-title").textContent = item.title || "Reward Earned!";
        if ($("rw-sub")) $("rw-sub").textContent = item.subtitle || "";
        if ($("rw-amount")) $("rw-amount").textContent = `+${Number(item.amount || 0).toLocaleString("en-US")}`;
        if ($("rw-type")) $("rw-type").textContent = isSpins ? (item.amount === 1 ? "SPIN" : "SPINS") : isGems ? "DIAMONDS" : "COINS";
        if ($("rw-icon-use")) $("rw-icon-use").setAttribute("href", isSpins ? "#i-spins" : isGems ? "#i-gems" : "#i-coins");
        if ($("rw-mini-use")) $("rw-mini-use").setAttribute("href", isSpins ? "#ic-dice" : isGems ? "#ic-gem" : "#ic-coin");

        const box2 = $("rw-amount-box-2");
        if (box2) {
            if (item.extraType && Number(item.extraAmount) > 0) {
                const eg = item.extraType === "gems";
                const es = item.extraType === "spins";
                if ($("rw-amount-2")) $("rw-amount-2").textContent = `+${Number(item.extraAmount).toLocaleString("en-US")}`;
                if ($("rw-type-2")) $("rw-type-2").textContent = es ? (item.extraAmount === 1 ? "SPIN" : "SPINS") : eg ? "DIAMONDS" : "COINS";
                if ($("rw-mini-use-2")) $("rw-mini-use-2").setAttribute("href", es ? "#ic-dice" : eg ? "#ic-gem" : "#ic-coin");
                box2.classList.remove("hidden");
            } else {
                box2.classList.add("hidden");
            }
        }
        pop.classList.remove("hidden");
    }

    function queueRewardPopup(item: RewardPopupItem) {
        rewardQueue.push(item);
        showNextRewardPopup();
    }

    function closeRewardPopup() {
        const pop = $("popup-reward");
        if (pop) pop.classList.add("hidden");
        if (rewardQueue.length && !isGameActive()) {
            setTimeout(() => showNextRewardPopup(), 180);
        }
    }

    function checkGoalCompletionPopups(rawGoals: any, silentInit = false) {
        if (!user) return;
        if (goalsSeedUid !== user.uid) {
            goalsSeedUid = user.uid;
            goalsSeeded = false;
        }
        const normalized = normalizeGoals(rawGoals);
        const notified = readNotifiedGoals();
        let dirty = false;
        const shouldSilent = silentInit || !goalsSeeded;
        (["day", "week", "month"] as GoalPeriod[]).forEach(p => {
            const bucket = normalized[p];
            const pLabel = p === "day" ? "Daily Goal" : p === "week" ? "Weekly Goal" : "Monthly Goal";
            GOALS_DEF[p].forEach(g => {
                const done = (bucket[g.metric] || 0) >= g.target;
                const claimed = bucket.claimed.includes(g.id);
                const key = `${p}:${bucket.key}:${g.id}`;
                if (done) {
                    if (!notified.has(key)) {
                        notified.add(key);
                        dirty = true;
                        const onSpinPopup = !$("popup-spin")?.classList.contains("hidden");
                        if (!shouldSilent && !claimed && !onSpinPopup && g.metric !== "spins") {
                            queueRewardPopup({
                                ribbon: "TASK COMPLETE!",
                                title: g.label,
                                subtitle: `${pLabel} · Claim in Tasks → Goals`,
                                type: g.type,
                                amount: g.amount
                            });
                            if (!isGameActive()) SFX.play("win");
                        }
                    }
                }
            });
        });
        if (dirty) saveNotifiedGoals(notified);
        goalsSeeded = true;
    }

    function goalPeriodKeys(now = Date.now()): Record<GoalPeriod, string> {
        const d = istDay(now);
        const w = Math.floor((d + 3) / 7);
        const m = new Date(now + IST).toISOString().slice(0, 7);
        return { day: String(d), week: String(w), month: m };
    }

    function normalizeGoals(raw: any) {
        const keys = goalPeriodKeys();
        const out: Record<GoalPeriod, any> = { day: null, week: null, month: null };
        (["day", "week", "month"] as GoalPeriod[]).forEach(p => {
            const cur = raw && raw[p] && raw[p].key === keys[p] ? raw[p] : null;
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
                claimed: cur && Array.isArray(cur.claimed) ? cur.claimed.slice() : []
            };
        });
        return out;
    }

    function bumpGoals(bumps: Partial<Record<GoalMetric, number>>) {
        const g = normalizeGoals(me ? me.goals : null);
        (["day", "week", "month"] as GoalPeriod[]).forEach(p => {
            GOAL_METRICS.forEach(m => {
                const add = Number(bumps[m] || 0);
                if (add > 0) g[p][m] += add;
            });
        });
        checkGoalCompletionPopups(g, false);
        return g;
    }

    const Stats = {
        add(key: string, count = 1) {
            if (!user || !me) return;
            const amount = Math.max(1, Math.min(20, Math.floor(Number(count) || 1)));
            if (key === "captured" || key === "killed") {
                me[key] = (me[key] || 0) + amount;
            }
            if (key === "captured") me.goals = bumpGoals({ captured: amount });
            else if (key === "rolls") me.goals = bumpGoals({ rolls: amount });
            else if (key === "sixes") me.goals = bumpGoals({ sixes: amount });
            else if (key === "tokensHome") me.goals = bumpGoals({ tokensHome: amount });
            if (isPlayingNow()) {
                dirtyOffscreenPaint = true;
            } else {
                paintProfile();
                paintGoals();
            }
            writeLocalSave();
            if (offlineMode) return;
            apiFetch("/api/stats/event", {
                method: "POST",
                body: JSON.stringify({ key, count: amount })
            }).then((res) => {
                if (!localAuthoritative && res && res.user) applySelfUser(res.user);
            }).catch((e) => console.warn("[stats:event]", e));
        },
        finish(s: any, winner: number, mine: number, completed = true) {
            if (!s || s.counted || mine < 0 || mine === undefined || !user || !me) return;
            s.counted = true;
            const matchId = s.matchId || (s.matchId = Net.on && Net.code ? `room:${Net.code}:r${Net.round || 1}` : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
            if (s.snap) {
                s.snap.counted = true;
                s.snap.matchId = matchId;
            }
            const won = winner === mine;
            const multiplayer = Boolean(Net.on);
            const w = (me.won || 0) + (won ? 1 : 0), l = (me.lost || 0) + (won ? 0 : 1);
            me.goals = bumpGoals({
                played: 1,
                won: won ? 1 : 0,
                completed: completed ? 1 : 0,
                multiplayer: multiplayer ? 1 : 0
            });
            Object.assign(me, {
                won: w,
                lost: l,
                streak: won ? (me.streak || 0) + 1 : 0,
                rating: Math.round(100 * w / (w + l)),
                xp: (me.xp || 0) + (won ? 30 : 10)
            });
            paintProfile();
            paintGoals();
            writeLocalSave();
            if (offlineMode) return;
            apiFetch("/api/stats/finish", {
                method: "POST",
                body: JSON.stringify({ won, matchId, completed, multiplayer })
            }).then((res) => {
                if (!localAuthoritative && res && res.user) applySelfUser(res.user);
            }).catch((e) => console.warn("[stats:finish]", e));
        }
    };

    let historyFilter = "all";
    const GameHistory = {
        list(): GameHistoryEntry[] {
            if (me) return mergeGameHistory(me.gameHistory, readGuestHistory());
            return readGuestHistory();
        },
        async clear() {
            if (me) {
                me.gameHistory = [];
                writeLocalSave(true);
            }
            writeGuestHistory([]);
            historyFilter = "all";
            paintHistory();
            if (!offlineMode && user) {
                try {
                    const res = await apiFetch("/api/history", { method: "DELETE" });
                    if (res && res.user) applySelfUser(res.user);
                } catch (e) {
                    console.warn("[history:clear]", e);
                }
            }
            toast("Game history cleared");
        },
        record(s: any, rawEntry: Partial<GameHistoryEntry>, useKeepalive = false) {
            if (!s || s.historySaved) return;
            const id = String(rawEntry.id || s.matchId || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
            const at = Date.now();
            const startedAt = Number(s.startedAt) > 0 ? Math.floor(Number(s.startedAt)) : at;
            const durationSec = Math.max(1, Math.round((at - startedAt) / 1000));
            const cleaned = sanitizeGameHistory([{
                ...rawEntry,
                id,
                at,
                startedAt,
                durationSec
            }]);
            if (!cleaned.length) return;
            const entry = cleaned[0];
            s.historySaved = true;
            if (s.snap) s.snap.historySaved = true;

            if (me && user) {
                me.gameHistory = mergeGameHistory(me.gameHistory, [entry]);
                writeLocalSave();
            } else {
                writeGuestHistory(mergeGameHistory(readGuestHistory(), [entry]));
            }
            if ($("popup-history") && !$("popup-history").classList.contains("hidden")) {
                paintHistory();
            }
            if (offlineMode || !user) return;

            const payload = JSON.stringify({ entry });
            if (useKeepalive) {
                const headers: Record<string, string> = { "Content-Type": "application/json" };
                if (sessionToken) headers["Authorization"] = `Bearer ${sessionToken}`;
                fetch("/api/history", {
                    method: "POST",
                    keepalive: true,
                    credentials: "include",
                    headers,
                    body: payload
                }).catch(() => {});
                return;
            }
            apiFetch("/api/history", {
                method: "POST",
                body: payload
            }).then((res) => {
                if (res && Array.isArray(res.gameHistory) && me) {
                    me.gameHistory = mergeGameHistory(me.gameHistory, res.gameHistory);
                    writeLocalSave();
                    if ($("popup-history") && !$("popup-history").classList.contains("hidden")) paintHistory();
                }
            }).catch((e) => console.warn("[history:save]", e));
        }
    };

    const formatDuration = (sec: number) => {
        const s = Math.max(0, Math.floor(sec));
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const r = s % 60;
        if (h > 0) return `${h}h ${m}m`;
        if (m > 0) return `${m}m ${r}s`;
        return `${r}s`;
    };

    const formatClock12 = (ms: number) => {
        const d = new Date(ms);
        let h = d.getHours();
        const ampm = h >= 12 ? "PM" : "AM";
        h = h % 12 || 12;
        const m = String(d.getMinutes()).padStart(2, "0");
        return `${h}:${m} ${ampm}`;
    };

    const formatMatchTime = (ms: number) => {
        const d = new Date(ms);
        const now = new Date();
        const time = formatClock12(ms);
        if (d.toDateString() === now.toDateString()) return `Today, ${time}`;
        const yest = new Date(now.getTime() - 86400000);
        if (d.toDateString() === yest.toDateString()) return `Yesterday, ${time}`;
        const dateStr = d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
        return `${dateStr}, ${time}`;
    };

    const capitalize = (s: string) => s ? s.charAt(0).toUpperCase() + s.slice(1) : "—";

    type HistoryDetailItem = { label: string; value: string; cls?: string; col?: string };
    type HistoryCategory = { title: string; items: HistoryDetailItem[] };

    const coinBalanceWord = (net: number) => net > 0 ? "Profit" : net < 0 ? "Loss" : "Balance";

    function buildHistoryCategories(h: GameHistoryEntry): HistoryCategory[] {
        const srcWord: Record<string, string> = {
            friends: "Friends",
            developer: "Developer",
            pass: "Pass"
        };
        const ruleWord: Record<string, string> = {
            normal: "Normal",
            team: "Team",
            kill: "Kill"
        };
        const resultWord = h.outcome === "won"
            ? "Win"
            : h.outcome === "lost"
                ? "Lost"
                : h.outcome === "quit"
                    ? "Quit"
                    : h.outcome === "kicked"
                        ? "Kicked"
                        : "Finished";
        const resultCls = h.outcome === "won" ? "gold" : (h.outcome === "lost" || h.outcome === "kicked") ? "neg" : "";
        const resultCol = h.outcome === "won" ? "#ffd84d" : (h.outcome === "lost" || h.outcome === "kicked") ? "#ff8490" : "#ffffff";

        const categories: HistoryCategory[] = [];

        const matchItems: HistoryDetailItem[] = [
            { label: "Board", value: h.board, col: "#ffffff" },
            { label: "Mode", value: srcWord[h.source] || "Match", col: "#ffffff" },
            { label: "Rule", value: ruleWord[h.rule] || "Normal", col: "#ffffff" },
            { label: "Players", value: `${h.playersCount} Players`, col: "#ffffff" }
        ];
        if (h.roomCode) matchItems.push({ label: "Room", value: h.roomCode, cls: "gold", col: "#ffd84d" });
        if (h.winner) matchItems.push({ label: "Winner", value: h.winner, cls: "gold", col: "#ffd84d" });
        categories.push({ title: "Match", items: matchItems });

        const startClock = h.startedAt > 0 ? formatClock12(h.startedAt) : formatClock12(h.at);
        const endClock = formatClock12(h.at);
        categories.push({
            title: "Timing",
            items: [
                { label: "Started", value: startClock, col: "#b7e4ff" },
                { label: "Ended", value: endClock, col: "#b7e4ff" },
                { label: "Duration", value: formatDuration(h.durationSec), col: "#ffffff" }
            ]
        });

        if (h.source !== "pass") {
            const perfItems: HistoryDetailItem[] = [
                { label: "Result", value: resultWord, cls: resultCls, col: resultCol },
                {
                    label: "Place",
                    value: h.myPlace > 0 ? ordinal(h.myPlace) : resultWord,
                    cls: h.outcome === "won" ? "gold" : "",
                    col: h.outcome === "won" ? "#ffd84d" : "#ffffff"
                }
            ];
            if (h.myColor) perfItems.push({ label: "Color", value: capitalize(h.myColor), col: "#ffffff" });
            perfItems.push(
                { label: "Kills", value: String(Number(h.kills) || 0), col: "#7cc8ff" },
                { label: "Deaths", value: String(Number(h.killed) || 0), col: "#ff9ca6" },
                { label: "Home", value: `${Number(h.tokensHome) || 0} of 4`, col: "#7dffae" }
            );
            categories.push({ title: "Performance", items: perfItems });
        }

        if (h.entry > 0 || h.prize > 0 || h.source === "friends") {
            const netVal = Number(h.netCoins) || 0;
            const netSign = netVal > 0 ? "+" : netVal < 0 ? "−" : "";
            const netCls = netVal > 0 ? "pos" : netVal < 0 ? "neg" : "";
            const netStr = `${netSign}${Math.abs(netVal).toLocaleString("en-US")}`;
            categories.push({
                title: "Coins",
                items: [
                    { label: "Entry", value: Number(h.entry || 0).toLocaleString("en-US"), cls: "gold", col: "#ffd84d" },
                    { label: "Prize", value: Number(h.prize || 0).toLocaleString("en-US"), cls: h.prize > 0 ? "pos" : "", col: h.prize > 0 ? "#4ef086" : "#ffffff" },
                    { label: coinBalanceWord(netVal), value: netStr, cls: netCls, col: netVal > 0 ? "#4ef086" : netVal < 0 ? "#ff6e7c" : "#ffffff" }
                ]
            });
        }

        return categories;
    }

    function paintHistory() {
        const sumEl = $("hist-summary");
        const listEl = $("history-list");
        if (!sumEl || !listEl) return;
        const all = GameHistory.list();
        const total = all.length;
        const wins = all.filter(h => h.outcome === "won").length;
        const killsTotal = all.reduce((acc, h) => acc + (Number(h.kills) || 0), 0);
        const netTotal = all.reduce((acc, h) => acc + (Number(h.netCoins) || 0), 0);
        const netCls = netTotal > 0 ? "pos" : netTotal < 0 ? "neg" : "";
        const netTxt = `${netTotal > 0 ? "+" : netTotal < 0 ? "−" : ""}${Math.abs(netTotal).toLocaleString("en-US")}`;
        sumEl.innerHTML = [
            `<div class="hist-kpi"><b>${total}</b><small>Matches</small></div>`,
            `<div class="hist-kpi"><b>${wins}</b><small>Wins</small></div>`,
            `<div class="hist-kpi"><b>${killsTotal}</b><small>Kills</small></div>`,
            `<div class="hist-kpi"><b class="${netCls}">${netTxt}</b><small>${coinBalanceWord(netTotal)}</small></div>`
        ].join("");

        const clearBtn = $("btn-clear-history") as HTMLButtonElement | null;
        if (clearBtn) clearBtn.disabled = total === 0;

        document.querySelectorAll("#hist-filters [data-hfilter]").forEach((b: any) => {
            b.classList.toggle("on", b.dataset.hfilter === historyFilter);
        });
        paintAnalytics();

        const filtered = all.filter(h => {
            if (historyFilter === "won") return h.outcome === "won";
            if (historyFilter === "friends") return h.source === "friends";
            if (historyFilter === "developer") return h.source === "developer";
            if (historyFilter === "pass") return h.source === "pass";
            return true;
        });

        if (!filtered.length) {
            listEl.innerHTML = `<div class="hist-empty">${all.length ? "No matches found in this filter." : "No matches recorded yet. Play any match to save your history!"}</div>`;
            return;
        }

        const srcLabel: Record<string, string> = {
            friends: "Friends",
            developer: "Developer",
            pass: "Pass"
        };
        const ruleLabel: Record<string, string> = {
            normal: "Normal",
            team: "Team",
            kill: "Kill"
        };
        const outcomeLabel = (h: GameHistoryEntry) => {
            if (h.outcome === "won") return h.myPlace > 0 ? `${ordinal(h.myPlace).toUpperCase()} · WIN` : "WIN";
            if (h.outcome === "lost") return "LOST";
            if (h.outcome === "quit") return "QUIT";
            if (h.outcome === "kicked") return "KICKED";
            return "FINISHED";
        };
        const playerPlaceText = (p: GameHistoryPlayer) => {
            if (p.place > 0) return ordinal(p.place);
            if (p.status === "kicked") return "Kicked";
            if (p.status === "left") return "Left";
            if (p.status === "lost") return "Lost";
            return "Played";
        };

        listEl.innerHTML = filtered.map(h => {
            const modeText = `${srcLabel[h.source] || "Match"} · ${h.playersCount}P · ${ruleLabel[h.rule] || "Normal"}`;
            const categories = buildHistoryCategories(h);
            const catsHtml = categories.map(cat => {
                const itemsHtml = cat.items.map(d =>
                    `<div class="hist-detail"><small>${esc(d.label)}</small><b class="${d.cls || ""}">${esc(d.value)}</b></div>`
                ).join("");
                return `<div class="hist-cat">
                    <div class="hist-sec-label">${esc(cat.title)}</div>
                    <div class="hist-details-grid">${itemsHtml}</div>
                </div>`;
            }).join("");

            const playersHtml = h.players.map(p => {
                const tBadge = h.rule === "team" && typeof p.team === "number"
                    ? `<span class="hist-tbadge${p.team === 1 ? " t2" : ""}">Team ${p.team + 1}</span>`
                    : "";
                const pCls = p.place > 0 ? "" : p.status === "left" || p.status === "kicked" || p.status === "lost" ? " out" : "";
                const colTxt = p.color ? ` · ${capitalize(p.color)}` : "";
                return `<div class="hist-prow${p.you ? " me" : ""}">
                    <span class="hist-dot" style="background:${esc(p.hex)}"></span>
                    ${tBadge}
                    <div class="hist-pinfo">
                        <span class="hist-pname">${esc(p.name)}${p.you ? " (You)" : ""}</span>
                        <span class="hist-pstat">Kills: ${p.kills} · Home: ${p.home} of 4${esc(colTxt)}</span>
                    </div>
                    <span class="hist-pplace${pCls}">${playerPlaceText(p)}</span>
                </div>`;
            }).join("");

            return `<article class="hist-card ${esc(h.outcome)}">
                <div class="hist-head">
                    <span class="hist-outcome ${esc(h.outcome)}">${outcomeLabel(h)}</span>
                    <div class="hist-head-copy">
                        <span class="hist-title">${esc(modeText)}</span>
                        <span class="hist-time">${esc(formatMatchTime(h.at))}</span>
                    </div>
                </div>
                <div class="hist-cats-wrap">${catsHtml}</div>
                ${playersHtml ? `<div class="hist-players-wrap"><div class="hist-sec-label">Standings</div><div class="hist-players">${playersHtml}</div></div>` : ""}
                <div class="hist-foot">
                    <span>${h.winner ? `Winner: <b>${esc(h.winner)}</b>` : "Ludo Match Summary"}</span>
                    <button type="button" class="hist-dl-btn" data-dl-history="${esc(h.id)}" aria-label="Download match card">
                        <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
                        <span>Download as Image</span>
                    </button>
                </div>
            </article>`;
        }).join("");
    }

    function downloadHistoryCard(h: GameHistoryEntry) {
        try {
            const W = 1080;
            const H = 1920; // exact 9:16 portrait ratio
            const canvas = document.createElement("canvas");
            canvas.width = W;
            canvas.height = H;
            const ctx = canvas.getContext("2d");
            if (!ctx) throw new Error("Canvas unavailable");

            const roundRect = (x: number, y: number, w: number, h: number, r: number) => {
                ctx.beginPath();
                ctx.moveTo(x + r, y);
                ctx.arcTo(x + w, y, x + w, y + h, r);
                ctx.arcTo(x + w, y + h, x, y + h, r);
                ctx.arcTo(x, y + h, x, y, r);
                ctx.arcTo(x, y, x + w, y, r);
                ctx.closePath();
            };

            const trimText = (text: string, maxW: number) => {
                let s = String(text || "");
                if (ctx.measureText(s).width <= maxW) return s;
                while (s.length > 1 && ctx.measureText(s + "…").width > maxW) s = s.slice(0, -1);
                return s + "…";
            };

            // Royal navy gradient backdrop
            const bg = ctx.createLinearGradient(0, 0, W, H);
            bg.addColorStop(0, "#102e70");
            bg.addColorStop(0.45, "#081b47");
            bg.addColorStop(1, "#030b20");
            ctx.fillStyle = bg;
            ctx.fillRect(0, 0, W, H);

            ctx.save();
            ctx.fillStyle = "rgba(255, 255, 255, 0.028)";
            for (let sx = -H; sx < W + H; sx += 120) {
                ctx.beginPath();
                ctx.moveTo(sx, 0);
                ctx.lineTo(sx + 54, 0);
                ctx.lineTo(sx + 54 - H * 0.45, H);
                ctx.lineTo(sx - H * 0.45, H);
                ctx.closePath();
                ctx.fill();
            }
            ctx.restore();

            const accent = h.outcome === "won"
                ? { main: "#ffd84d", deep: "#c46d00", glow: "rgba(255, 214, 64, 0.28)", text: "#3b1800", title: "VICTORY" }
                : h.outcome === "lost" || h.outcome === "kicked"
                    ? { main: "#ff5c6c", deep: "#991b2a", glow: "rgba(255, 68, 88, 0.22)", text: "#ffffff", title: h.outcome === "kicked" ? "KICKED" : "DEFEAT" }
                    : h.outcome === "quit"
                        ? { main: "#94a3b8", deep: "#334155", glow: "rgba(148, 163, 184, 0.18)", text: "#ffffff", title: "QUIT" }
                        : { main: "#38d973", deep: "#0f7a38", glow: "rgba(38, 224, 118, 0.24)", text: "#042812", title: "FINISHED" };

            const glow = ctx.createRadialGradient(W / 2, 300, 40, W / 2, 300, 560);
            glow.addColorStop(0, accent.glow);
            glow.addColorStop(0.55, "rgba(42, 112, 255, 0.14)");
            glow.addColorStop(1, "rgba(0, 0, 0, 0)");
            ctx.fillStyle = glow;
            ctx.fillRect(0, 0, W, H);

            // Outer double gold frame
            ctx.strokeStyle = "rgba(255, 214, 64, 0.72)";
            ctx.lineWidth = 6;
            roundRect(34, 34, W - 68, H - 68, 42);
            ctx.stroke();
            ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
            ctx.lineWidth = 2;
            roundRect(50, 50, W - 100, H - 100, 32);
            ctx.stroke();

            // L-U-D-O brand tiles
            const letters = [
                { ch: "L", bg: "#1874ea", rim: "#8bc5ff" },
                { ch: "U", bg: "#e52d36", rim: "#ff9aa0" },
                { ch: "D", bg: "#15a84b", rim: "#8ff2b3" },
                { ch: "O", bg: "#f7b500", rim: "#ffe78c" }
            ];
            const tileS = 72;
            const tileGap = 14;
            const totalW = letters.length * tileS + (letters.length - 1) * tileGap;
            const startX = (W - totalW) / 2;
            letters.forEach((lt, idx) => {
                const tx = startX + idx * (tileS + tileGap);
                const ty = 74 + (idx % 2 === 0 ? -3 : 3);
                ctx.save();
                ctx.fillStyle = "rgba(0,0,0,0.35)";
                roundRect(tx, ty + 5, tileS, tileS, 16);
                ctx.fill();
                ctx.fillStyle = lt.bg;
                roundRect(tx, ty, tileS, tileS, 16);
                ctx.fill();
                ctx.strokeStyle = lt.rim;
                ctx.lineWidth = 3.5;
                ctx.stroke();
                ctx.fillStyle = "#ffffff";
                ctx.font = "900 42px 'Lilita One', system-ui, sans-serif";
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.fillText(lt.ch, tx + tileS / 2, ty + tileS / 2 + 2);
                ctx.restore();
            });

            // Hero Outcome Banner
            const boxX = 72;
            const boxW = W - 144;
            const padX = 32;
            const heroY = 172;
            const heroH = 176;
            const heroGrad = ctx.createLinearGradient(0, heroY, 0, heroY + heroH);
            heroGrad.addColorStop(0, "rgba(18, 58, 142, 0.94)");
            heroGrad.addColorStop(1, "rgba(8, 28, 78, 0.97)");
            ctx.fillStyle = heroGrad;
            roundRect(boxX, heroY, boxW, heroH, 28);
            ctx.fill();
            ctx.strokeStyle = accent.main;
            ctx.lineWidth = 4;
            ctx.stroke();

            const outGrad = ctx.createLinearGradient(0, heroY + 20, 0, heroY + 78);
            outGrad.addColorStop(0, accent.main);
            outGrad.addColorStop(1, accent.deep);
            ctx.fillStyle = outGrad;
            const pillW = h.myPlace > 0 ? 420 : 320;
            roundRect(W / 2 - pillW / 2, heroY + 20, pillW, 58, 29);
            ctx.fill();
            ctx.fillStyle = accent.text;
            ctx.font = "900 34px 'Lilita One', system-ui, sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            const heroBadge = h.outcome === "won" && h.myPlace > 0
                ? `${ordinal(h.myPlace).toUpperCase()} · ${accent.title}`
                : accent.title;
            ctx.fillText(heroBadge, W / 2, heroY + 50);

            const srcMap: Record<string, string> = { friends: "Friends", developer: "Developer", pass: "Pass" };
            const ruleMap: Record<string, string> = { normal: "Normal", team: "Team", kill: "Kill" };
            const modeLine = `${srcMap[h.source] || "Match"} · ${h.playersCount} Players · ${ruleMap[h.rule] || "Normal"}`;
            ctx.fillStyle = "#ffffff";
            ctx.font = "800 34px system-ui, -apple-system, sans-serif";
            ctx.fillText(trimText(modeLine, boxW - 56), W / 2, heroY + 108);

            ctx.fillStyle = "#c7dcff";
            ctx.font = "600 24px system-ui, -apple-system, sans-serif";
            ctx.fillText(trimText(formatMatchTime(h.at), boxW - 56), W / 2, heroY + 148);

            // Category-wise detail cards (MATCH, TIMING, PERFORMANCE, COINS)
            const categories = buildHistoryCategories(h);
            const players = Array.isArray(h.players) ? h.players.slice(0, 6) : [];
            const cols = 2;
            const colGap = 40;
            const colW = (boxW - padX * 2 - colGap) / 2;
            const totalCatRows = categories.reduce((sum, c) => sum + Math.ceil(c.items.length / cols), 0);
            const catGap = players.length >= 5 ? 16 : 20;
            const catHeadH = players.length >= 5 ? 44 : 50;
            const minStandingsH = players.length >= 5 ? 480 : players.length >= 3 ? 420 : 320;
            const catsStartY = heroY + heroH + 22;
            const footerTopY = H - 154;
            const availForCats = footerTopY - catsStartY - minStandingsH - catGap;
            const rawRowH = Math.floor((availForCats - categories.length * (catHeadH + 14) - (categories.length - 1) * catGap) / Math.max(1, totalCatRows));
            const rowH = Math.max(46, Math.min(68, rawRowH));

            let curY = catsStartY;
            categories.forEach(cat => {
                const rows = Math.ceil(cat.items.length / cols);
                const cBoxH = catHeadH + rows * rowH + 14;
                ctx.fillStyle = "rgba(8, 28, 76, 0.92)";
                roundRect(boxX, curY, boxW, cBoxH, 24);
                ctx.fill();
                ctx.strokeStyle = "rgba(105, 162, 255, 0.45)";
                ctx.lineWidth = 2;
                ctx.stroke();

                // Category header strip
                ctx.fillStyle = "#ffd84d";
                ctx.font = `800 ${catHeadH <= 44 ? 25 : 28}px 'Lilita One', system-ui, sans-serif`;
                ctx.textAlign = "left";
                ctx.textBaseline = "middle";
                ctx.fillText(cat.title.toUpperCase(), boxX + padX, curY + catHeadH / 2 + 2);

                ctx.strokeStyle = "rgba(255, 214, 64, 0.28)";
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.moveTo(boxX + padX, curY + catHeadH);
                ctx.lineTo(boxX + boxW - padX, curY + catHeadH);
                ctx.stroke();

                // Subtle vertical divider between columns
                if (cat.items.length >= 2) {
                    const divX = boxX + padX + colW + colGap / 2;
                    const fullRows = Math.floor(cat.items.length / 2);
                    ctx.strokeStyle = "rgba(145, 190, 255, 0.16)";
                    ctx.lineWidth = 1.5;
                    ctx.beginPath();
                    ctx.moveTo(divX, curY + catHeadH + 8);
                    ctx.lineTo(divX, curY + catHeadH + fullRows * rowH - 4);
                    ctx.stroke();
                }

                cat.items.forEach((item, idx) => {
                    const isOddLast = cat.items.length % 2 === 1 && idx === cat.items.length - 1;
                    const c = isOddLast ? 0 : idx % cols;
                    const r = Math.floor(idx / cols);
                    const cellX = boxX + padX + (isOddLast ? 0 : c * (colW + colGap));
                    const cellW = isOddLast ? boxW - padX * 2 : colW;
                    const cellY = curY + catHeadH + r * rowH;
                    const midY = cellY + rowH / 2;

                    if (r < rows - 1) {
                        ctx.strokeStyle = "rgba(145, 190, 255, 0.14)";
                        ctx.lineWidth = 1.2;
                        ctx.beginPath();
                        ctx.moveTo(cellX, cellY + rowH);
                        ctx.lineTo(cellX + cellW, cellY + rowH);
                        ctx.stroke();
                    }

                    ctx.textAlign = "left";
                    ctx.fillStyle = "#b7d4ff";
                    ctx.font = `600 ${rowH <= 50 ? 22 : 25}px system-ui, -apple-system, sans-serif`;
                    ctx.fillText(item.label, cellX, midY);

                    ctx.textAlign = "right";
                    ctx.fillStyle = item.col || "#ffffff";
                    ctx.font = `800 ${rowH <= 50 ? 25 : 28}px system-ui, -apple-system, sans-serif`;
                    ctx.fillText(trimText(item.value, cellW * 0.58), cellX + cellW, midY);
                });

                curY += cBoxH + catGap;
            });

            // Category: STANDINGS
            const tblY = curY;
            const availH = footerTopY - tblY;
            const pRowGap = players.length >= 5 ? 10 : 14;
            const pHeadH = 60;
            const maxPRowH = Math.floor((availH - pHeadH - 22) / Math.max(1, players.length)) - pRowGap;
            const pRowH = Math.min(112, Math.max(62, maxPRowH));
            const tblH = Math.min(availH, pHeadH + Math.max(1, players.length) * (pRowH + pRowGap) + 14);

            ctx.fillStyle = "rgba(8, 28, 76, 0.92)";
            roundRect(boxX, tblY, boxW, tblH, 24);
            ctx.fill();
            ctx.strokeStyle = "rgba(255, 214, 64, 0.55)";
            ctx.lineWidth = 2.5;
            ctx.stroke();

            ctx.fillStyle = "#ffd84d";
            ctx.font = "800 28px 'Lilita One', system-ui, sans-serif";
            ctx.textAlign = "left";
            ctx.textBaseline = "middle";
            ctx.fillText("STANDINGS", boxX + padX, tblY + 34);

            ctx.strokeStyle = "rgba(255, 214, 64, 0.28)";
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(boxX + padX, tblY + pHeadH);
            ctx.lineTo(boxX + boxW - padX, tblY + pHeadH);
            ctx.stroke();

            const placeLabel = (p: GameHistoryPlayer) => {
                if (p.place > 0) return ordinal(p.place);
                if (p.status === "kicked") return "Kicked";
                if (p.status === "left") return "Left";
                if (p.status === "lost") return "Lost";
                return "Played";
            };

            players.forEach((p, idx) => {
                const ry = tblY + pHeadH + 10 + idx * (pRowH + pRowGap);
                const rx = boxX + 22;
                const rw = boxW - 44;
                ctx.fillStyle = p.you ? "rgba(255, 214, 64, 0.16)" : "rgba(20, 62, 146, 0.62)";
                roundRect(rx, ry, rw, pRowH, 16);
                ctx.fill();
                ctx.strokeStyle = p.you ? "rgba(255, 214, 64, 0.88)" : "rgba(120, 170, 255, 0.28)";
                ctx.lineWidth = p.you ? 2.5 : 1.5;
                ctx.stroke();

                const dotR = pRowH < 76 ? 15 : 19;
                ctx.beginPath();
                ctx.arc(rx + 40, ry + pRowH / 2, dotR, 0, Math.PI * 2);
                ctx.fillStyle = p.hex || "#29a9f9";
                ctx.fill();
                ctx.lineWidth = 3.5;
                ctx.strokeStyle = "#ffffff";
                ctx.stroke();

                let textX = rx + 76;
                if (h.rule === "team" && typeof p.team === "number") {
                    ctx.fillStyle = p.team === 1 ? "#ec4899" : "#38bdf8";
                    roundRect(textX, ry + pRowH / 2 - 17, 50, 34, 8);
                    ctx.fill();
                    ctx.fillStyle = "#081736";
                    ctx.font = "900 19px system-ui, -apple-system, sans-serif";
                    ctx.textAlign = "center";
                    ctx.fillText(`T${p.team + 1}`, textX + 25, ry + pRowH / 2 + 1);
                    textX += 62;
                }

                const nameSize = pRowH < 74 ? 24 : pRowH >= 96 ? 30 : 27;
                const statSize = pRowH < 74 ? 19 : pRowH >= 96 ? 23 : 21;
                const nameOff = pRowH < 74 ? 11 : pRowH >= 96 ? 15 : 13;
                const statOff = pRowH < 74 ? 14 : pRowH >= 96 ? 19 : 16;

                ctx.textAlign = "left";
                ctx.fillStyle = p.you ? "#fff3a6" : "#ffffff";
                ctx.font = `800 ${nameSize}px system-ui, -apple-system, sans-serif`;
                const displayName = `${p.name}${p.you ? " (You)" : ""}`;
                ctx.fillText(trimText(displayName, rw - (textX - rx) - 184), textX, ry + pRowH / 2 - nameOff);

                ctx.fillStyle = "#c7dcff";
                ctx.font = `600 ${statSize}px system-ui, -apple-system, sans-serif`;
                const colSuffix = p.color ? `   ·   ${capitalize(p.color)}` : "";
                ctx.fillText(trimText(`Kills: ${p.kills}   ·   Home: ${p.home} of 4${colSuffix}`, rw - (textX - rx) - 184), textX, ry + pRowH / 2 + statOff);

                const plTxt = placeLabel(p);
                const isWinner = p.place === 1;
                const badgeW = 148;
                const badgeH = Math.min(54, pRowH - 18);
                const bx = rx + rw - badgeW - 16;
                const by = ry + (pRowH - badgeH) / 2;
                ctx.fillStyle = isWinner ? "#ffd84d" : p.place > 0 ? "#2368e0" : "rgba(255, 92, 108, 0.35)";
                roundRect(bx, by, badgeW, badgeH, 14);
                ctx.fill();
                ctx.fillStyle = isWinner ? "#451e00" : "#ffffff";
                ctx.font = `900 ${pRowH < 74 ? 22 : 25}px 'Lilita One', system-ui, sans-serif`;
                ctx.textAlign = "center";
                ctx.fillText(plTxt.toUpperCase(), bx + badgeW / 2, by + badgeH / 2 + 2);
            });

            // Footer
            const footY = H - 102;
            ctx.strokeStyle = "rgba(255, 214, 64, 0.38)";
            ctx.lineWidth = 2.5;
            ctx.beginPath();
            ctx.moveTo(110, footY - 34);
            ctx.lineTo(W - 110, footY - 34);
            ctx.stroke();

            ctx.textAlign = "center";
            ctx.fillStyle = "#ffd84d";
            ctx.font = "900 32px 'Lilita One', system-ui, sans-serif";
            ctx.fillText(h.winner ? `WINNER: ${trimText(h.winner.toUpperCase(), W - 220)}` : "LUDO MATCH SUMMARY", W / 2, footY + 6);
            ctx.fillStyle = "#b7d4ff";
            ctx.font = "600 24px system-ui, -apple-system, sans-serif";
            ctx.fillText(formatMatchTime(h.at), W / 2, footY + 44);

            const dt = new Date(h.at || Date.now());
            const dateSlug = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
            const timeSlug = formatClock12(dt.getTime()).replace(/[:\s]+/g, "-");
            const fileName = `ludo-match-${dateSlug}-${timeSlug}.png`;
            const triggerDownload = (url: string, revoke: boolean) => {
                const a = document.createElement("a");
                a.href = url;
                a.download = fileName;
                document.body.appendChild(a);
                a.click();
                a.remove();
                if (revoke) setTimeout(() => URL.revokeObjectURL(url), 1500);
                toast("Match card downloaded as image");
            };
            if (canvas.toBlob) {
                canvas.toBlob(blob => {
                    if (blob) triggerDownload(URL.createObjectURL(blob), true);
                    else triggerDownload(canvas.toDataURL("image/png"), false);
                }, "image/png");
            } else {
                triggerDownload(canvas.toDataURL("image/png"), false);
            }
        } catch (err) {
            console.warn("[history:download]", err);
            toast("Could not create match image. Please try again.");
        }
    }

    let user: any = null, me: any = null, myFriends: any[] = [];
    let claiming = false, offered = false, toastTimer: any = null, activeTimerToast = false;
    let authReady = false;
    const GAMES: Record<string, any> = {};

    function syncNoteGap() {
        const root = $("app");
        if (!root) return;
        const t = $("toast");
        const tOn = Boolean(t && t.classList.contains("show"));
        const tH = tOn && t ? t.offsetHeight : 0;
        root.style.setProperty("--toast-h", tOn ? `${tH}px` : "0px");
    }

    function toast(text: string) {
        const t = $("toast");
        if (!t) return;
        activeTimerToast = false;
        t.classList.remove("red");
        t.textContent = text;
        t.classList.add("show");
        syncNoteGap();
        clearTimeout(toastTimer);
        const holdMs = Math.min(8000, Math.max(5000, text.length * 80));
        toastTimer = setTimeout(() => {
            activeTimerToast = false;
            t.classList.remove("show");
            syncNoteGap();
        }, holdMs);
    }

    function clearTimerToast() {
        if (!activeTimerToast) return;
        activeTimerToast = false;
        const t = $("toast");
        if (!t) return;
        clearTimeout(toastTimer);
        t.classList.remove("show", "red");
        syncNoteGap();
    }

    const istDay = (ms: number) => Math.floor((ms + IST) / DAY);

    function bonusState() {
        if (!me) return { claimed: false, day: 1 };
        const ms = toMillis(me.bonusAt);
        const last = ms ? istDay(ms) : null;
        const today = istDay(Date.now());
        const claimed = last !== null && last >= today;
        const curDay = Math.max(0, Math.min(7, Number(me.bonusDay) || 0));
        const day = claimed ? Math.max(1, curDay) : (last === today - 1 ? curDay % 7 + 1 : 1);
        return { claimed, day };
    }

    function paintBonus() {
        if (!$("bonus-days")) return;
        const { claimed, day } = bonusState();
        $("bonus-days").innerHTML = REWARDS.map((r, i) => {
            const n = i + 1;
            const state = n < day || (n === day && claimed) ? "done" : n === day ? "today" : "locked";
            const look = n === 7 ? "d7" : r.type === "gems" ? "pink" : "";
            const label = r.amount.toLocaleString("en-US");
            const rLabel = r.type === "gems" ? "Diamonds" : r.type === "spins" ? "Spins" : "Coins";
            const badge = state === "done" ? "CLAIMED" : state === "today" ? "TODAY" : "LOCKED";
            return `<button type="button" class="bday ${look} ${state}" data-bday="${n}" aria-label="Day ${n} ${label} ${rLabel}">
                <header>Day ${n}</header>
                <div class="bday-main">
                    <i><svg aria-hidden="true"><use href="#i-${r.type}"/></svg></i>
                    <div class="bday-copy">
                        <b>${label}</b>
                        <small>${rLabel}</small>
                    </div>
                </div>
                <span class="bday-state">${badge}</span>
            </button>`;
        }).join("");
        const btnClaim = $("btn-claim");
        if (btnClaim) {
            const r = REWARDS[Math.max(0, Math.min(REWARDS.length - 1, day - 1))];
            const rName = r.type === "gems" ? "Diamonds" : r.type === "spins" ? "Spins" : "Coins";
            btnClaim.textContent = `CLAIM DAY ${day}  ·  +${r.amount.toLocaleString("en-US")} ${rName.toUpperCase()}`;
            show("btn-claim", !claimed);
        }
        const sumEl = $("bonus-summary");
        if (sumEl) {
            const r = REWARDS[Math.max(0, Math.min(REWARDS.length - 1, day - 1))];
            const rName = r.type === "gems" ? "Diamonds" : r.type === "spins" ? "Spins" : "Coins";
            if (claimed) {
                sumEl.innerHTML = `Day ${Number(day)} Claimed<br>Come back tomorrow`;
            } else {
                sumEl.textContent = `Day ${day} Ready · +${r.amount.toLocaleString("en-US")} ${rName}!`;
            }
        }
        show("bonus-next", claimed);
        if (me) {
            const state = normalizeGoals(me.goals);
            let goalsReady = 0;
            (["day", "week", "month"] as GoalPeriod[]).forEach(p => {
                const bucket = state[p];
                GOALS_DEF[p].forEach(g => {
                    if ((bucket[g.metric] || 0) >= g.target && !bucket.claimed.includes(g.id)) goalsReady++;
                });
            });
            updateTasksBadge(goalsReady, claimed ? 0 : 1);
        }
        tick();
    }

    let bonusDate = istDay(Date.now());
    function tick() {
        if (document.hidden || !me || !$("bonus-time")) return;
        if (istDay(Date.now()) !== bonusDate) {
            bonusDate = istDay(Date.now());
            paintBonus();
            paintGoals();
            return;
        }
        const ev = $("event-body");
        if (ev && ev.classList.contains("hidden")) return;
        const now = Date.now();
        const left = Math.max(0, Math.floor(((istDay(now) + 1) * DAY - IST - now) / 1000));
        const two = (n: number) => String(n).padStart(2, "0");
        $("bonus-time").textContent = `${two(Math.floor(left / 3600))}h:${two(Math.floor(left % 3600 / 60))}m:${two(left % 60)}s`;
    }
    setInterval(tick, 1000);

    async function claim() {
        if (claiming || !me || !user) return;
        const { claimed, day } = bonusState();
        if (claimed) return;
        claiming = true;
        const claimBtn = $("btn-claim");
        setBtnBusy(claimBtn, true, "Claiming...");
        try {
            if (localAuthoritative || offlineMode) {
                const r = REWARDS[day - 1];
                me[r.type] = (Number(me[r.type]) || 0) + r.amount;
                me.bonusDay = day;
                me.bonusAt = Date.now();
                applySelfUser(me);
                toast(`+${r.amount.toLocaleString("en-US")} ${r.type === "gems" ? "diamonds" : r.type}`);
                queueRewardPopup({
                    ribbon: "DAILY BONUS!",
                    title: `Day ${day} Reward`,
                    subtitle: "Come back tomorrow for your next reward!",
                    type: r.type as "coins" | "gems" | "spins",
                    amount: r.amount
                });
                SFX.play("coin");
                if (!offlineMode) apiFetch("/api/bonus/claim", { method: "POST" }).catch(() => {});
                return;
            }
            const res = await apiFetch("/api/bonus/claim", { method: "POST" });
            if (res.user) applySelfUser(res.user);
            const r = res.reward || REWARDS[day - 1];
            toast(`+${Number(r.amount).toLocaleString("en-US")} ${r.type === "gems" ? "diamonds" : r.type}`);
            queueRewardPopup({
                ribbon: "DAILY BONUS!",
                title: `Day ${day} Reward`,
                subtitle: "Come back tomorrow for your next reward!",
                type: r.type as "coins" | "gems" | "spins",
                amount: Number(r.amount)
            });
            SFX.play("coin");
        } catch (e: any) {
            console.warn("[bonus]", e);
            if (!e?.status) {
                offlineMode = true;
                localAuthoritative = true;
                const r = REWARDS[day - 1];
                me[r.type] = (Number(me[r.type]) || 0) + r.amount;
                me.bonusDay = day;
                me.bonusAt = Date.now();
                applySelfUser(me);
                toast(`+${r.amount.toLocaleString("en-US")} ${r.type}`);
                queueRewardPopup({
                    ribbon: "DAILY BONUS!",
                    title: `Day ${day} Reward`,
                    subtitle: "Come back tomorrow for your next reward!",
                    type: r.type as "coins" | "gems" | "spins",
                    amount: r.amount
                });
                SFX.play("coin");
            } else {
                toast(e?.message || "Could not claim. Check your connection and try again.");
            }
        } finally {
            claiming = false;
            setBtnBusy(claimBtn, false);
        }
    }

    const initialOf = (name?: string) => String(name || "Player").trim().charAt(0).toUpperCase() || "P";

    function paintProfile() {
        if (!me || !user) return;
        const xpTotal = Number(me.xp) || 0;
        const xpIn = xpTotal % 180;
        const data: any = Object.assign({ uid: user.uid, level: 1 + Math.floor(xpTotal / 180) }, me);
        data.xp = xpIn;
        data.pid = me.pid || pidOf(user.uid);
        data.uid = "ID : " + data.pid;
        ["coins", "gems"].forEach(k => { data[k] = Number(me[k]).toLocaleString("en-US"); });
        document.querySelectorAll("[data-field]").forEach((el: any) => { el.textContent = data[el.dataset.field]; });
        const pic = pictureUrl(me.avatar, me.photoURL);
        const letter = initialOf(me.name);
        document.querySelectorAll("[data-avatar]").forEach((el: any) => {
            el.style.backgroundImage = pic ? `url("${pic}")` : "";
            el.textContent = pic ? "" : letter;
        });
        if ($("account-logo")) $("account-logo").textContent = letter;
        if ($("account-status")) {
            $("account-status").textContent = offlineMode
                ? "Offline — reconnect to sync"
                : "Synced with Device Code";
        }
        if ($("account-player-name")) $("account-player-name").textContent = me.name || "Player";
        if ($("account-signout-label")) $("account-signout-label").textContent = "Log Out";

        if ($("prof-xp-fill")) $("prof-xp-fill").style.width = `${Math.round(xpIn / 180 * 100)}%`;
        if ($("prof-xp-text")) $("prof-xp-text").textContent = `${xpIn} / 180 XP`;

        if ($("ps-won")) $("ps-won").textContent = String(Number(me.won) || 0);
        if ($("ps-streak")) $("ps-streak").textContent = String(Number(me.streak) || 0);
        if ($("ps-captured")) $("ps-captured").textContent = String(Number(me.captured) || 0);
        if ($("ps-rating")) $("ps-rating").textContent = String(Number(me.rating) || 0);

        const histEl = $("prof-name-history");
        if (histEl) {
            const curKey = nameKeyOf(me.name);
            const hist = sanitizeNameHistory(me.nameHistory);
            const prevNames: string[] = [];
            const seenKeys = new Set<string>();
            for (let i = hist.length - 1; i >= 0; i--) {
                const n = hist[i].name;
                const k = nameKeyOf(n);
                if (!k || k === curKey || seenKeys.has(k)) continue;
                seenKeys.add(k);
                prevNames.push(n);
            }
            if (prevNames.length) {
                const preview = prevNames.slice(0, 4).join(" · ");
                const extra = prevNames.length > 4 ? ` (+${prevNames.length - 4})` : "";
                histEl.textContent = `Previously: ${preview}${extra}`;
                show("prof-name-history", true);
            } else {
                histEl.textContent = "";
                show("prof-name-history", false);
            }
        }

        paintAnalytics();
    }

    let analyticsFilter: "all" | "friends" | "developer" | "pass" = "all";

    function computeAnalytics(filter: "all" | "friends" | "developer" | "pass" = "all") {
        const allHist = GameHistory.list();
        const filteredHist = filter === "all"
            ? allHist
            : allHist.filter(h => h.source === filter);

        const n = (k: string) => (me ? Number(me[k]) || 0 : 0);
        const profileWon = n("won");
        const profileLost = n("lost");
        const profilePlayed = profileWon + profileLost;
        const profileKills = n("captured");
        const profileDeaths = n("killed");

        const histWins = filteredHist.filter(h => h.outcome === "won").length;
        const histLosses = filteredHist.filter(h => h.outcome === "lost" || h.outcome === "kicked").length;
        const histQuits = filteredHist.filter(h => h.outcome === "quit").length;
        const histCompleted = filteredHist.filter(h => h.outcome === "completed").length;
        const histKills = filteredHist.reduce((s, h) => s + (Number(h.kills) || 0), 0);
        const histDeaths = filteredHist.reduce((s, h) => s + (Number(h.killed) || 0), 0);
        const tokensHome = filteredHist.reduce((s, h) => s + (Number(h.tokensHome) || 0), 0);
        const entryCoins = filteredHist.reduce((s, h) => s + (Number(h.entry) || 0), 0);
        const prizeCoins = filteredHist.reduce((s, h) => s + (Number(h.prize) || 0), 0);
        const netCoins = filteredHist.reduce((s, h) => s + (Number(h.netCoins) || 0), 0);
        const bestPrize = filteredHist.reduce((m, h) => Math.max(m, Number(h.prize) || 0), 0);
        const totalDuration = filteredHist.reduce((s, h) => s + (Number(h.durationSec) || 0), 0);

        const isAll = filter === "all";
        const wins = isAll ? Math.max(profileWon, histWins) : histWins;
        const losses = isAll ? Math.max(profileLost, histLosses) : histLosses;
        const quits = histQuits;
        const completed = histCompleted;
        const matches = isAll
            ? Math.max(profilePlayed, filteredHist.length, wins + losses + quits + completed)
            : filteredHist.length;
        const kills = isAll ? Math.max(profileKills, histKills) : histKills;
        const deaths = isAll ? Math.max(profileDeaths, histDeaths) : histDeaths;
        const decided = wins + losses;
        const winRate = decided > 0 ? Math.round((wins / decided) * 100) : matches > 0 ? Math.round((wins / matches) * 100) : 0;
        const denom = Math.max(1, matches);
        const avgKills = matches ? (kills / denom).toFixed(1) : "0.0";
        const avgDeaths = matches ? (deaths / denom).toFixed(1) : "0.0";
        const avgHome = filteredHist.length ? (tokensHome / filteredHist.length).toFixed(1) : "0.0";
        const kdRatio = deaths > 0 ? (kills / deaths).toFixed(2) : kills > 0 ? `${kills}.00` : "0.00";
        const avgDuration = filteredHist.length ? Math.round(totalDuration / filteredHist.length) : 0;

        // Mode breakdown (always computed from full history so users can tap to switch modes)
        const modeKeys: ("friends" | "developer" | "pass")[] = ["friends", "developer", "pass"];
        const modeLabels: Record<string, string> = { friends: "Friends", developer: "Developer", pass: "Pass" };
        const modes = modeKeys.map(key => {
            const list = allHist.filter(h => h.source === key);
            const w = list.filter(h => h.outcome === "won").length;
            const l = list.filter(h => h.outcome === "lost" || h.outcome === "kicked").length;
            const d = w + l;
            const rate = d > 0 ? Math.round((w / d) * 100) : 0;
            const k = list.reduce((s, h) => s + (Number(h.kills) || 0), 0);
            return { key, label: modeLabels[key], matches: list.length, wins: w, losses: l, rate, avgKills: list.length ? (k / list.length).toFixed(1) : "0.0" };
        });

        // Board breakdown for current filter
        const boardKeys: ("Classic" | "5 Players" | "6 Players" | "7 Players" | "8 Players")[] = ["Classic", "5 Players", "6 Players", "7 Players", "8 Players"];
        const boards = boardKeys.map(key => {
            const list = filteredHist.filter(h => h.board === key);
            const w = list.filter(h => h.outcome === "won").length;
            const l = list.filter(h => h.outcome === "lost" || h.outcome === "kicked").length;
            const d = w + l;
            const rate = d > 0 ? Math.round((w / d) * 100) : 0;
            return { key, label: key, matches: list.length, wins: w, rate };
        });

        // Recent 10 matches form strip
        const recent = filteredHist.slice(0, 10).map(h => {
            const code = h.outcome === "won" ? "W" : (h.outcome === "lost" || h.outcome === "kicked") ? "L" : h.outcome === "quit" ? "Q" : "F";
            const cls = h.outcome === "won" ? "win" : (h.outcome === "lost" || h.outcome === "kicked") ? "loss" : h.outcome === "quit" ? "quit" : "done";
            return { id: h.id, code, cls, board: h.board, at: h.at };
        });

        // Build plain-language insight line
        let note = "Play a match to unlock your gameplay analytics.";
        if (matches > 0) {
            const strongest = modes.filter(m => m.matches >= 1).sort((a, b) => (b.rate - a.rate) || (b.wins - a.wins))[0];
            if (filter === "all" && strongest && strongest.matches >= 1) {
                note = `Strongest mode is ${strongest.label} with ${strongest.rate}% wins across ${strongest.matches} match${strongest.matches === 1 ? "" : "es"}.`;
            } else if (filter !== "all") {
                const modeName = modeLabels[filter] || filter;
                note = `In ${modeName}, you won ${winRate}% of ${matches} match${matches === 1 ? "" : "es"} with ${avgKills} kills on average.`;
            } else {
                note = `You have played ${matches} match${matches === 1 ? "" : "es"} with ${winRate}% wins and ${avgKills} kills on average.`;
            }
        }

        return {
            filter,
            filterLabel: filter === "all" ? "All Modes" : filter === "friends" ? "Friends" : filter === "developer" ? "Developer" : "Pass",
            matches,
            wins,
            losses,
            quits,
            completed,
            winRate,
            streak: n("streak"),
            rating: n("rating"),
            kills,
            deaths,
            kdRatio,
            avgKills,
            avgDeaths,
            tokensHome,
            avgHome,
            entryCoins,
            prizeCoins,
            netCoins,
            bestPrize,
            totalDuration,
            avgDuration,
            modes,
            boards,
            recent,
            histCount: filteredHist.length,
            note
        };
    }

    function paintAnalytics() {
        if (!me) return;
        const a = computeAnalytics(analyticsFilter);
        const allA = computeAnalytics("all");

        // Keep Profile Match Stats mini ring synced with overall lifetime stats
        const miniRing = $("an-mini");
        if (miniRing) miniRing.style.setProperty("--p", String(allA.winRate));
        if ($("an-pct")) $("an-pct").textContent = allA.winRate + "%";
        if ($("prof-an-sub")) {
            $("prof-an-sub").textContent = allA.matches
                ? `${allA.matches} match${allA.matches === 1 ? "" : "es"}`
                : "0 matches";
        }

        // Keep Analytics popup synced
        const bigRing = $("an-big");
        if (bigRing) bigRing.style.setProperty("--p", String(allA.winRate));
        if ($("an-big-pct")) $("an-big-pct").textContent = allA.winRate + "%";
        if ($("an-played")) $("an-played").textContent = allA.matches.toLocaleString("en-US");
        if ($("an-rows")) {
            const rows: [string, string, string | number, number][] = [
                [icHtml("ic-thumb-up"), "Wins", allA.wins, allA.matches ? (allA.wins / allA.matches) * 100 : 0],
                [icHtml("ic-thumb-down"), "Losses", allA.losses, allA.matches ? (allA.losses / allA.matches) * 100 : 0],
                [icHtml("ic-capture"), "Kills", allA.kills, Math.min(100, Number(allA.avgKills) * 25)],
                [icHtml("ic-burst"), "Deaths", allA.deaths, Math.min(100, Number(allA.avgDeaths) * 25)],
                [icHtml("ic-trophy"), "Streak", allA.streak, Math.min(100, allA.streak * 10)],
                [icHtml("ic-medal"), "Rating", allA.rating, Math.min(100, allA.rating)]
            ];
            $("an-rows").innerHTML = rows.map(r => `<div class="an-row"><i>${r[0]}</i><span>${r[1]}</span><b>${r[2]}</b><em><u style="width:${Math.max(0, Math.min(100, r[3]))}%"></u></em></div>`).join("");
        }
        if ($("an-note")) $("an-note").textContent = allA.note;

        // Paint interactive Overall Analytics card inside Profile
        const body = $("prof-an-body");
        if (!body) return;
        document.querySelectorAll("#prof-an-filters [data-afilter]").forEach((b: any) => {
            b.classList.toggle("on", b.dataset.afilter === analyticsFilter);
        });
        if ($("prof-an-updated")) {
            $("prof-an-updated").textContent = `${a.filterLabel} · ${a.matches} match${a.matches === 1 ? "" : "es"}`;
        }
        if ($("prof-an-note")) $("prof-an-note").textContent = a.note;

        const barTotal = Math.max(1, a.wins + a.losses + a.quits + a.completed);
        const wPct = Math.round((a.wins / barTotal) * 100);
        const lPct = Math.round((a.losses / barTotal) * 100);
        const qPct = Math.round((a.quits / barTotal) * 100);
        const cPct = Math.max(0, 100 - wPct - lPct - qPct);
        const hasBarData = a.wins + a.losses + a.quits + a.completed > 0;

        const netSign = a.netCoins > 0 ? "+" : a.netCoins < 0 ? "−" : "";
        const netCls = a.netCoins > 0 ? "pos" : a.netCoins < 0 ? "neg" : "gold";
        const netStr = `${netSign}${Math.abs(a.netCoins).toLocaleString("en-US")}`;
        const maxModeMatches = Math.max(1, ...a.modes.map(m => m.matches));
        const maxBoardMatches = Math.max(1, ...a.boards.map(b => b.matches));

        const modesHtml = a.modes.map(m => {
            const fill = m.matches ? Math.max(8, Math.round((m.matches / maxModeMatches) * 100)) : 0;
            const active = analyticsFilter === m.key ? " active" : "";
            return `<button type="button" class="prof-an-bar-row clickable${active}" data-an-mode="${m.key}">
                <div class="prof-an-bar-top">
                    <span class="prof-an-bar-name">${m.label}</span>
                    <span class="prof-an-bar-val">${m.matches} · ${m.rate}% wins</span>
                </div>
                <div class="prof-an-bar-track"><i style="width:${fill}%"></i></div>
            </button>`;
        }).join("");

        const boardsHtml = a.boards.map(b => {
            const fill = b.matches ? Math.max(8, Math.round((b.matches / maxBoardMatches) * 100)) : 0;
            return `<div class="prof-an-bar-row">
                <div class="prof-an-bar-top">
                    <span class="prof-an-bar-name">${b.label}</span>
                    <span class="prof-an-bar-val">${b.matches} · ${b.rate}% wins</span>
                </div>
                <div class="prof-an-bar-track board"><i style="width:${fill}%"></i></div>
            </div>`;
        }).join("");

        const formHtml = a.recent.length
            ? `<div class="prof-an-form">${a.recent.map(r => `<button type="button" class="prof-an-chip ${r.cls}" data-open-history="1" title="${esc(r.board)} · ${esc(formatMatchTime(r.at))}">${r.code}</button>`).join("")}</div>`
            : `<p class="prof-an-empty">No recent matches in this view.</p>`;

        body.innerHTML = `
            <div class="prof-an-group">
                <div class="prof-an-group-head"><span>Overview</span><small>${a.winRate}% Wins</small></div>
                <div class="prof-an-outcome-bar" aria-label="Match outcomes">
                    ${hasBarData ? `
                        ${a.wins ? `<span class="seg win" style="width:${wPct}%"></span>` : ""}
                        ${a.losses ? `<span class="seg loss" style="width:${lPct}%"></span>` : ""}
                        ${a.quits ? `<span class="seg quit" style="width:${qPct}%"></span>` : ""}
                        ${a.completed ? `<span class="seg done" style="width:${cPct}%"></span>` : ""}
                    ` : `<span class="seg empty" style="width:100%"></span>`}
                </div>
                <div class="prof-an-legend">
                    <span><i class="dot win"></i>Wins ${a.wins}</span>
                    <span><i class="dot loss"></i>Losses ${a.losses}</span>
                    <span><i class="dot quit"></i>Quits ${a.quits}</span>
                </div>
                <div class="prof-an-grid-4">
                    <div class="prof-an-tile"><b>${a.matches}</b><small>Matches</small></div>
                    <div class="prof-an-tile"><b class="pos">${a.wins}</b><small>Wins</small></div>
                    <div class="prof-an-tile"><b class="neg">${a.losses}</b><small>Losses</small></div>
                    <div class="prof-an-tile"><b class="gold">${a.winRate}%</b><small>Rate</small></div>
                </div>
            </div>

            <div class="prof-an-group">
                <div class="prof-an-group-head"><span>Combat</span><small>${a.avgDuration ? `Avg ${formatDuration(a.avgDuration)}` : "Average"}</small></div>
                <div class="prof-an-grid-4">
                    <div class="prof-an-tile"><b>${a.kills}</b><small>Kills</small></div>
                    <div class="prof-an-tile"><b class="neg">${a.deaths}</b><small>Deaths</small></div>
                    <div class="prof-an-tile"><b class="gold">${a.kdRatio}x</b><small>Ratio</small></div>
                    <div class="prof-an-tile"><b class="pos">${a.tokensHome}</b><small>Home</small></div>
                </div>
                <div class="prof-an-subrow">
                    <span>Average Kills <b>${a.avgKills}</b></span>
                    <span>Average Deaths <b>${a.avgDeaths}</b></span>
                    <span>Average Home <b>${a.avgHome}</b></span>
                </div>
            </div>

            <div class="prof-an-group">
                <div class="prof-an-group-head"><span>Coins</span><small>${coinBalanceWord(a.netCoins)}</small></div>
                <div class="prof-an-grid-4">
                    <div class="prof-an-tile"><b class="gold">${a.entryCoins.toLocaleString("en-US")}</b><small>Entry</small></div>
                    <div class="prof-an-tile"><b class="pos">${a.prizeCoins.toLocaleString("en-US")}</b><small>Prize</small></div>
                    <div class="prof-an-tile"><b class="${netCls}">${netStr}</b><small>${coinBalanceWord(a.netCoins)}</small></div>
                    <div class="prof-an-tile"><b class="gold">${a.bestPrize.toLocaleString("en-US")}</b><small>Best</small></div>
                </div>
            </div>

            <div class="prof-an-group">
                <div class="prof-an-group-head"><span>Modes</span><small>Tap to filter</small></div>
                <div class="prof-an-bars">${modesHtml}</div>
            </div>

            <div class="prof-an-group">
                <div class="prof-an-group-head"><span>Boards</span><small>Play share</small></div>
                <div class="prof-an-bars">${boardsHtml}</div>
            </div>

            <div class="prof-an-group">
                <div class="prof-an-group-head"><span>Recent</span><small>Last ${a.recent.length || 0}</small></div>
                ${formHtml}
            </div>
        `;
    }

    function downloadAnalyticsCard(filter: "all" | "friends" | "developer" | "pass" = "all") {
        if (!me) {
            toast("Profile is still loading.");
            return;
        }
        try {
            const a = computeAnalytics(filter);
            const W = 1080;
            const H = 1920; // exact 9:16 portrait ratio
            const canvas = document.createElement("canvas");
            canvas.width = W;
            canvas.height = H;
            const ctx = canvas.getContext("2d");
            if (!ctx) throw new Error("Canvas unavailable");

            const roundRect = (x: number, y: number, w: number, h: number, r: number) => {
                ctx.beginPath();
                ctx.moveTo(x + r, y);
                ctx.arcTo(x + w, y, x + w, y + h, r);
                ctx.arcTo(x + w, y + h, x, y + h, r);
                ctx.arcTo(x, y + h, x, y, r);
                ctx.arcTo(x, y, x + w, y, r);
                ctx.closePath();
            };
            const trimText = (text: string, maxW: number) => {
                let s = String(text || "");
                if (ctx.measureText(s).width <= maxW) return s;
                while (s.length > 1 && ctx.measureText(s + "…").width > maxW) s = s.slice(0, -1);
                return s + "…";
            };

            // Royal navy gradient backdrop
            const bg = ctx.createLinearGradient(0, 0, W, H);
            bg.addColorStop(0, "#102e70");
            bg.addColorStop(0.45, "#081b47");
            bg.addColorStop(1, "#030b20");
            ctx.fillStyle = bg;
            ctx.fillRect(0, 0, W, H);

            ctx.save();
            ctx.fillStyle = "rgba(255, 255, 255, 0.028)";
            for (let sx = -H; sx < W + H; sx += 120) {
                ctx.beginPath();
                ctx.moveTo(sx, 0);
                ctx.lineTo(sx + 54, 0);
                ctx.lineTo(sx + 54 - H * 0.45, H);
                ctx.lineTo(sx - H * 0.45, H);
                ctx.closePath();
                ctx.fill();
            }
            ctx.restore();

            const glow = ctx.createRadialGradient(W / 2, 310, 40, W / 2, 310, 560);
            glow.addColorStop(0, "rgba(255, 214, 64, 0.22)");
            glow.addColorStop(0.55, "rgba(42, 112, 255, 0.14)");
            glow.addColorStop(1, "rgba(0, 0, 0, 0)");
            ctx.fillStyle = glow;
            ctx.fillRect(0, 0, W, H);

            // Outer double gold frame
            ctx.strokeStyle = "rgba(255, 214, 64, 0.72)";
            ctx.lineWidth = 6;
            roundRect(34, 34, W - 68, H - 68, 42);
            ctx.stroke();
            ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
            ctx.lineWidth = 2;
            roundRect(50, 50, W - 100, H - 100, 32);
            ctx.stroke();

            // L-U-D-O brand tiles
            const letters = [
                { ch: "L", bg: "#1874ea", rim: "#8bc5ff" },
                { ch: "U", bg: "#e52d36", rim: "#ff9aa0" },
                { ch: "D", bg: "#15a84b", rim: "#8ff2b3" },
                { ch: "O", bg: "#f7b500", rim: "#ffe78c" }
            ];
            const tileS = 68;
            const tileGap = 14;
            const totalW = letters.length * tileS + (letters.length - 1) * tileGap;
            const startX = (W - totalW) / 2;
            letters.forEach((lt, idx) => {
                const tx = startX + idx * (tileS + tileGap);
                const ty = 72 + (idx % 2 === 0 ? -3 : 3);
                ctx.fillStyle = "rgba(0,0,0,0.35)";
                roundRect(tx, ty + 5, tileS, tileS, 15);
                ctx.fill();
                ctx.fillStyle = lt.bg;
                roundRect(tx, ty, tileS, tileS, 15);
                ctx.fill();
                ctx.strokeStyle = lt.rim;
                ctx.lineWidth = 3.5;
                ctx.stroke();
                ctx.fillStyle = "#ffffff";
                ctx.font = "900 40px 'Lilita One', system-ui, sans-serif";
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.fillText(lt.ch, tx + tileS / 2, ty + tileS / 2 + 2);
            });

            const boxX = 72;
            const boxW = W - 144;
            const padX = 34;

            // Player Hero Card with Win Rate Ring
            const heroY = 166;
            const heroH = 216;
            const heroGrad = ctx.createLinearGradient(0, heroY, 0, heroY + heroH);
            heroGrad.addColorStop(0, "rgba(18, 58, 142, 0.94)");
            heroGrad.addColorStop(1, "rgba(8, 28, 78, 0.97)");
            ctx.fillStyle = heroGrad;
            roundRect(boxX, heroY, boxW, heroH, 28);
            ctx.fill();
            ctx.strokeStyle = "#ffd84d";
            ctx.lineWidth = 3.5;
            ctx.stroke();

            // Avatar initial circle
            const avaX = boxX + 94;
            const avaY = heroY + heroH / 2;
            ctx.beginPath();
            ctx.arc(avaX, avaY, 62, 0, Math.PI * 2);
            ctx.fillStyle = "#1d4ed8";
            ctx.fill();
            ctx.lineWidth = 5;
            ctx.strokeStyle = "#ffd84d";
            ctx.stroke();
            ctx.fillStyle = "#ffe57a";
            ctx.font = "900 58px 'Lilita One', system-ui, sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(initialOf(me.name), avaX, avaY + 3);

            // Player Name + ID + Filter Badge
            const playerPid = me.pid || (user ? pidOf(user.uid) : "----");
            ctx.textAlign = "left";
            ctx.fillStyle = "#ffffff";
            ctx.font = "900 42px 'Lilita One', system-ui, sans-serif";
            ctx.fillText(trimText(me.name || "Player", 480), boxX + 182, heroY + 72);

            ctx.fillStyle = "#a9caff";
            ctx.font = "700 26px system-ui, -apple-system, sans-serif";
            ctx.fillText(`Player ID: ${playerPid}`, boxX + 182, heroY + 120);

            ctx.fillStyle = "rgba(255, 214, 64, 0.2)";
            roundRect(boxX + 182, heroY + 144, 186, 40, 20);
            ctx.fill();
            ctx.strokeStyle = "rgba(255, 214, 64, 0.72)";
            ctx.lineWidth = 1.5;
            ctx.stroke();
            ctx.fillStyle = "#ffe27a";
            ctx.font = "800 20px system-ui, -apple-system, sans-serif";
            ctx.textAlign = "center";
            ctx.fillText(a.filterLabel.toUpperCase(), boxX + 275, heroY + 165);

            // Win Rate ring on right
            const ringX = boxX + boxW - 110;
            const ringY = heroY + heroH / 2;
            const ringR = 68;
            ctx.beginPath();
            ctx.arc(ringX, ringY, ringR, 0, Math.PI * 2);
            ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
            ctx.lineWidth = 14;
            ctx.stroke();
            if (a.winRate > 0) {
                const startA = -Math.PI / 2;
                const endA = startA + (Math.PI * 2 * a.winRate) / 100;
                ctx.beginPath();
                ctx.arc(ringX, ringY, ringR, startA, endA);
                ctx.strokeStyle = "#ffd84d";
                ctx.lineWidth = 14;
                ctx.lineCap = "round";
                ctx.stroke();
            }
            ctx.textAlign = "center";
            ctx.fillStyle = "#ffffff";
            ctx.font = "900 38px 'Lilita One', system-ui, sans-serif";
            ctx.fillText(`${a.winRate}%`, ringX, ringY - 8);
            ctx.fillStyle = "#b7d4ff";
            ctx.font = "700 18px system-ui, -apple-system, sans-serif";
            ctx.fillText("WINS", ringX, ringY + 26);

            const drawCard = (y: number, h: number, title: string, rightLabel?: string) => {
                ctx.fillStyle = "rgba(8, 28, 76, 0.92)";
                roundRect(boxX, y, boxW, h, 24);
                ctx.fill();
                ctx.strokeStyle = "rgba(105, 162, 255, 0.44)";
                ctx.lineWidth = 2;
                ctx.stroke();

                ctx.textAlign = "left";
                ctx.fillStyle = "#ffd84d";
                ctx.font = "800 28px 'Lilita One', system-ui, sans-serif";
                ctx.fillText(title.toUpperCase(), boxX + padX, y + 32);

                if (rightLabel) {
                    ctx.textAlign = "right";
                    ctx.fillStyle = "#a9caff";
                    ctx.font = "700 22px system-ui, -apple-system, sans-serif";
                    ctx.fillText(rightLabel, boxX + boxW - padX, y + 32);
                }

                ctx.strokeStyle = "rgba(255, 214, 64, 0.25)";
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.moveTo(boxX + padX, y + 54);
                ctx.lineTo(boxX + boxW - padX, y + 54);
                ctx.stroke();
            };

            const drawStatGrid = (y: number, items: { label: string; value: string; col: string }[]) => {
                const gap = 16;
                const tw = (boxW - padX * 2 - gap * (items.length - 1)) / items.length;
                items.forEach((it, i) => {
                    const tx = boxX + padX + i * (tw + gap);
                    ctx.fillStyle = "rgba(4, 15, 42, 0.58)";
                    roundRect(tx, y, tw, 96, 16);
                    ctx.fill();
                    ctx.strokeStyle = "rgba(130, 175, 255, 0.2)";
                    ctx.lineWidth = 1.5;
                    ctx.stroke();
                    ctx.textAlign = "center";
                    ctx.fillStyle = it.col;
                    ctx.font = "900 34px 'Lilita One', system-ui, sans-serif";
                    ctx.fillText(trimText(it.value, tw - 16), tx + tw / 2, y + 38);
                    ctx.fillStyle = "#b7d4ff";
                    ctx.font = "700 20px system-ui, -apple-system, sans-serif";
                    ctx.fillText(it.label, tx + tw / 2, y + 72);
                });
            };

            // 1. OVERVIEW
            let curY = 408;
            drawCard(curY, 240, "Overview", `${a.matches} Matches`);
            const barX = boxX + padX;
            const barW = boxW - padX * 2;
            const barY = curY + 70;
            const barH = 26;
            const barTotal = Math.max(1, a.wins + a.losses + a.quits + a.completed);
            ctx.fillStyle = "rgba(255,255,255,0.1)";
            roundRect(barX, barY, barW, barH, 13);
            ctx.fill();
            ctx.save();
            roundRect(barX, barY, barW, barH, 13);
            ctx.clip();
            let bx = barX;
            const segs = [
                { val: a.wins, col: "#38d973" },
                { val: a.losses, col: "#ff5c6c" },
                { val: a.quits, col: "#94a3b8" },
                { val: a.completed, col: "#38bdf8" }
            ];
            segs.forEach(sg => {
                if (!sg.val) return;
                const sw = (sg.val / barTotal) * barW;
                ctx.fillStyle = sg.col;
                ctx.fillRect(bx, barY, sw + 1, barH);
                bx += sw;
            });
            ctx.restore();
            drawStatGrid(curY + 114, [
                { label: "Matches", value: String(a.matches), col: "#ffffff" },
                { label: "Wins", value: String(a.wins), col: "#4ef086" },
                { label: "Losses", value: String(a.losses), col: "#ff8490" },
                { label: "Streak", value: String(a.streak), col: "#ffd84d" }
            ]);

            // 2. COMBAT
            curY += 264;
            drawCard(curY, 224, "Combat", a.avgDuration ? `Average ${formatDuration(a.avgDuration)}` : "Performance");
            drawStatGrid(curY + 74, [
                { label: "Kills", value: String(a.kills), col: "#7cc8ff" },
                { label: "Deaths", value: String(a.deaths), col: "#ff9ca6" },
                { label: "Ratio", value: `${a.kdRatio}x`, col: "#ffd84d" },
                { label: "Home", value: String(a.tokensHome), col: "#4ef086" }
            ]);
            ctx.textAlign = "center";
            ctx.fillStyle = "#b7d4ff";
            ctx.font = "600 22px system-ui, -apple-system, sans-serif";
            ctx.fillText(`Average Kills: ${a.avgKills}   ·   Average Deaths: ${a.avgDeaths}   ·   Rating: ${a.rating}`, W / 2, curY + 196);

            // 3. COINS
            curY += 248;
            const netSign = a.netCoins > 0 ? "+" : a.netCoins < 0 ? "−" : "";
            const netStr = `${netSign}${Math.abs(a.netCoins).toLocaleString("en-US")}`;
            drawCard(curY, 192, "Coins", coinBalanceWord(a.netCoins));
            drawStatGrid(curY + 74, [
                { label: "Entry", value: a.entryCoins.toLocaleString("en-US"), col: "#ffd84d" },
                { label: "Prize", value: a.prizeCoins.toLocaleString("en-US"), col: "#4ef086" },
                { label: coinBalanceWord(a.netCoins), value: netStr, col: a.netCoins > 0 ? "#4ef086" : a.netCoins < 0 ? "#ff6e7c" : "#ffffff" },
                { label: "Best", value: a.bestPrize.toLocaleString("en-US"), col: "#ffd84d" }
            ]);

            // 4. MODES
            curY += 216;
            drawCard(curY, 240, "Modes", "All History");
            const maxMode = Math.max(1, ...a.modes.map(m => m.matches));
            a.modes.forEach((m, idx) => {
                const ry = curY + 78 + idx * 52;
                ctx.textAlign = "left";
                ctx.fillStyle = "#eef4ff";
                ctx.font = "700 24px system-ui, -apple-system, sans-serif";
                ctx.fillText(m.label, boxX + padX, ry + 12);
                ctx.textAlign = "right";
                ctx.fillStyle = "#ffe27a";
                ctx.font = "800 22px system-ui, -apple-system, sans-serif";
                ctx.fillText(`${m.matches} · ${m.rate}% wins`, boxX + boxW - padX, ry + 12);
                const trY = ry + 30;
                ctx.fillStyle = "rgba(255,255,255,0.1)";
                roundRect(barX, trY, barW, 12, 6);
                ctx.fill();
                if (m.matches > 0) {
                    ctx.fillStyle = "#38bdf8";
                    roundRect(barX, trY, Math.max(24, (m.matches / maxMode) * barW), 12, 6);
                    ctx.fill();
                }
            });

            // 5. BOARDS
            curY += 264;
            drawCard(curY, 240, "Boards", a.filterLabel);
            const maxBoard = Math.max(1, ...a.boards.map(b => b.matches));
            a.boards.forEach((b, idx) => {
                const ry = curY + 78 + idx * 52;
                ctx.textAlign = "left";
                ctx.fillStyle = "#eef4ff";
                ctx.font = "700 24px system-ui, -apple-system, sans-serif";
                ctx.fillText(b.label, boxX + padX, ry + 12);
                ctx.textAlign = "right";
                ctx.fillStyle = "#4ef086";
                ctx.font = "800 22px system-ui, -apple-system, sans-serif";
                ctx.fillText(`${b.matches} · ${b.rate}% wins`, boxX + boxW - padX, ry + 12);
                const trY = ry + 30;
                ctx.fillStyle = "rgba(255,255,255,0.1)";
                roundRect(barX, trY, barW, 12, 6);
                ctx.fill();
                if (b.matches > 0) {
                    ctx.fillStyle = "#4ef086";
                    roundRect(barX, trY, Math.max(24, (b.matches / maxBoard) * barW), 12, 6);
                    ctx.fill();
                }
            });

            // 6. FORM (Recent 10)
            curY += 264;
            drawCard(curY, 134, "Recent", `Last ${a.recent.length}`);
            if (a.recent.length > 0) {
                const chipS = 64;
                const chipGap = 14;
                const rowW = a.recent.length * chipS + (a.recent.length - 1) * chipGap;
                let cx = (W - rowW) / 2;
                const cy = curY + 64;
                a.recent.forEach(r => {
                    const col = r.cls === "win" ? "#22c55e" : r.cls === "loss" ? "#ef4444" : r.cls === "quit" ? "#64748b" : "#38bdf8";
                    ctx.fillStyle = col;
                    roundRect(cx, cy, chipS, 50, 12);
                    ctx.fill();
                    ctx.fillStyle = "#ffffff";
                    ctx.font = "900 28px 'Lilita One', system-ui, sans-serif";
                    ctx.textAlign = "center";
                    ctx.textBaseline = "middle";
                    ctx.fillText(r.code, cx + chipS / 2, cy + 27);
                    cx += chipS + chipGap;
                });
            } else {
                ctx.textAlign = "center";
                ctx.fillStyle = "#9ec1ff";
                ctx.font = "600 24px system-ui, -apple-system, sans-serif";
                ctx.fillText("Play a match to track recent form", W / 2, curY + 94);
            }

            // Footer
            const footY = H - 96;
            ctx.strokeStyle = "rgba(255, 214, 64, 0.38)";
            ctx.lineWidth = 2.5;
            ctx.beginPath();
            ctx.moveTo(110, footY - 34);
            ctx.lineTo(W - 110, footY - 34);
            ctx.stroke();

            ctx.textAlign = "center";
            ctx.fillStyle = "#ffd84d";
            ctx.font = "900 32px 'Lilita One', system-ui, sans-serif";
            ctx.fillText("LUDO PLAYER ANALYTICS", W / 2, footY + 4);
            ctx.fillStyle = "#b7d4ff";
            ctx.font = "600 24px system-ui, -apple-system, sans-serif";
            ctx.fillText(formatMatchTime(Date.now()), W / 2, footY + 40);

            const dt = new Date();
            const dateSlug = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
            const fileName = `ludo-analytics-${filter}-${dateSlug}.png`;
            const triggerDownload = (url: string, revoke: boolean) => {
                const link = document.createElement("a");
                link.href = url;
                link.download = fileName;
                document.body.appendChild(link);
                link.click();
                link.remove();
                if (revoke) setTimeout(() => URL.revokeObjectURL(url), 1500);
                toast("Analytics downloaded as image");
            };
            if (canvas.toBlob) {
                canvas.toBlob(blob => {
                    if (blob) triggerDownload(URL.createObjectURL(blob), true);
                    else triggerDownload(canvas.toDataURL("image/png"), false);
                }, "image/png");
            } else {
                triggerDownload(canvas.toDataURL("image/png"), false);
            }
        } catch (err) {
            console.warn("[analytics:download]", err);
            toast("Could not create analytics image. Please try again.");
        }
    }

    function presetArt(id: string) {
        const n = Number(id.slice(1)) - 1;
        const bg = ["#1f6fd0", "#e0567a", "#2a9d6f", "#8a4fd0", "#e08a1f", "#2bb3c0", "#c0463f", "#4b5bd0"][n];
        let art;
        if (id[0] === "n") {
            const petal = ["#ffd23f", "#ff7ab8", "#ffffff", "#ff8a3d", "#c99bff", "#ff5a5f", "#9fe8ff", "#d6ff6b"][n];
            art = [0, 45, 90, 135, 180, 225, 270, 315].map(r => `<ellipse cx="50" cy="26" rx="11" ry="22" fill="${petal}" transform="rotate(${r} 50 50)"/>`).join("")
                + `<circle cx="50" cy="50" r="17" fill="#8a4b14"/>`;
        } else {
            const skin = ["#f6c7a0", "#d99a6c", "#ffd9b8", "#a86b45"][n % 4];
            const hair = ["#2b1a12", "#5a3218", "#111111", "#c98a3a"][(n + 1) % 4];
            const shirt = ["#ffd23f", "#f4f4f4", "#ff6b4a", "#35d21f"][(n + 2) % 4];
            art = (id[0] === "f" ? `<path d="M20 88C14 30 30 12 50 12s36 18 30 76Z" fill="${hair}"/>` : "")
                + `<path d="M16 100c2-36 66-36 68 0Z" fill="${shirt}"/><ellipse cx="50" cy="48" rx="23" ry="26" fill="${skin}"/>`
                + (id[0] === "f" ? `<path d="M27 46C24 14 76 14 73 46 62 42 52 34 48 28 44 38 36 44 27 46Z" fill="${hair}"/>`
                    : `<path d="M26 44C20 10 82 8 74 44 70 30 60 30 50 30S30 32 26 44Z" fill="${hair}"/>`)
                + `<circle cx="41" cy="49" r="3.5" fill="#1a1a1a"/><circle cx="59" cy="49" r="3.5" fill="#1a1a1a"/><path d="M41 62q9 8 18 0" fill="none" stroke="#7a2a1a" stroke-width="3" stroke-linecap="round"/>`
                + (n % 3 === 2 ? `<g fill="none" stroke="#222" stroke-width="2"><circle cx="41" cy="49" r="8"/><circle cx="59" cy="49" r="8"/><path d="M49 49h2"/></g>` : "")
                + (n % 4 === 3 ? `<path d="M25 32q25-34 50 0Z" fill="#e0222a"/><rect x="24" y="29" width="62" height="7" rx="3" fill="#a50d14"/>` : "");
        }
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="${bg}"/>${art}</svg>`;
        return "data:image/svg+xml," + encodeURIComponent(svg);
    }

    function pictureUrl(value: string, _explicitPhoto?: string) {
        if (value && value.startsWith("data:")) return value;
        if (value && /^[mfn][1-8]$/.test(value)) return presetArt(value);
        return "";
    }

    let draft = "";

    function paintPicker() {
        const typed = $("edit-name") ? $("edit-name").value : "";
        const letter = initialOf(typed || (me ? me.name : "Player"));
        const hasPhoto = draft.startsWith("data:");
        let html = `<button type="button" class="pic add-photo-btn" data-add aria-label="Add photo"><span>+</span><small>${hasPhoto ? "Change Photo" : "Add Photo"}</small></button>`;
        if (hasPhoto) {
            html += `<div class="pic picked" style='background-image:url("${draft}")' aria-label="Uploaded photo"></div>`;
            html += `<button type="button" class="pic clear-photo-btn" data-clear aria-label="Use name initial"><span>${esc(letter)}</span><small>Use Initial</small></button>`;
        } else {
            html += `<div class="pic initial-preview picked" aria-label="Default initial"><span>${esc(letter)}</span><small>Default Initial</small></div>`;
        }
        $("pics").innerHTML = html;
        const editAva = $("edit-avatar");
        if (editAva) {
            editAva.style.backgroundImage = hasPhoto ? `url("${draft}")` : "";
            editAva.textContent = hasPhoto ? "" : letter;
        }
    }

    function editing(on: boolean) {
        show("edit-view", on);
        show("stats-view", !on);
        $("stats-title").textContent = on ? "EDIT PROFILE" : "PROFILE";
    }

    function openEdit() {
        if (!me) return;
        draft = me.avatar && String(me.avatar).startsWith("data:") ? me.avatar : "";
        $("edit-name").value = me.name;
        paintPicker();
        editing(true);
    }

    function readPhoto(file: File | undefined) {
        if (!file) return;
        const img = new Image();
        img.onload = () => {
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 128;
            const side = Math.min(img.width, img.height);
            canvas.getContext("2d")!.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 128, 128);
            URL.revokeObjectURL(img.src);
            draft = canvas.toDataURL("image/jpeg", .8);
            paintPicker();
        };
        img.onerror = () => toast("Could not open that picture.");
        img.src = URL.createObjectURL(file);
    }

    async function saveProfile(changes: Record<string, any>): Promise<boolean> {
        if (!user || !me) return false;
        const oldName = normalizePlayerName(me.name) || "Player";
        const oldKey = nameKeyOf(oldName);
        const requestedName = typeof changes.name === "string" ? normalizePlayerName(changes.name) : "";
        const renaming = Boolean(requestedName && requestedName !== oldName);

        if (!offlineMode && renaming) {
            try {
                const res = await apiFetch("/api/profile", {
                    method: "PUT",
                    body: JSON.stringify(changes)
                });
                const newName = normalizePlayerName(res.user?.name || requestedName) || oldName;
                migrateLocalProfileKey(oldKey, newName, user.uid);
                user.name = newName;
                if (res.developer) applyDeveloperPayload(res.developer);
                if (res.user) applySelfUser(res.user);
                return true;
            } catch (e: any) {
                if (e?.status) {
                    if (e.data?.user) applySelfUser(e.data.user);
                    toast(e?.message || "Could not rename profile.");
                    return false;
                }
                offlineMode = true;
                localAuthoritative = true;
            }
        }

        if (renaming) {
            const newName = requestedName || oldName;
            me.nameHistory = appendNameHistory(me.nameHistory, oldName, newName);
            migrateLocalProfileKey(oldKey, newName, user.uid);
        }

        Object.assign(me, changes);
        if (changes.name && user) user.name = changes.name;
        applySelfUser(me);
        if (offlineMode) return true;

        try {
            const res = await apiFetch("/api/profile", {
                method: "PUT",
                body: JSON.stringify(changes)
            });
            if (res && res.developer) applyDeveloperPayload(res.developer);
            if (!localAuthoritative && res && res.user) applySelfUser(res.user);
            return true;
        } catch (e: any) {
            if (!e?.status) return true;
            toast(e?.message || "Could not save. Try again.");
            return false;
        }
    }

    async function saveEdit() {
        const name = normalizePlayerName($("edit-name").value);
        if (!name) { toast("Enter your name"); return; }
        const oldName = normalizePlayerName(me?.name) || "Player";
        const renamed = name !== oldName;
        const next: Record<string, any> = {
            name,
            avatar: draft.startsWith("data:") ? draft : ""
        };
        const changes: Record<string, any> = {};
        Object.keys(next).forEach(k => { if (next[k] !== (me[k] ?? "")) changes[k] = next[k]; });
        if (Object.keys(changes).length) {
            const btn = $("btn-continue");
            setBtnBusy(btn, true, "Saving...");
            let ok = false;
            try {
                ok = await saveProfile(changes);
            } finally {
                setBtnBusy(btn, false);
            }
            if (!ok) return;
        }
        editing(false);
        toast(renamed ? "Name changed" : "Profile saved");
    }

    let PRIZES: { type: "coins" | "gems"; amount: number }[] = [
        { type: "coins", amount: 500 },
        { type: "gems", amount: 300 },
        { type: "coins", amount: 1500 },
        { type: "gems", amount: 350 },
        { type: "coins", amount: 1000 },
        { type: "gems", amount: 450 },
        { type: "coins", amount: 5000 },
        { type: "gems", amount: 550 },
        { type: "coins", amount: 800 },
        { type: "gems", amount: 750 },
        { type: "coins", amount: 1200 },
        { type: "gems", amount: 1200 },
        { type: "coins", amount: 2500 },
        { type: "gems", amount: 600 },
        { type: "coins", amount: 3000 },
        { type: "gems", amount: 900 }
    ];
    const SPIN_WAIT = 3600000;
    let spinning = false, wheelTurn = 0;

    function applyEconomy(eco: any) {
        if (!eco || typeof eco !== "object") return;
        if (Array.isArray(eco.rewards) && eco.rewards.length === 7) {
            REWARDS = eco.rewards.map((r: any) => ({
                type: (r.type === "gems" || r.type === "spins" ? r.type : "coins") as "coins" | "gems" | "spins",
                amount: Math.max(1, Number(r.amount) || 0)
            }));
        }
        if (Array.isArray(eco.prizes) && eco.prizes.length === 16) {
            PRIZES = eco.prizes.map((p: any) => ({
                type: (p.type === "gems" ? "gems" : "coins") as "coins" | "gems",
                amount: Math.max(1, Number(p.amount) || 0)
            }));
            drawWheel();
        }
        if (typeof eco.inviteHost === "number" && eco.inviteHost > 0) INVITE_HOST = eco.inviteHost;
        if (typeof eco.inviteJoin === "number" && eco.inviteJoin > 0) INVITE_JOIN = eco.inviteJoin;
        document.querySelectorAll("[data-inv]").forEach((el: any) => {
            el.textContent = (el.dataset.inv === "host" ? INVITE_HOST : INVITE_JOIN).toLocaleString("en-US");
        });
        paintBonus();
        paintGoals();
    }

    function showWonBanner(amount: number | string, type: "coins" | "gems" = "coins") {
        const numeric = typeof amount === "number" ? amount : Number(String(amount).replace(/,/g, ""));
        $("won-amount").textContent = Number.isFinite(numeric) ? numeric.toLocaleString("en-US") : String(amount);
        const useEl = $("won-icon-use");
        if (useEl) useEl.setAttribute("href", type === "gems" ? "#i-gems" : "#i-coins");
        if ($("won-label")) $("won-label").textContent = type === "gems" ? "DIAMONDS" : "COINS";
    }

    function updateTasksBadge(goalsCount: number, bonusCount = 0) {
        const g = Math.max(0, Math.floor(Number(goalsCount) || 0));
        const b = Math.max(0, Math.floor(Number(bonusCount) || 0));
        const total = g + b;
        const setBadge = (id: string, n: number, label: string) => {
            const el = $(id);
            if (!el) return;
            el.textContent = String(n);
            el.classList.toggle("hidden", n <= 0);
            el.setAttribute("aria-label", label);
        };
        setBadge("nav-tasks-badge", total, `${total} task${total === 1 ? "" : "s"} ready to claim`);
        setBadge("goals-open-badge", g, `${g} goal${g === 1 ? "" : "s"} ready to claim`);
        setBadge("bonus-open-badge", b, `${b} daily bonus ready to claim`);
    }

    function paintGoals() {
        if (!me) { updateTasksBadge(0, 0); return; }
        if (!$("goals-list")) return;
        const state = normalizeGoals(me.goals);
        document.querySelectorAll("#goals-tabs [data-gperiod]").forEach((b: any) => {
            const on = b.dataset.gperiod === activeGoalPeriod;
            b.classList.toggle("on", on);
            b.setAttribute("aria-selected", String(on));
        });

        const bonusReady = bonusState().claimed ? 0 : 1;
        let goalsReady = 0;
        (["day", "week", "month"] as GoalPeriod[]).forEach(p => {
            const bucket = state[p];
            GOALS_DEF[p].forEach(g => {
                if ((bucket[g.metric] || 0) >= g.target && !bucket.claimed.includes(g.id)) goalsReady++;
            });
        });
        updateTasksBadge(goalsReady, bonusReady);

        const bucket = state[activeGoalPeriod];
        const defs = GOALS_DEF[activeGoalPeriod];
        let doneInTab = 0;
        let claimedInTab = 0;
        $("goals-list").innerHTML = defs.map((g, idx) => {
            const val = Math.min(g.target, bucket[g.metric] || 0);
            const pct = Math.round(val / g.target * 100);
            const claimed = bucket.claimed.includes(g.id);
            const claimable = val >= g.target && !claimed;
            if (claimed || claimable) doneInTab++;
            if (claimed) claimedInTab++;
            const typeCls = g.type === "gems" ? "is-gems" : "is-coins";
            const stateCls = claimed ? " is-done" : claimable ? " is-claimable" : "";
            const amt = g.amount.toLocaleString("en-US");
            const num = String(idx + 1).padStart(2, "0");
            const actionHtml = claimed
                ? `<span class="trow-claimed" aria-label="Claimed"><svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><path d="M4.5 10.5l3.5 3.5 7.5-8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>Claimed</span>`
                : claimable
                    ? `<button type="button" class="trow-claim-btn" data-claim-goal="${g.id}">Claim</button>`
                    : `<span class="trow-count">${val.toLocaleString("en-US")} / ${g.target.toLocaleString("en-US")}</span>`;
            return `<div class="trow ${typeCls}${stateCls}" role="listitem" data-goal-id="${g.id}">
                <span class="trow-idx" aria-hidden="true">${num}</span>
                <div class="trow-main">
                    <div class="trow-title-row">
                        <span class="trow-title">${esc(g.label)}</span>
                        <span class="trow-reward ${typeCls}">
                            <svg aria-hidden="true"><use href="#i-${g.type}"/></svg>
                            <b>+${amt}</b>
                        </span>
                    </div>
                    <div class="trow-track" aria-hidden="true"><i style="width:${pct}%"></i></div>
                </div>
                <div class="trow-side">${actionHtml}</div>
            </div>`;
        }).join("");

        if ($("goals-meta")) {
            $("goals-meta").textContent = `${claimedInTab} / ${defs.length} Claimed`;
        }
        if ($("goals-summary")) {
            let goalClaimTotal = 0;
            (["day", "week", "month"] as GoalPeriod[]).forEach(p => {
                const bk = state[p];
                GOALS_DEF[p].forEach(g => {
                    if ((bk[g.metric] || 0) >= g.target && !bk.claimed.includes(g.id)) goalClaimTotal++;
                });
            });
            const pName = activeGoalPeriod === "day" ? "Daily" : activeGoalPeriod === "week" ? "Weekly" : "Monthly";
            $("goals-summary").textContent = goalClaimTotal
                ? `${goalClaimTotal} reward${goalClaimTotal === 1 ? "" : "s"} to claim`
                : `${pName} · ${claimedInTab}/${defs.length} claimed`;
        }
        const topFill = $("goals-top-fill");
        if (topFill) {
            topFill.style.width = `${Math.round((doneInTab / Math.max(1, defs.length)) * 100)}%`;
        }
    }

    let claimingGoal = false;
    async function claimGoal(goalId: string) {
        if (!me || !user || claimingGoal) return;
        const g = GOALS_DEF[activeGoalPeriod].find(x => x.id === goalId);
        if (!g) return;
        claimingGoal = true;
        const goalBtn = document.querySelector(`[data-claim-goal="${CSS.escape ? CSS.escape(goalId) : goalId}"]`) as HTMLButtonElement | null;
        if (goalBtn) setBtnBusy(goalBtn, true, "...");
        try {
            if (localAuthoritative || offlineMode) {
                const goals = normalizeGoals(me.goals);
                const bucket = goals[activeGoalPeriod];
                if ((bucket[g.metric] || 0) < g.target || bucket.claimed.includes(g.id)) return;
                bucket.claimed.push(g.id);
                me.goals = goals;
                me[g.type] = (Number(me[g.type]) || 0) + g.amount;
                applySelfUser(me);
                SFX.play("coin");
                toast(`+${g.amount} ${g.type === "gems" ? "diamonds" : g.type}`);
                queueRewardPopup({
                    ribbon: "REWARD CLAIMED!",
                    title: g.label,
                    subtitle: "Task reward added to your balance",
                    type: g.type,
                    amount: g.amount
                });
                if (!offlineMode) {
                    apiFetch("/api/goals/claim", {
                        method: "POST",
                        body: JSON.stringify({ period: activeGoalPeriod, goalId })
                    }).catch(() => {});
                }
                return;
            }
            const res = await apiFetch("/api/goals/claim", {
                method: "POST",
                body: JSON.stringify({ period: activeGoalPeriod, goalId })
            });
            if (res.user) applySelfUser(res.user);
            SFX.play("coin");
            toast(`+${g.amount} ${g.type === "gems" ? "diamonds" : g.type}`);
            queueRewardPopup({
                ribbon: "REWARD CLAIMED!",
                title: g.label,
                subtitle: "Task reward added to your balance",
                type: g.type,
                amount: g.amount
            });
        } catch (e: any) {
            toast(e?.message || "Could not claim goal reward.");
        } finally {
            claimingGoal = false;
            if (goalBtn && goalBtn.isConnected) setBtnBusy(goalBtn, false);
        }
    }

    function drawWheel() {
        const at = (deg: number, r: number) => [Math.sin(deg * Math.PI / 180) * r, -Math.cos(deg * Math.PI / 180) * r].map(v => v.toFixed(2)).join(" ");
        const slices = PRIZES.map((p, i) => {
            const a = i * 22.5;
            const fill = p.type === "gems" ? "#13b5ea" : (i % 2 ? "#1262e0" : "#ffd90f");
            const icon = p.type === "gems" ? "#ic-gem" : "#ic-coin";
            const label = String(p.amount);
            const isYellow = fill === "#ffd90f";
            const txtCls = isYellow ? "w-txt-dark" : "w-txt-light";
            return `<path d="M0 0L${at(a, 86)}A86 86 0 0 1 ${at(a + 22.5, 86)}Z" fill="${fill}" stroke="#fff3a0" stroke-width=".6"/>`
                + `<g transform="rotate(${a + 11.25})"><use href="${icon}" x="-6.25" y="-83" width="12.5" height="12.5"/><text class="${txtCls}" transform="translate(0 -47.5) rotate(90)" text-anchor="middle" dominant-baseline="central">${label}</text></g>`;
        }).join("");
        const lights = Array.from({ length: 16 }, (_, i) => `<circle cx="${at(i * 22.5, 92.5).split(" ")[0]}" cy="${at(i * 22.5, 92.5).split(" ")[1]}" r="2.6" fill="#fff"/>`).join("");
        $("wheel").innerHTML = `<circle r="98" fill="#e8a200"/><circle r="95" fill="#ffe21f"/>${slices}<circle r="86" fill="none" stroke="#b97800" stroke-width="2"/>${lights}`;
    }

    const freeAt = () => me && me.freeAt ? toMillis(me.freeAt) + SPIN_WAIT : 0;
    const freeReady = () => Date.now() >= freeAt();
    const canSpin = () => !!me && (me.spinPending || freeReady() || (Number(me.spins) || 0) > 0);
    const spinLeftSecs = () => Math.max(0, Math.ceil((freeAt() - Date.now()) / 1000));
    function formatSpinClock(left: number) {
        const two = (n: number) => String(n).padStart(2, "0");
        return `${two(Math.floor(left / 3600))}:${two(Math.floor(left % 3600 / 60))}:${two(left % 60)}`;
    }
    function notifySpinWait() {
        const left = spinLeftSecs();
        SFX.play("bad");
        toast(left
            ? `Come back later when the spin wheel resets (${formatSpinClock(left)})`
            : "Come back later when the spin wheel resets");
    }

    let lastSpinPaintSig = "";
    function paintSpin() {
        if (document.hidden || !me || !$("spin-next") || !$("spin-label") || !$("btn-wheel")) return;
        const left = spinLeftSecs();
        const clock = formatSpinClock(left);
        const bonusSpins = Math.max(0, Number(me.spins) || 0);
        const locked = !spinning && !canSpin();
        const showBonusText = bonusSpins > 0 && !freeReady() && !me.spinPending;
        const sig = `${clock}|${bonusSpins}|${locked}|${spinning}|${showBonusText}`;
        if (sig === lastSpinPaintSig) return;
        lastSpinPaintSig = sig;
        const spinNextEl = $("spin-next");
        const spinNextTextEl = $("spin-next-text") || spinNextEl;
        const isFreeReadyBanner = !spinning && !showBonusText && !left;
        if (spinning) {
            spinNextTextEl.textContent = "Spinning...";
            $("spin-label").textContent = "...";
        } else if (showBonusText) {
            spinNextTextEl.textContent = `${bonusSpins} Bonus Spin${bonusSpins === 1 ? "" : "s"} · Next Free ${clock}`;
            $("spin-label").textContent = `SPIN (${bonusSpins})`;
        } else {
            spinNextTextEl.textContent = left ? `Next Spin ${clock}` : "Free Spin Ready!";
            $("spin-label").textContent = left ? clock : "SPIN";
        }
        spinNextEl.classList.toggle("is-ready", isFreeReadyBanner);
        $("btn-wheel").disabled = spinning;
        $("btn-wheel").classList.toggle("cooldown", locked);
        $("btn-wheel").setAttribute("aria-disabled", String(spinning || locked));
        const ready = !spinning && canSpin();
        if ($("btn-spin")) {
            $("btn-spin").classList.toggle("cooldown", locked);
            $("btn-spin").classList.toggle("is-ready", ready);
            $("btn-spin").setAttribute("aria-disabled", String(locked));
        }
        show("spin-ready-arrow", ready);
        show("tap-hint", ready);
        if ($("spin-back")) show("spin-back", !spinning);
    }
    setInterval(paintSpin, 1000);

    function openSpin(restoring = false) {
        if (!me) return;
        if (!spinning && !canSpin()) {
            if (!restoring) notifySpinWait();
            return;
        }
        show("spin-wheel-view", true);
        show("spin-won", false);
        paintSpin();
        show("popup-spin", true);
    }

    async function spin() {
        if (spinning || !user) return;
        if (!canSpin()) {
            notifySpinWait();
            return;
        }
        spinning = true;
        show("spin-wheel-view", true);
        show("spin-won", false);
        paintSpin();
        try {
            if (localAuthoritative || offlineMode) {
                const now = Date.now();
                const nextType: "coins" | "gems" = me.lastSpinType === "coins" ? "gems" : "coins";
                const matchingIndices = PRIZES.map((p, idx) => (p.type === nextType ? idx : -1)).filter(idx => idx >= 0);
                const index = me.spinPending && typeof me.pendingSpinIndex === "number"
                    ? me.pendingSpinIndex % PRIZES.length
                    : matchingIndices[Math.floor(Math.random() * matchingIndices.length)];
                const usedFree = !me.spinPending ? freeReady() : Boolean(me.pendingSpinUsedFree);
                if (!me.spinPending && !usedFree) {
                    me.spins = Math.max(0, (Number(me.spins) || 0) - 1);
                }
                me.spinAt = now;
                me.spinPending = true;
                me.pendingSpinIndex = index;
                me.pendingSpinUsedFree = usedFree;
                applySelfUser(me);

                const target = (360 - (index * 22.5 + 11.25)) % 360;
                wheelTurn += 1800 + (target - wheelTurn % 360 + 360) % 360;
                $("wheel").style.transform = `rotate(${wheelTurn}deg)`;
                SFX.play("spin");
                await new Promise(done => setTimeout(done, 4300));

                const prize = PRIZES[index];
                me[prize.type] = (Number(me[prize.type]) || 0) + prize.amount;
                me.lastSpinType = prize.type;
                if (usedFree) me.freeAt = Date.now();
                me.spinPending = false;
                me.pendingSpinIndex = null;
                me.pendingSpinUsedFree = false;
                me.goals = bumpGoals({ spins: 1 });
                applySelfUser(me);
                showWonBanner(prize.amount, prize.type);
                show("spin-wheel-view", false);
                show("spin-won", true);
                SFX.play("win");
                return;
            }
            setBtnBusy($("btn-wheel"), true);
            let started: any;
            try {
                started = await apiFetch("/api/spin/start", { method: "POST" });
            } finally {
                setBtnBusy($("btn-wheel"), false);
            }
            if (started.user) applySelfUser(started.user);
            const index = Number(started.index) % PRIZES.length;

            const target = (360 - (index * 22.5 + 11.25)) % 360;
            wheelTurn += 1800 + (target - wheelTurn % 360 + 360) % 360;
            $("wheel").style.transform = `rotate(${wheelTurn}deg)`;
            SFX.play("spin");
            await new Promise(done => setTimeout(done, 4300));

            const finished = await apiFetch("/api/spin/finish", { method: "POST" });
            if (finished.user) applySelfUser(finished.user);
            const prize = finished.prize || PRIZES[index];
            showWonBanner(prize.amount, prize.type);
            show("spin-wheel-view", false);
            show("spin-won", true);
            SFX.play("win");
        } catch (e: any) {
            console.warn("[spin]", e);
            toast(e?.message || "Could not spin. Check your connection.");
        } finally {
            spinning = false;
            setBtnBusy($("btn-wheel"), false);
            paintSpin();
        }
    }

    const settings: Record<string, boolean> = { music: true, sound: true };
    try {
        const saved = localStorage.getItem("ludo-settings");
        if (saved) {
            const parsed = JSON.parse(saved);
            if (parsed && typeof parsed === "object") {
                if (typeof parsed.music === "boolean") settings.music = parsed.music;
                if (typeof parsed.sound === "boolean") settings.sound = parsed.sound;
            }
        }
    } catch (e) { /* storage blocked */ }

    function applySettingsObj(s: any) {
        if (!s || typeof s !== "object") return;
        settings.music = s.music !== false;
        settings.sound = s.sound !== false;
        try { localStorage.setItem("ludo-settings", JSON.stringify(settings)); } catch (e) { /* storage blocked */ }
        paintSettings();
        SFX.sync();
    }

    const findSoundItem = (id: string) => {
        for (const cat of SOUND_CATALOG) {
            const found = cat.items.find(it => it.id === id);
            if (found) return found;
        }
        return null;
    };

    const COPY_ICON_SVG = `<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M5 15V6a2 2 0 0 1 2-2h9" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>`;
    const CHECK_ICON_SVG = `<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

    const copyTextSafe = async (text: string): Promise<boolean> => {
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(text);
                return true;
            }
        } catch { /* fallback below */ }
        try {
            const ta = document.createElement("textarea");
            ta.value = text;
            ta.setAttribute("readonly", "");
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            ta.style.pointerEvents = "none";
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand("copy");
            ta.remove();
            return ok;
        } catch {
            return false;
        }
    };

    function paintSoundCustom() {
        const mv = $("sc-music-vol") as HTMLInputElement | null;
        const mp = $("sc-music-pct");
        if (mv) {
            mv.value = String(soundCustom.musicVol);
            mv.style.setProperty("--pct", `${soundCustom.musicVol}%`);
        }
        if (mp) mp.textContent = `${soundCustom.musicVol}%`;
        const sv = $("sc-sfx-vol") as HTMLInputElement | null;
        const sp = $("sc-sfx-pct");
        if (sv) {
            sv.value = String(soundCustom.sfxVol);
            sv.style.setProperty("--pct", `${soundCustom.sfxVol}%`);
        }
        if (sp) sp.textContent = `${soundCustom.sfxVol}%`;

        const list = $("sound-custom-list");
        if (!list) return;
        if (!list.children.length) {
            list.innerHTML = SOUND_CATALOG.map((cat, ci) => `
                <div class="sc-cat" data-cat-idx="${ci}">
                    <div class="sc-cat-title">
                        <span class="sc-cat-gem" aria-hidden="true"></span>
                        <span>${cat.group}</span>
                        <span class="sc-cat-count">${cat.items.length}</span>
                    </div>
                    ${cat.items.map(item => `
                        <div class="sc-card" data-sound-row="${item.id}">
                            <div class="sc-card-top">
                                <span class="sc-row-label">${item.label}</span>
                                <button type="button" class="sc-play-btn" data-sound-preview="${item.id}" aria-label="Preview ${item.label}" title="Play sound">
                                    <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="M7 5v14l11-7z" fill="currentColor" /></svg>
                                </button>
                                <button type="button" class="switch sc-switch" data-sound-toggle="${item.id}" role="switch" aria-label="${item.label}"><b>On</b></button>
                            </div>
                            <div class="sc-card-sub">
                                <select class="sc-select" data-sound-style="${item.id}" aria-label="${item.label} sound style">
                                    ${item.presets.map((p, i) => `<option value="${i}">${i + 1}. ${p}</option>`).join("")}
                                </select>
                                <button type="button" class="sc-copy-btn" data-sound-copy="${item.id}" aria-label="Copy ${item.label} sound name" title="Copy sound name">
                                    ${COPY_ICON_SVG}<span>Copy</span>
                                </button>
                            </div>
                        </div>
                    `).join("")}
                </div>
            `).join("");
        }
        const masterOn = draftMaster ? draftMaster.sound : !!settings.sound;
        list.querySelectorAll("[data-sound-toggle]").forEach((btn: HTMLElement) => {
            const id = btn.dataset.soundToggle || "";
            const enabled = !soundCustom.disabled[id];
            btn.classList.toggle("off", !enabled);
            btn.setAttribute("aria-checked", String(enabled));
            if (btn.firstElementChild) btn.firstElementChild.textContent = enabled ? "On" : "Off";
            const row = btn.closest(".sc-card");
            if (row) row.classList.toggle("is-off", !enabled || !masterOn);
        });
        list.querySelectorAll("[data-sound-style]").forEach((sel: HTMLSelectElement) => {
            const id = sel.dataset.soundStyle || "";
            const idx = clampStyle(soundCustom.styles[id] || 0);
            if (sel.value !== String(idx)) sel.value = String(idx);
        });
        const dirty = serializeSoundState(soundCustom) !== serializeSoundState(savedSoundState)
            || (draftMaster !== null && (draftMaster.music !== !!settings.music || draftMaster.sound !== !!settings.sound));
        const saveBtn = $("sc-save") as HTMLButtonElement | null;
        if (saveBtn) {
            saveBtn.disabled = !dirty;
            saveBtn.classList.toggle("is-dirty", dirty);
        }
    }

    function paintSettings() {
        document.querySelectorAll("[data-setting]").forEach((el: any) => {
            const on = settings[el.dataset.setting];
            el.classList.toggle("off", !on);
            el.setAttribute("aria-checked", String(on));
            el.firstElementChild.textContent = on ? "On" : "Off";
        });
        document.querySelectorAll("[data-tool]").forEach((el: any) => el.classList.toggle("off", !settings[el.dataset.tool]));
        paintSoundCustom();
    }

    function toggleSetting(key: string) {
        settings[key] = !settings[key];
        try { localStorage.setItem("ludo-settings", JSON.stringify(settings)); } catch (e) { /* storage blocked */ }
        paintSettings();
        SFX.sync();
        if (user && (key === "music" || key === "sound")) {
            settingsSyncPending = true;
            const nextSettings = { music: !!settings.music, sound: !!settings.sound };
            if (me) me.settings = nextSettings;
            saveProfile({ settings: nextSettings }).finally(() => { settingsSyncPending = false; });
        }
    }

    function showTasksView(mode: "hub" | "goals" | "bonus") {
        show("tasks-hub", mode === "hub");
        show("tasks-goals-view", mode === "goals");
        show("tasks-bonus-view", mode === "bonus");
        if (mode === "goals") paintGoals();
        else if (mode === "bonus") paintBonus();
    }

    function showTab(name: string) {
        const home = name === "home";
        show("event-body", name === "event");
        show("friends-body", name === "friends");
        show("profile-body", name === "profile");
        if (name === "event") showTasksView("hub");
        const homeBody = document.querySelector(".home-body");
        if (homeBody) homeBody.classList.toggle("hidden", !home);
        const topbar = document.querySelector(".topbar");
        if (topbar) topbar.classList.toggle("hidden", !home);
        $("nav-home").classList.toggle("active", home);
        $("nav-event").classList.toggle("active", name === "event");
        $("nav-social").classList.toggle("active", name === "friends");
        $("nav-profile").classList.toggle("active", name === "profile");
        flushOffscreenPaints();
        saveView(false);
    }

    function closeAllPopups() {
        show("popup-friend", false);
        show("popup-analytics", false);
        show("popup-share", false);
        show("popup-share-confirm", false);
        sharing = null;
        editing(false);
        show("popup-settings", false);
        show("popup-spin", false);
        show("popup-updates", false);
        show("popup-invite", false);
        show("popup-pass", false);
        show("popup-friends", false);
        closeSyncDataPopup();
        closeWelcomeIdPopup();
    }

    function buildDefaultLocalUser(uid: string, name: string) {
        let h = 7;
        for (const c of uid) h = (h * 31 + c.charCodeAt(0)) >>> 0;
        return {
            uid,
            pid: String(1000 + (h % 9000)),
            name: name || "Player",
            nameHistory: [],
            avatar: "",
            photoURL: "",
            gender: "m",
            coins: 1000,
            gems: 10,
            spins: 0,
            bonusDay: 0,
            bonusAt: null,
            freeAt: null,
            spinAt: null,
            spinPending: false,
            pendingSpinIndex: null,
            xp: 0,
            won: 0,
            lost: 0,
            streak: 0,
            captured: 0,
            killed: 0,
            rating: 0,
            tournaments: 0,
            invite: "",
            invitedBy: "",
            invitePaid: [],
            goals: normalizeGoals(null),
            activeRoom: null,
            settings: { music: !!settings.music, sound: !!settings.sound },
            updatedAt: Date.now()
        };
    }

    async function syncSession(u: any) {
        const localRestore = pendingLocalRestore;
        pendingLocalRestore = null;

        if (offlineMode) {
            const localUser = localRestore?.user
                ? { ...localRestore.user, uid: u.uid, goals: normalizeGoals(localRestore.user.goals) }
                : buildDefaultLocalUser(u.uid, u.name);
            if (localRestore?.settings) applySettingsObj(localRestore.settings);
            if (localRestore?.developer) applyDeveloperPayload(localRestore.developer);
            if (Array.isArray(localRestore?.friends)) myFriends = localRestore.friends;
            applySelfUser(localUser);
            restoreView(null, null, true);
            if (!offered) {
                offered = true;
            }
            return;
        }

        const res = await apiFetch("/api/session");
        if (user !== u) return;
        if (res.token) setSessionToken(res.token);
        if (res.economy) applyEconomy(res.economy);
        if (res.settings) applySettingsObj(res.settings);
        if (res.developer) applyDeveloperPayload(res.developer);
        if (Array.isArray(res.friends)) myFriends = res.friends;
        if (res.user) applySelfUser(res.user);
        LiveSync.connect();
        restoreView(res.activeRoom, res.savedView, false);
        syncInvite();
        if (!offered) {
            offered = true;
        }
    }

    function setWelcomeStatus(id: string, msg: string) {
        const el = $(id);
        if (!el) return;
        el.textContent = msg || "";
        el.classList.toggle("hidden", !msg);
    }

    function setWelcomeStep(step: "choice" | "new" | "restore") {
        show("welcome-choice", step === "choice");
        show("welcome-new-form", step === "new");
        show("welcome-restore-form", step === "restore");
        setWelcomeStatus("new-player-status", "");
        setWelcomeStatus("restore-status", "");
        if (step === "new" && $("new-player-name")) {
            setTimeout(() => { try { $("new-player-name").focus(); } catch { /* ignore */ } }, 40);
        } else if (step === "restore" && $("restore-verify-code")) {
            setTimeout(() => { try { $("restore-verify-code").focus(); } catch { /* ignore */ } }, 40);
        }
    }

    function clearQrCanvas() {
        const canvas = $("sync-qr-canvas") as HTMLCanvasElement | null;
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    function closeSyncDataPopup() {
        syncCodeCache = "";
        syncPidCache = "";
        syncQrTokenCache = "";
        syncQrNameCache = "";
        clearQrCanvas();
        if ($("sync-verify-code")) $("sync-verify-code").textContent = "----";
        if ($("sync-data-status")) {
            $("sync-data-status").textContent = "";
            $("sync-data-status").classList.add("hidden");
        }
        show("popup-sync-data", false);
    }

    function closeWelcomeIdPopup() {
        show("popup-welcome-id", false);
    }

    function openWelcomeIdPopup(name: string, syncCode: string) {
        if ($("welcome-id-name")) $("welcome-id-name").textContent = String(name || "Player");
        if ($("welcome-id-val")) $("welcome-id-val").textContent = String(syncCode || "----");
        show("popup-welcome-id", true);
    }

    function setSyncDataStatus(msg: string) {
        const el = $("sync-data-status");
        if (!el) return;
        el.textContent = msg || "";
        el.classList.toggle("hidden", !msg);
    }

    function setProfileSyncStatus(msg: string) {
        const el = $("prof-sync-status");
        if (!el) return;
        el.textContent = msg || "";
        el.classList.toggle("hidden", !msg);
    }

    function drawQrRoundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
    }

    function drawQrCenterBadge(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number) {
        const pad = Math.round(size * 0.14);
        const outer = size + pad * 2;
        ctx.save();
        // Clean white cutout pad so error correction H decodes effortlessly
        drawQrRoundRect(ctx, cx - outer / 2, cy - outer / 2, outer, outer, outer * 0.28);
        ctx.fillStyle = "#ffffff";
        ctx.fill();

        // Royal navy badge with gold hairline border
        drawQrRoundRect(ctx, cx - size / 2, cy - size / 2, size, size, size * 0.26);
        const grad = ctx.createLinearGradient(cx, cy - size / 2, cx, cy + size / 2);
        grad.addColorStop(0, "#103276");
        grad.addColorStop(1, "#061538");
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.lineWidth = Math.max(1.5, size * 0.06);
        ctx.strokeStyle = "#f2c94c";
        ctx.stroke();

        // Minimalist padlock silhouette in gold
        const lw = size * 0.42;
        const lh = size * 0.34;
        const lx = cx - lw / 2;
        const ly = cy - lh * 0.18;
        ctx.strokeStyle = "#ffe066";
        ctx.lineWidth = Math.max(1.8, size * 0.075);
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.arc(cx, ly, lw * 0.32, Math.PI, 0, false);
        ctx.stroke();
        drawQrRoundRect(ctx, lx, ly, lw, lh, lw * 0.2);
        ctx.fillStyle = "#ffe066";
        ctx.fill();
        ctx.fillStyle = "#061538";
        ctx.beginPath();
        ctx.arc(cx, ly + lh * 0.48, lw * 0.12, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
    }

    async function renderPreviewQr(token: string) {
        const canvas = $("sync-qr-canvas") as HTMLCanvasElement | null;
        if (!canvas || !token) return;
        const size = 240;
        canvas.width = size;
        canvas.height = size;
        await QRCode.toCanvas(canvas, token, {
            width: size,
            margin: 2,
            errorCorrectionLevel: "H",
            color: {
                dark: "#091c47",
                light: "#ffffff"
            }
        });
        const ctx = canvas.getContext("2d");
        if (ctx) {
            drawQrCenterBadge(ctx, size / 2, size / 2, 30);
        }
    }

    async function downloadSecuredQrCard(source: "popup" | "profile" = "popup") {
        const dlBtn = (source === "profile" ? $("btn-prof-download-qr") : $("btn-download-qr")) as HTMLButtonElement | null;
        const origLabel = dlBtn ? dlBtn.textContent : "";
        const setMsg = (m: string) => source === "profile" ? setProfileSyncStatus(m) : setSyncDataStatus(m);
        if (dlBtn) { dlBtn.disabled = true; dlBtn.textContent = "Saving..."; }
        try {
            let token = syncQrTokenCache;
            let playerName = syncQrNameCache || me?.name || "Player";
            if (!token || !token.startsWith("LUDOQR1.")) {
                setMsg("Preparing encrypted QR pass...");
                if (offlineMode) await ensureServerSession();
                const qrData = await apiFetch("/api/account/qr-backup", { method: "GET" });
                token = String(qrData.qrToken || "");
                playerName = String(qrData.playerName || me?.name || "Player");
                if (source === "popup") {
                    syncQrTokenCache = token;
                    syncQrNameCache = playerName;
                }
            }
            if (!token.startsWith("LUDOQR1.")) {
                throw new Error("Could not load your encrypted QR backup.");
            }

            const card = document.createElement("canvas");
            const W = 800;
            const H = 1040;
            card.width = W;
            card.height = H;
            const ctx = card.getContext("2d");
            if (!ctx) throw new Error("Canvas unavailable");

            // Deep studio royal-navy background
            const bg = ctx.createLinearGradient(0, 0, W, H);
            bg.addColorStop(0, "#0d255b");
            bg.addColorStop(0.5, "#081940");
            bg.addColorStop(1, "#040c22");
            ctx.fillStyle = bg;
            ctx.fillRect(0, 0, W, H);

            // Soft spotlight behind QR panel
            const glow = ctx.createRadialGradient(W / 2, 470, 40, W / 2, 470, 430);
            glow.addColorStop(0, "rgba(70, 130, 255, 0.24)");
            glow.addColorStop(0.6, "rgba(242, 201, 76, 0.06)");
            glow.addColorStop(1, "rgba(0, 0, 0, 0)");
            ctx.fillStyle = glow;
            ctx.fillRect(0, 0, W, H);

            // Subtle architectural grid dots texture
            ctx.fillStyle = "rgba(255, 255, 255, 0.035)";
            for (let gx = 48; gx < W; gx += 32) {
                for (let gy = 48; gy < H; gy += 32) {
                    ctx.fillRect(gx, gy, 2, 2);
                }
            }

            // Double hairline gold frame
            drawQrRoundRect(ctx, 28, 28, W - 56, H - 56, 36);
            ctx.strokeStyle = "rgba(242, 201, 76, 0.55)";
            ctx.lineWidth = 2.5;
            ctx.stroke();

            drawQrRoundRect(ctx, 42, 42, W - 84, H - 84, 26);
            ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
            ctx.lineWidth = 1.5;
            ctx.stroke();

            // Corner precision brackets
            const brLen = 28;
            const brOff = 60;
            ctx.strokeStyle = "#f2c94c";
            ctx.lineWidth = 3;
            ctx.lineCap = "round";
            const corners: [number, number, number, number][] = [
                [brOff, brOff, 1, 1],
                [W - brOff, brOff, -1, 1],
                [brOff, H - brOff, 1, -1],
                [W - brOff, H - brOff, -1, -1]
            ];
            corners.forEach(([x, y, dx, dy]) => {
                ctx.beginPath();
                ctx.moveTo(x + dx * brLen, y);
                ctx.lineTo(x, y);
                ctx.lineTo(x, y + dy * brLen);
                ctx.stroke();
            });

            // Brand emblem lockup
            ctx.save();
            const emY = 104;
            ctx.beginPath();
            ctx.arc(W / 2, emY, 26, 0, Math.PI * 2);
            const emGrad = ctx.createLinearGradient(W / 2, emY - 26, W / 2, emY + 26);
            emGrad.addColorStop(0, "#ffe066");
            emGrad.addColorStop(1, "#d99b1a");
            ctx.fillStyle = emGrad;
            ctx.fill();
            // Four clean Ludo quadrant dots inside emblem
            const qs: [number, number, string][] = [
                [-7, -7, "#e8212a"],
                [7, -7, "#0fa83c"],
                [-7, 7, "#29a9f9"],
                [7, 7, "#b57400"]
            ];
            qs.forEach(([qx, qy, qc]) => {
                ctx.beginPath();
                ctx.arc(W / 2 + qx, emY + qy, 5.2, 0, Math.PI * 2);
                ctx.fillStyle = qc;
                ctx.fill();
            });
            ctx.restore();

            ctx.textAlign = "center";
            ctx.fillStyle = "#ffffff";
            ctx.font = "700 44px 'Lilita One', system-ui, sans-serif";
            ctx.fillText("LUDO", W / 2, 178);

            ctx.fillStyle = "#f2c94c";
            ctx.font = "700 18px 'Roboto Condensed', system-ui, sans-serif";
            ctx.fillText("ENCRYPTED DEVICE SYNC PASS", W / 2, 208);

            // Hairline divider with diamond center
            ctx.strokeStyle = "rgba(242, 201, 76, 0.32)";
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(150, 234);
            ctx.lineTo(W / 2 - 18, 234);
            ctx.moveTo(W / 2 + 18, 234);
            ctx.lineTo(W - 150, 234);
            ctx.stroke();
            ctx.fillStyle = "#f2c94c";
            ctx.beginPath();
            ctx.moveTo(W / 2, 227);
            ctx.lineTo(W / 2 + 7, 234);
            ctx.lineTo(W / 2, 241);
            ctx.lineTo(W / 2 - 7, 234);
            ctx.closePath();
            ctx.fill();

            // Elevated white QR card panel
            const panelSize = 516;
            const panelX = (W - panelSize) / 2;
            const panelY = 268;
            ctx.save();
            ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
            ctx.shadowBlur = 34;
            ctx.shadowOffsetY = 16;
            drawQrRoundRect(ctx, panelX, panelY, panelSize, panelSize, 28);
            ctx.fillStyle = "#ffffff";
            ctx.fill();
            ctx.restore();

            drawQrRoundRect(ctx, panelX, panelY, panelSize, panelSize, 28);
            ctx.strokeStyle = "#f2c94c";
            ctx.lineWidth = 3;
            ctx.stroke();

            const qrSize = 468;
            const qrCanvas = document.createElement("canvas");
            await QRCode.toCanvas(qrCanvas, token, {
                width: qrSize,
                margin: 2,
                errorCorrectionLevel: "H",
                color: {
                    dark: "#091c47",
                    light: "#ffffff"
                }
            });
            const qrX = panelX + (panelSize - qrSize) / 2;
            const qrY = panelY + (panelSize - qrSize) / 2;
            ctx.drawImage(qrCanvas, qrX, qrY, qrSize, qrSize);
            // Crisp center lock emblem (60px / 468px = 12.8% width — < 1.7% area, safe with ECC H)
            drawQrCenterBadge(ctx, W / 2, qrY + qrSize / 2, 58);

            // Player name & metadata (neither Player ID nor Verification Code printed!)
            const safeName = (playerName || "Player").slice(0, 26);
            ctx.fillStyle = "#ffffff";
            ctx.font = "700 36px 'Roboto Condensed', system-ui, sans-serif";
            ctx.fillText(safeName, W / 2, 852);

            ctx.fillStyle = "#9ec1ff";
            ctx.font = "600 20px 'Roboto Condensed', system-ui, sans-serif";
            ctx.fillText("Private Device Backup · Keep Confidential", W / 2, 888);

            // Bottom hairline + instruction
            ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(140, 922);
            ctx.lineTo(W - 140, 922);
            ctx.stroke();

            ctx.fillStyle = "#f2c94c";
            ctx.font = "700 17px 'Roboto Condensed', system-ui, sans-serif";
            ctx.fillText("Upload this image in Restore or Profile → Device Syncing", W / 2, 956);

            const blob = await new Promise<Blob | null>(resolve => card.toBlob(resolve, "image/png"));
            if (!blob) throw new Error("Could not generate QR image.");
            const url = URL.createObjectURL(blob);
            try {
                const a = document.createElement("a");
                a.href = url;
                a.download = "device-syncing-qr.png";
                document.body.appendChild(a);
                a.click();
                a.remove();
            } finally {
                setTimeout(() => URL.revokeObjectURL(url), 1500);
            }
            setMsg("Secured QR pass downloaded. Keep it private!");
            toast("Encrypted QR pass downloaded");
        } catch (err: any) {
            setMsg(err?.message || "Could not download QR image.");
        } finally {
            if (dlBtn) { dlBtn.disabled = false; dlBtn.textContent = origLabel || "Download QR"; }
        }
    }

    async function decodeQrFromImageFile(file: File): Promise<string> {
        const allowed = new Set(["image/png", "image/jpeg", "image/webp"]);
        if (!allowed.has(file.type)) {
            throw new Error("Please select a PNG, JPG, or WEBP QR image.");
        }
        if (file.size > 8 * 1024 * 1024) {
            throw new Error("Image is too large. Please upload a file under 8 MB.");
        }
        const url = URL.createObjectURL(file);
        try {
            const img = await new Promise<HTMLImageElement>((resolve, reject) => {
                const el = new Image();
                el.onload = () => resolve(el);
                el.onerror = () => reject(new Error("Could not read that image file."));
                el.src = url;
            });
            const canvas = document.createElement("canvas");
            const ctx = canvas.getContext("2d", { willReadFrequently: true });
            if (!ctx) throw new Error("Could not process image.");
            const natW = img.naturalWidth || img.width;
            const natH = img.naturalHeight || img.height;
            if (!natW || !natH) throw new Error("Invalid image dimensions.");
            const maxSizes = [1400, 900, 600];
            for (const maxSide of maxSizes) {
                const scale = Math.min(1, maxSide / Math.max(natW, natH));
                const w = Math.max(1, Math.round(natW * scale));
                const h = Math.max(1, Math.round(natH * scale));
                canvas.width = w;
                canvas.height = h;
                ctx.fillStyle = "#ffffff";
                ctx.fillRect(0, 0, w, h);
                ctx.drawImage(img, 0, 0, w, h);
                const imgData = ctx.getImageData(0, 0, w, h);
                const decoded = jsQR(imgData.data, w, h, { inversionAttempts: "attemptBoth" });
                if (decoded && decoded.data) {
                    return decoded.data.trim();
                }
            }
            throw new Error("No QR code found. Please upload the original downloaded Secured QR image.");
        } finally {
            URL.revokeObjectURL(url);
        }
    }

    async function restoreFromQrFile(file: File, target: "restore" | "sync" | "profile"): Promise<boolean> {
        if (authBusy) return false;
        const setMsg = (m: string) => target === "sync" ? setSyncDataStatus(m) : target === "profile" ? setProfileSyncStatus(m) : setWelcomeStatus("restore-status", m);
        const btn = target === "sync" ? $("btn-upload-qr-sync") : target === "profile" ? $("btn-prof-upload-qr") : $("btn-upload-qr-restore");
        const origLabel = btn ? btn.textContent : "";
        authBusy = true;
        if (btn) { btn.disabled = true; btn.textContent = "Reading..."; }
        setMsg("Reading encrypted QR image...");
        try {
            const token = await decodeQrFromImageFile(file);
            if (!token.startsWith("LUDOQR1.")) {
                throw new Error("This is not a valid Ludo Secured Sync QR image.");
            }
            if (btn) btn.textContent = "VERIFYING...";
            const resp = await fetch("/api/auth/restore-qr", {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ token })
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok || !data.authUser) {
                throw new Error(data.error || "Invalid or tampered QR backup image.");
            }
            localStorage.removeItem(SIGNED_OUT_KEY);
            localStorage.setItem(LAST_NAME_KEY, nameKeyOf(data.authUser.name));
            offlineMode = false;
            localAuthoritative = false;
            pendingLocalRestore = null;
            if (data.economy) applyEconomy(data.economy);
            if (data.token) setSessionToken(data.token);
            user = data.authUser;
            authReady = true;
            show("screen-login", false);
            show("screen-home", true);
            showTab("home");
            closeAllPopups();
            if (data.user) applySelfUser(data.user);
            LiveSync.disconnect();
            LiveSync.connect();
            forgetView();
            restoreView(null, data.user?.savedView, false);
            syncInvite();
            if ($("restore-verify-code")) $("restore-verify-code").value = "";
            toast(`Account synced via QR! Welcome back, ${data.authUser.name}.`);
            return true;
        } catch (err: any) {
            setMsg(err?.message || "Could not restore from that QR image.");
            return false;
        } finally {
            authBusy = false;
            if (btn) { btn.disabled = false; btn.textContent = origLabel; }
        }
    }

    async function openSyncDataPopup() {
        if (!user || !me) return;
        syncCodeCache = "";
        syncQrTokenCache = "";
        syncQrNameCache = me.name || user.name || "Player";
        syncPidCache = "";
        clearQrCanvas();
        if ($("sync-verify-code")) $("sync-verify-code").textContent = "····";
        if ($("btn-download-qr")) $("btn-download-qr").disabled = true;
        setSyncDataStatus("Loading your device syncing code & secured QR...");
        show("popup-sync-data", true);
        try {
            if (offlineMode) await ensureServerSession();
            const [credData, qrData] = await Promise.all([
                apiFetch("/api/account/sync-credentials", { method: "GET" }),
                apiFetch("/api/account/qr-backup", { method: "GET" })
            ]);
            if ($("popup-sync-data").classList.contains("hidden")) return;
            syncCodeCache = String(credData.verificationCode || "");
            syncQrTokenCache = String(qrData.qrToken || "");
            syncQrNameCache = String(qrData.playerName || me?.name || "Player");
            if ($("sync-verify-code")) $("sync-verify-code").textContent = syncCodeCache || "----";
            if (syncQrTokenCache) {
                await renderPreviewQr(syncQrTokenCache);
                if ($("btn-download-qr")) $("btn-download-qr").disabled = false;
            }
            setSyncDataStatus("");
        } catch (err: any) {
            if ($("sync-verify-code")) $("sync-verify-code").textContent = "----";
            setSyncDataStatus(err?.message || "Could not load your Sync Data. Please try again.");
        }
    }

    function onAuth(u: any) {
        authReady = true;
        user = u;
        me = null;
        myFriends = [];
        offered = false;
        LiveSync.disconnect();
        Net.leave();
        show("screen-login", false);
        show("screen-home", true);
        showTab("home");
        closeAllPopups();
        if (!u) {
            setSessionToken("");
            syncCodeCache = "";
            syncPidCache = "";
            resetDeveloper();
            updateTasksBadge(0);
            forgetView();
            return;
        }
        syncSession(u).catch(e => {
            console.warn("[account]", e);
            if (offlineMode && pendingLocalRestore) {
                syncSession(u).catch(() => {});
                return;
            }
            if (!e?.status) {
                toast("Network error loading your account. Retrying...");
            }
            setTimeout(() => { if (user === u) syncSession(u).catch(() => {}); }, 2000);
        });
    }

    async function createAccountWithName(rawName: string): Promise<boolean> {
        if (authBusy) return false;
        const cleanName = normalizePlayerName(rawName);
        if (!cleanName) {
            setWelcomeStatus("new-player-status", "Please enter a Player Name.");
            if ($("new-player-name")) $("new-player-name").focus();
            return false;
        }
        authBusy = true;
        const btn = $("btn-new-continue");
        if (btn) { btn.disabled = true; btn.textContent = "CREATING..."; }
        setWelcomeStatus("new-player-status", "");
        try {
            const resp = await fetch("/api/auth/create", {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name: cleanName })
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok || !data.authUser) {
                throw new Error(data.error || "Could not create your account. Please try again.");
            }
            localStorage.removeItem(SIGNED_OUT_KEY);
            localStorage.setItem(LAST_NAME_KEY, nameKeyOf(data.authUser.name));
            writeDeviceCred(data.authUser.uid, data.authUser.pid || "", data.deviceKey);
            offlineMode = false;
            localAuthoritative = false;
            pendingLocalRestore = null;
            if (data.economy) applyEconomy(data.economy);
            if (data.token) setSessionToken(data.token);
            user = data.authUser;
            authReady = true;
            show("screen-login", false);
            show("screen-home", true);
            showTab("home");
            closeAllPopups();
            if (data.user) applySelfUser(data.user);
            LiveSync.connect();
            syncInvite();
            return true;
        } catch (err: any) {
            setWelcomeStatus("new-player-status", err?.message || "Could not create your account. Check your connection.");
            return false;
        } finally {
            authBusy = false;
            if (btn) { btn.disabled = false; btn.textContent = "CONTINUE"; }
        }
    }

    async function restoreExistingAccount(rawCode: string): Promise<boolean> {
        if (authBusy) return false;
        const recoveryCode = String(rawCode || "").replace(/\D/g, "").trim();
        if (!/^\d{4}$/.test(recoveryCode)) {
            setWelcomeStatus("restore-status", "Enter your 4-digit recovery code.");
            if ($("restore-verify-code")) $("restore-verify-code").focus();
            return false;
        }
        authBusy = true;
        const btn = $("btn-restore-submit");
        if (btn) { btn.disabled = true; btn.textContent = "VERIFYING..."; }
        setWelcomeStatus("restore-status", "");
        try {
            const resp = await fetch("/api/auth/restore", {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ recoveryCode })
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok || !data.authUser) {
                throw new Error(data.error || "Invalid recovery code.");
            }
            localStorage.removeItem(SIGNED_OUT_KEY);
            localStorage.setItem(LAST_NAME_KEY, nameKeyOf(data.authUser.name));
            offlineMode = false;
            localAuthoritative = false;
            pendingLocalRestore = null;
            if (data.economy) applyEconomy(data.economy);
            if (data.token) setSessionToken(data.token);
            user = data.authUser;
            authReady = true;
            show("screen-login", false);
            show("screen-home", true);
            showTab("home");
            closeAllPopups();
            if (data.user) applySelfUser(data.user);
            LiveSync.disconnect();
            LiveSync.connect();
            forgetView();
            restoreView(null, data.user?.savedView, false);
            syncInvite();
            if ($("restore-verify-code")) $("restore-verify-code").value = "";
            toast(`Account restored! Welcome back, ${data.authUser.name}.`);
            return true;
        } catch (err: any) {
            setWelcomeStatus("restore-status", err?.message || "Invalid recovery code.");
            return false;
        } finally {
            authBusy = false;
            if (btn) { btn.disabled = false; btn.textContent = "VERIFY & RESTORE"; }
        }
    }

    async function ensureServerSession(): Promise<boolean> {
        if (sessionResumePromise) return sessionResumePromise;
        const saved = readLastProfileSave();
        const cred = readDeviceCred();
        const uid = String(user?.uid || cred?.uid || saved?.uid || "").trim();
        const deviceKey = String(cred && cred.uid === uid ? cred.deviceKey : "").trim();
        const snap = me ? { ...(saved?.user || {}), ...me } : saved?.user;
        if (!uid) return false;
        sessionResumePromise = (async () => {
            lastResumeStatus = 0;
            try {
                const resp = await fetch("/api/auth/session-resume", {
                    method: "POST",
                    credentials: "include",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ uid, deviceKey, user: snap || {} })
                });
                lastResumeStatus = resp.status;
                const data = await resp.json().catch(() => ({}));
                if (resp.ok && data.connected && data.authUser) {
                    try { localStorage.removeItem(SIGNED_OUT_KEY); } catch { /* ignore */ }
                    if (data.authUser.name) {
                        try { localStorage.setItem(LAST_NAME_KEY, nameKeyOf(data.authUser.name)); } catch { /* ignore */ }
                    }
                    writeDeviceCred(data.authUser.uid, data.authUser.pid || "", data.deviceKey);
                    offlineMode = false;
                    localAuthoritative = false;
                    pendingLocalRestore = null;
                    if (data.token) setSessionToken(data.token);
                    if (data.economy) applyEconomy(data.economy);
                    user = data.authUser;
                    if (data.user) {
                        applySelfUser(data.user);
                        writeLocalSave(true);
                    }
                    LiveSync.disconnect();
                    LiveSync.connect();
                    paintProfile();
                    return true;
                }
            } catch (e) {
                console.warn("[auth:resume]", e);
            }
            return false;
        })().finally(() => {
            sessionResumePromise = null;
        });
        return sessionResumePromise;
    }

    async function ensureOnlineRoomSession(): Promise<boolean> {
        if (!user || !me) {
            await checkAuthSession();
        }
        if (user && me && !offlineMode && sessionToken) {
            return true;
        }
        const resumed = await ensureServerSession();
        if (resumed && user && me && !offlineMode) {
            return true;
        }
        // Only auto-provision a fresh Player ID when the server explicitly rejects
        // an unresumable legacy local snapshot (401) or there is no local account.
        if (lastResumeStatus === 401 || !user) {
            const created = await createAccountWithName(me?.name || user?.name || "Player");
            if (created && user && me) {
                return true;
            }
        }
        return Boolean(user && me && !offlineMode);
    }

    async function checkAuthSession(): Promise<boolean> {
        if (authCheckPromise) return authCheckPromise;
        authCheckPromise = (async () => {
            try { localStorage.removeItem(SIGNED_OUT_KEY); } catch { /* ignore */ }
            // 1. Check active HttpOnly cookie / in-memory session
            try {
                const headers: Record<string, string> = {};
                if (sessionToken) headers["Authorization"] = `Bearer ${sessionToken}`;
                const resp = await fetch("/api/auth/status", { credentials: "include", headers });
                const data = await resp.json().catch(() => ({}));
                if (data.connected && data.authUser) {
                    if (data.authUser.name) {
                        try { localStorage.setItem(LAST_NAME_KEY, nameKeyOf(data.authUser.name)); } catch { /* ignore */ }
                    }
                    writeDeviceCred(data.authUser.uid, data.authUser.pid || "", data.deviceKey);
                    offlineMode = false;
                    localAuthoritative = false;
                    pendingLocalRestore = null;
                    if (data.token) setSessionToken(data.token);
                    if (!authReady || !user || user.uid !== data.authUser.uid) {
                        onAuth(data.authUser);
                    }
                    return true;
                }
                if (sessionToken && resp.ok) setSessionToken("");
            } catch (e) {
                console.warn("[auth:status]", e);
            }
            // 2. Resume existing Player ID via stored device key or local snapshot
            const saved = readLastProfileSave();
            const cred = readDeviceCred();
            if ((saved?.uid || cred?.uid) && !authBusy && !user) {
                const resumed = await ensureServerSession();
                if (resumed && user) {
                    onAuth(user);
                    return true;
                }
            }
            // 3. Auto-create a fresh Player ID directly (zero login screen, zero prompts)
            if (!authBusy && !user) {
                const created = await createAccountWithName(saved?.user?.name || "Player");
                if (created) return true;
            }
            // 4. Offline fallback only when server cannot be reached and a local Player ID exists
            if (saved && saved.uid && saved.user && !user) {
                offlineMode = true;
                localAuthoritative = true;
                pendingLocalRestore = saved;
                onAuth({
                    uid: saved.uid,
                    pid: saved.user.pid || "",
                    name: saved.user.name || "Player"
                });
                return true;
            }
            return Boolean(user);
        })().finally(() => {
            authCheckPromise = null;
        });
        return authCheckPromise;
    }

    checkAuthSession();
    window.addEventListener("focus", () => {
        if (!user && !authBusy && !authCheckPromise) {
            checkAuthSession();
        }
    });

    if ($("btn-mode-new")) $("btn-mode-new").onclick = () => setWelcomeStep("new");
    if ($("btn-mode-restore")) $("btn-mode-restore").onclick = () => setWelcomeStep("restore");
    if ($("btn-new-back")) $("btn-new-back").onclick = () => setWelcomeStep("choice");
    if ($("btn-restore-back")) $("btn-restore-back").onclick = () => setWelcomeStep("choice");

    const restoreCodeInp = $("restore-verify-code");
    if (restoreCodeInp) {
        restoreCodeInp.addEventListener("input", () => {
            restoreCodeInp.value = restoreCodeInp.value.replace(/\D/g, "").slice(0, 4);
            setWelcomeStatus("restore-status", "");
        });
    }

    if ($("welcome-new-form")) {
        $("welcome-new-form").onsubmit = async (e: Event) => {
            e.preventDefault();
            await createAccountWithName($("new-player-name") ? $("new-player-name").value : "");
        };
    }

    if ($("welcome-restore-form")) {
        $("welcome-restore-form").onsubmit = async (e: Event) => {
            e.preventDefault();
            await restoreExistingAccount(
                $("restore-verify-code") ? $("restore-verify-code").value : ""
            );
        };
    }

    if ($("btn-sync-data")) {
        $("btn-sync-data").onclick = () => { openSyncDataPopup(); };
    }
    if ($("btn-sync-close")) {
        $("btn-sync-close").onclick = () => { closeSyncDataPopup(); };
    }
    if ($("btn-welcome-ok")) {
        $("btn-welcome-ok").onclick = () => { closeWelcomeIdPopup(); };
    }
    if ($("btn-welcome-sync")) {
        $("btn-welcome-sync").onclick = () => { closeWelcomeIdPopup(); openSyncDataPopup(); };
    }
    if ($("btn-copy-vcode")) {
        $("btn-copy-vcode").onclick = async () => {
            if (!/^\d{4}$/.test(syncCodeCache)) {
                setSyncDataStatus("Device syncing code not loaded yet.");
                return;
            }
            try {
                await navigator.clipboard.writeText(syncCodeCache);
                setSyncDataStatus("Device syncing code copied. Keep it private!");
                toast("Syncing code copied");
            } catch {
                setSyncDataStatus("Select and copy the code shown above.");
            }
        };
    }
    if ($("btn-download-qr")) {
        $("btn-download-qr").onclick = () => { downloadSecuredQrCard("popup"); };
    }
    if ($("btn-prof-download-qr")) {
        $("btn-prof-download-qr").onclick = () => { downloadSecuredQrCard("profile"); };
    }
    const wireQrUpload = (btnId: string, inputId: string, target: "restore" | "sync" | "profile") => {
        const btn = $(btnId);
        const inp = $(inputId) as HTMLInputElement | null;
        if (!btn || !inp) return;
        btn.onclick = () => {
            inp.value = "";
            inp.click();
        };
        inp.onchange = async () => {
            const file = inp.files && inp.files[0];
            inp.value = "";
            if (!file) return;
            await restoreFromQrFile(file, target);
        };
    };
    wireQrUpload("btn-upload-qr-restore", "qr-file-input-restore", "restore");
    wireQrUpload("btn-upload-qr-sync", "qr-file-input-sync", "sync");
    wireQrUpload("btn-prof-upload-qr", "qr-file-input-prof", "profile");

    if ($("btn-signout")) {
        $("btn-signout").onclick = async () => {
            const btn = $("btn-signout");
            setBtnBusy(btn, true, "Logging out...");
            showBusy("Logging out...");
            try {
                writeLocalSave(true);
                saveView(true);
                closeSyncDataPopup();
                localStorage.setItem(SIGNED_OUT_KEY, "1");
                try {
                    await apiFetch("/api/auth/logout", { method: "POST" });
                } catch {
                    await fetch("/api/auth/logout", { method: "POST", credentials: "include" }).catch(() => {});
                }
            } finally {
                setBtnBusy(btn, false);
                hideBusy(true);
            }
            setSessionToken("");
            localAuthoritative = false;
            offlineMode = false;
            pendingLocalRestore = null;
            rewardQueue.length = 0;
            offered = false;
            goalsSeeded = false;
            goalsSeedUid = "";
            lastSpinPaintSig = "";
            show("popup-reward", false);
            clearJoinCode();
            hideTurnTimer();
            if ($("new-player-name")) $("new-player-name").value = "";
            if ($("restore-verify-code")) $("restore-verify-code").value = "";
            onAuth(null);
        };
    }

    function setInlineNameEdit(on: boolean) {
        show("prof-name-display", !on);
        show("prof-name-editor", on);
        if (on && me && $("prof-name-input")) {
            $("prof-name-input").value = me.name || "";
            $("prof-name-input").focus();
            $("prof-name-input").select();
        } else if (!on) {
            paintProfile();
        }
    }

    async function saveInlineName() {
        if (!me || !$("prof-name-input")) return;
        const name = normalizePlayerName($("prof-name-input").value);
        if (!name) { toast("Enter your name"); return; }
        if (name !== me.name) {
            const ok = await saveProfile({ name });
            if (!ok) return;
            toast("Name updated");
        }
        setInlineNameEdit(false);
    }

    if ($("prof-name-save")) $("prof-name-save").onclick = saveInlineName;
    if ($("prof-name-cancel")) $("prof-name-cancel").onclick = () => setInlineNameEdit(false);
    if ($("prof-name-input")) {
        $("prof-name-input").addEventListener("input", () => {
            if (!me || pictureUrl(me.avatar)) return;
            const letter = initialOf($("prof-name-input").value || me.name);
            document.querySelectorAll("[data-avatar]").forEach((el: any) => {
                el.style.backgroundImage = "";
                el.textContent = letter;
            });
        });
        $("prof-name-input").addEventListener("keydown", (e: KeyboardEvent) => {
            if (e.key === "Enter") { e.preventDefault(); saveInlineName(); }
            else if (e.key === "Escape") { e.preventDefault(); setInlineNameEdit(false); }
        });
    }
    // Home avatar is display-only; Profile is opened from the bottom nav tab.
    $("nav-profile").onclick = () => { setInlineNameEdit(false); showTab("profile"); };
    $("btn-claim").onclick = claim;
    if ($("rw-ok")) $("rw-ok").onclick = closeRewardPopup;
    if ($("rw-close")) $("rw-close").onclick = closeRewardPopup;
    if ($("goals-tabs")) {
        $("goals-tabs").onclick = (e: any) => {
            const btn = e.target.closest("[data-gperiod]");
            if (!btn) return;
            activeGoalPeriod = btn.dataset.gperiod;
            paintGoals();
        };
    }
    if ($("bonus-days")) {
        $("bonus-days").onclick = (e: any) => {
            const tile = e.target.closest("[data-bday]");
            if (!tile) return;
            const n = Number(tile.dataset.bday);
            const { claimed, day } = bonusState();
            const r = REWARDS[Math.max(0, Math.min(REWARDS.length - 1, n - 1))];
            const rName = r.type === "gems" ? "diamonds" : r.type === "spins" ? "spins" : "coins";
            if (n === day && !claimed) { claim(); return; }
            if (n < day || (n === day && claimed)) toast(`Day ${n} reward already claimed!`);
            else {
                const wait = Math.max(1, n - day);
                toast(`Day ${n} unlocks in ${wait} day${wait === 1 ? "" : "s"} · +${r.amount.toLocaleString("en-US")} ${rName}`);
            }
        };
    }
    if ($("goals-list")) {
        $("goals-list").onclick = (e: any) => {
            const btn = e.target.closest("[data-claim-goal]");
            if (btn) { claimGoal(btn.dataset.claimGoal); return; }
            const card = e.target.closest("[data-goal-id]");
            if (!card || !me) return;
            const g = GOALS_DEF[activeGoalPeriod].find(x => x.id === card.dataset.goalId);
            if (!g) return;
            const bucket = normalizeGoals(me.goals)[activeGoalPeriod];
            const val = Math.min(g.target, bucket[g.metric] || 0);
            const isClaimed = bucket.claimed.includes(g.id);
            if (isClaimed) { toast("Reward already claimed!"); return; }
            if (val >= g.target) { claimGoal(g.id); return; }
            const left = g.target - val;
            const rName = g.type === "gems" ? "diamonds" : "coins";
            toast(`${g.label}: ${left} more to earn +${g.amount.toLocaleString("en-US")} ${rName}`);
        };
    }
    if ($("btn-event-goals")) $("btn-event-goals").onclick = (e: any) => { e.stopPropagation(); showTasksView("goals"); };
    if ($("card-open-goals")) $("card-open-goals").onclick = () => showTasksView("goals");
    if ($("btn-event-bonus")) $("btn-event-bonus").onclick = (e: any) => { e.stopPropagation(); showTasksView("bonus"); };
    if ($("card-open-bonus")) $("card-open-bonus").onclick = () => showTasksView("bonus");
    if ($("btn-goals-back")) $("btn-goals-back").onclick = () => showTasksView("hub");
    if ($("btn-bonus-back")) $("btn-bonus-back").onclick = () => showTasksView("hub");
    $("nav-home").onclick = () => showTab("home");
    $("nav-event").onclick = () => { paintBonus(); paintGoals(); showTab("event"); };
    $("btn-spin").onclick = () => openSpin(false);
    $("btn-wheel").onclick = spin;
    function closeSpinWon() {
        show("spin-won", false);
        show("spin-wheel-view", true);
        if (!canSpin()) show("popup-spin", false);
    }
    if ($("btn-won-close")) $("btn-won-close").onclick = closeSpinWon;
    drawWheel();
    $("btn-updates").onclick = () => show("popup-updates", true);
    const scPanel = $("sc-dropdown-panel") as HTMLElement | null;
    let activeSoundBtn: HTMLElement | null = null;
    function syncSoundButtons() {
        const isOpen = !!scPanel && !scPanel.classList.contains("hidden");
        document.querySelectorAll<HTMLElement>("[data-open-sounds]").forEach((btn) => {
            const active = isOpen && btn === activeSoundBtn;
            btn.classList.toggle("is-open", active);
            btn.setAttribute("aria-expanded", String(active));
            const label = btn.querySelector(".cs-label");
            if (label) label.textContent = active ? "Close Dropdown" : "Customise Sounds";
        });
    }
    function revertSoundDraft() {
        soundCustom.musicVol = savedSoundState.musicVol;
        soundCustom.sfxVol = savedSoundState.sfxVol;
        soundCustom.disabled = { ...savedSoundState.disabled };
        soundCustom.styles = { ...savedSoundState.styles };
        draftMaster = null;
        SFX.applyGains();
    }
    function closeSoundDropdown() {
        revertSoundDraft();
        if (scPanel) scPanel.classList.add("hidden");
        activeSoundBtn = null;
        syncSoundButtons();
        paintSoundCustom();
    }
    function toggleSoundDropdown(btn: HTMLElement) {
        if (!scPanel) return;
        const alreadyHere = !scPanel.classList.contains("hidden") && activeSoundBtn === btn;
        if (alreadyHere) {
            closeSoundDropdown();
            return;
        }
        btn.insertAdjacentElement("afterend", scPanel);
        paintSoundCustom();
        scPanel.classList.remove("hidden");
        activeSoundBtn = btn;
        syncSoundButtons();
    }
    $("btn-settings").onclick = () => {
        closeSoundDropdown();
        show("popup-settings", true);
    };
    document.querySelectorAll("[data-setting]").forEach((b: any) => { b.onclick = () => toggleSetting(b.dataset.setting); });
    document.addEventListener("click", (e: any) => {
        const btn = e.target && e.target.closest ? e.target.closest("[data-open-sounds]") as HTMLElement | null : null;
        if (btn) toggleSoundDropdown(btn);
        if (e.target && e.target.closest && scPanel && !scPanel.classList.contains("hidden")) {
            const closeBtn = e.target.closest("[data-close]");
            if (closeBtn) {
                const ov = closeBtn.closest(".overlay");
                if (ov && ov.id === "popup-settings") closeSoundDropdown();
            }
            if (e.target.closest("#g-quit-no, #g-quit-x, #g-quit-yes, #five-yes, [data-shut]")) closeSoundDropdown();
        }
    });
    const scMusicVol = $("sc-music-vol") as HTMLInputElement | null;
    if (scMusicVol) scMusicVol.addEventListener("input", () => {
        soundCustom.musicVol = clampSoundVol(scMusicVol.value);
        SFX.applyGains();
        paintSoundCustom();
    });
    const scSfxVol = $("sc-sfx-vol") as HTMLInputElement | null;
    if (scSfxVol) scSfxVol.addEventListener("input", () => {
        soundCustom.sfxVol = clampSoundVol(scSfxVol.value);
        SFX.applyGains();
        paintSoundCustom();
    });
    const scList = $("sound-custom-list");
    if (scList) {
        scList.addEventListener("click", (e: any) => {
            const copyBtn = e.target.closest("[data-sound-copy]") as HTMLElement | null;
            if (copyBtn) {
                const id = copyBtn.dataset.soundCopy || "";
                const item = findSoundItem(id);
                if (!item) return;
                const idx = clampStyle(soundCustom.styles[id] || 0);
                const presetName = item.presets[idx] || item.presets[0];
                const fullName = `${item.label}: ${presetName}`;
                copyTextSafe(fullName).then((ok) => {
                    if (ok) {
                        copyBtn.classList.add("is-copied");
                        copyBtn.innerHTML = `${CHECK_ICON_SVG}<span>Copied</span>`;
                        toast(`Copied: ${fullName}`);
                        window.setTimeout(() => {
                            copyBtn.classList.remove("is-copied");
                            copyBtn.innerHTML = `${COPY_ICON_SVG}<span>Copy</span>`;
                        }, 1300);
                    } else {
                        toast(fullName);
                    }
                });
                return;
            }
            const previewBtn = e.target.closest("[data-sound-preview]") as HTMLElement | null;
            if (previewBtn) {
                const id = previewBtn.dataset.soundPreview || "";
                if (soundCustom.sfxVol === 0) toast("Sound Effects volume is 0%");
                SFX.preview(id);
                previewBtn.classList.add("is-playing");
                setTimeout(() => previewBtn.classList.remove("is-playing"), 280);
                return;
            }
            const toggleBtn = e.target.closest("[data-sound-toggle]") as HTMLElement | null;
            if (toggleBtn) {
                const id = toggleBtn.dataset.soundToggle || "";
                if (!id) return;
                if (soundCustom.disabled[id]) delete soundCustom.disabled[id];
                else soundCustom.disabled[id] = true;
                paintSoundCustom();
            }
        });
        scList.addEventListener("change", (e: any) => {
            const sel = e.target.closest("[data-sound-style]") as HTMLSelectElement | null;
            if (!sel) return;
            const id = sel.dataset.soundStyle || "";
            if (!id) return;
            const styleIdx = clampStyle(sel.value);
            if (styleIdx === 0) delete soundCustom.styles[id];
            else soundCustom.styles[id] = styleIdx;
            paintSoundCustom();
            if (soundCustom.sfxVol === 0) toast("Sound Effects volume is 0%");
            SFX.preview(id, styleIdx);
        });
    }
    const setMasterFlags = (music: boolean, sound: boolean) => {
        settings.music = music;
        settings.sound = sound;
        try { localStorage.setItem("ludo-settings", JSON.stringify(settings)); } catch { /* storage blocked */ }
        paintSettings();
        SFX.sync();
        if (user) {
            settingsSyncPending = true;
            const nextSettings = { music, sound };
            if (me) me.settings = nextSettings;
            saveProfile({ settings: nextSettings }).finally(() => { settingsSyncPending = false; });
        }
    };
    if ($("sc-all-on")) $("sc-all-on")!.onclick = () => {
        soundCustom.disabled = {};
        if (soundCustom.musicVol === 0) soundCustom.musicVol = 100;
        if (soundCustom.sfxVol === 0) soundCustom.sfxVol = 100;
        draftMaster = { music: true, sound: true };
        SFX.applyGains();
        paintSoundCustom();
    };
    if ($("sc-reset")) $("sc-reset")!.onclick = () => {
        soundCustom.musicVol = 100;
        soundCustom.sfxVol = 100;
        soundCustom.disabled = {};
        soundCustom.styles = {};
        draftMaster = { music: true, sound: true };
        SFX.applyGains();
        paintSoundCustom();
    };
    if ($("sc-all-off")) $("sc-all-off")!.onclick = () => {
        const allOff: Record<string, boolean> = {};
        ALL_SOUND_IDS.forEach(id => { allOff[id] = true; });
        soundCustom.disabled = allOff;
        draftMaster = { music: false, sound: false };
        SFX.applyGains();
        paintSoundCustom();
    };
    if ($("sc-save")) $("sc-save")!.onclick = () => {
        saveSoundCustom();
        if (draftMaster) {
            const next = draftMaster;
            draftMaster = null;
            setMasterFlags(next.music, next.sound);
        } else {
            paintSoundCustom();
        }
        SFX.applyGains();
        SFX.sync();
        toast("Sound settings saved");
    };
    paintSettings();
    $("btn-edit").onclick = openEdit;
    if ($("btn-edit-cancel")) $("btn-edit-cancel").onclick = () => editing(false);
    if ($("prof-copy-id")) {
        $("prof-copy-id").onclick = async () => {
            if (!user) return;
            const code = me?.pid || pidOf(user.uid);
            const tag = document.querySelector("#prof-copy-id .prof-copy-tag");
            try {
                await navigator.clipboard.writeText(code);
                if (tag) { tag.textContent = "COPIED"; setTimeout(() => { tag.textContent = "COPY"; }, 1800); }
                toast(`Player ID copied: ${code}`);
            } catch {
                toast(`Your player ID is ${code}`);
            }
        };
    }
    if ($("btn-analytics")) $("btn-analytics").onclick = () => { paintAnalytics(); show("popup-analytics", true); };
    $("btn-continue").onclick = saveEdit;
    $("edit-name").addEventListener("input", paintPicker);
    $("edit-file").onchange = (e: any) => { readPhoto(e.target.files[0]); e.target.value = ""; };
    $("pics").onclick = (e: any) => {
        const tile = e.target.closest(".pic");
        if (!tile) return;
        if (tile.hasAttribute("data-add")) { $("edit-file").click(); return; }
        if (tile.hasAttribute("data-clear")) { draft = ""; paintPicker(); }
    };
    document.addEventListener("click", (e: any) => {
        const close = e.target.closest("[data-close]");
        if (close) {
            const ov = close.closest(".overlay");
            if (ov && ov.id === "popup-sync-data") { closeSyncDataPopup(); return; }
            if (ov && ov.id === "popup-welcome-id") { closeWelcomeIdPopup(); return; }
            if (ov) ov.classList.add("hidden");
            saveView(false);
            return;
        }
        const soon = e.target.closest("[data-soon]");
        if (soon) toast(`${soon.dataset.soon}: coming soon`);
    });

    const diceIcon = (n: number) => {
        const pos = ({ 5: [[9, 9], [23, 9], [16, 16], [9, 23], [23, 23]], 6: [[10, 8], [22, 8], [10, 16], [22, 16], [10, 24], [22, 24]] } as any)[n];
        return `<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="2" y="2" width="28" height="28" rx="6" fill="#f4f4f8" stroke="#b9bfd3" stroke-width="1.5"/>${pos.map(([x, y]: number[]) => `<circle cx="${x}" cy="${y}" r="3" fill="#5a3a9a"/>`).join("")}</svg>`;
    };
    const FR_MODES = [
        { label: "2P/3P/4P", icon: icHtml("ic-dice"), slots: 3 },
        { label: "5P", icon: diceIcon(5), slots: 4 },
        { label: "6P", icon: diceIcon(6), slots: 5 }
    ];
    const FR_ENTRIES = [50, 100, 250, 500, 1000, 2500, 5000];
    const FR_COLORS = [
        { id: "blue", hex: "#1673d8", tint: "#0a2f7a" },
        { id: "red", hex: "#e0222a", tint: "#7d0a10" },
        { id: "green", hex: "#1fa83a", tint: "#0b5a1f" },
        { id: "yellow", hex: "#ffc61a", tint: "#7a5600" },
        { id: "orange", hex: "#f7931e", tint: "#7a3d00" },
        { id: "purple", hex: "#b02cf5", tint: "#46106a" }
    ];
    const FR_RULE_LABELS: Record<"normal" | "team" | "kill", string> = {
        normal: "Normal",
        team: "Team Play",
        kill: "Kill to Enter"
    };
    const FR_RULE_NOTES: Record<"normal" | "team" | "kill", string> = {
        normal: "Classic Ludo rules",
        team: "2v2 (4P) or 3v3 (6P) · Teammates share safety & win together",
        kill: "Kill an opponent coin first to unlock your home entrance (✕)"
    };
    const FR_RULE_CARDS: { id: "normal" | "team" | "kill"; label: string; icon: string }[] = [
        {
            id: "normal",
            label: "Normal",
            icon: `<svg viewBox="0 0 36 36" aria-hidden="true"><rect x="3" y="3" width="30" height="30" rx="6" fill="#f4f4f8" stroke="#b9bfd3" stroke-width="1.5"/><path d="M18 7l2.9 6.1 6.7.9-4.9 4.7 1.2 6.7L18 22.2l-5.9 3.2 1.2-6.7-4.9-4.7 6.7-.9Z" fill="#ffc61a" stroke="#7a4400" stroke-width="1.3" stroke-linejoin="round"/></svg>`
        },
        {
            id: "team",
            label: "Team Play",
            icon: `<svg viewBox="0 0 36 36" aria-hidden="true"><rect x="3" y="3" width="30" height="30" rx="6" fill="#f4f4f8" stroke="#b9bfd3" stroke-width="1.5"/><circle cx="12.5" cy="13" r="4" fill="#1769e0"/><path d="M6.5 26c0-4.5 12-4.5 12 0Z" fill="#1769e0"/><circle cx="23.5" cy="13" r="4" fill="#e0222a"/><path d="M17.5 26c0-4.5 12-4.5 12 0Z" fill="#e0222a"/></svg>`
        },
        {
            id: "kill",
            label: "Kill to Enter",
            icon: `<svg viewBox="0 0 36 36" aria-hidden="true"><rect x="3" y="3" width="30" height="30" rx="6" fill="#f4f4f8" stroke="#b9bfd3" stroke-width="1.5"/><path d="M11 11L25 25M25 11L11 25" stroke="#c40000" stroke-width="4.2" stroke-linecap="round"/><circle cx="18" cy="18" r="3" fill="#fff" stroke="#c40000" stroke-width="1.5"/></svg>`
        }
    ];
    const PREF_COLOR_KEY = "ludo-pref-color";
    let savedPrefColor = 0;
    try {
        const rawPref = Number(localStorage.getItem(PREF_COLOR_KEY));
        if (Number.isInteger(rawPref) && rawPref >= 0 && rawPref <= 5) savedPrefColor = rawPref;
    } catch { /* ignore */ }
    const fr = { mode: 0, rule: "normal" as "normal" | "team" | "kill", entry: 0, color: savedPrefColor, code: "", voice: false };
    const persistPrefColor = (c: number) => {
        savedPrefColor = c;
        try { localStorage.setItem(PREF_COLOR_KEY, String(c)); } catch { /* ignore */ }
    };
    const setFrKeypad = (visible: boolean) => {
        show("fr-keypad", visible);
        const inp = $("fr-code-in");
        if (inp) inp.classList.toggle("active", visible);
    };
    const clearJoinCode = () => {
        const inp = $("fr-code-in");
        if (inp) inp.value = "";
    };
    const assignLocalColors = (players: any[], myUid: string, myPref: number, roomColors: Record<string, number> | undefined, paletteLen: number): number[] => {
        const n = Math.max(1, paletteLen);
        const safePref = ((Math.floor(Number(myPref) || 0) % n) + n) % n;
        const used = new Set<number>();
        const out = new Array<number>(players.length).fill(-1);
        const myIdx = players.findIndex((p: any) => p && p.uid === myUid);
        if (myIdx >= 0) {
            out[myIdx] = safePref;
            used.add(safePref);
        }
        players.forEach((p: any, idx: number) => {
            if (out[idx] >= 0) return;
            const pref = roomColors && p && typeof roomColors[p.uid] === "number" ? roomColors[p.uid] : idx;
            const safe = ((Math.floor(pref) % n) + n) % n;
            if (!used.has(safe)) {
                out[idx] = safe;
                used.add(safe);
            }
        });
        players.forEach((_p: any, idx: number) => {
            if (out[idx] >= 0) return;
            for (let c = 0; c < n; c++) {
                if (!used.has(c)) {
                    out[idx] = c;
                    used.add(c);
                    break;
                }
            }
            if (out[idx] < 0) out[idx] = idx % n;
        });
        return out;
    };
    const DEV_FACES = ["m4", "m6", "m3", "m7", "m5"];
    const frColorCount = () => fr.mode === 2 ? 6 : fr.mode === 1 ? 5 : 4;
    function frSlots() {
        const hostP = Net.hostPlayer();
        const hostAv = $("fr-host-avatar");
        const hostNameEl = $("fr-host-name");
        const hostRoleEl = $("fr-host-role");
        if (hostAv && hostP) {
            const hPic = hostP.pic || "";
            hostAv.style.backgroundImage = hPic ? `url("${hPic}")` : "";
            hostAv.textContent = hPic ? "" : initialOf(hostP.name);
        }
        if (hostNameEl && hostP) {
            const isHostMe = !!(user && hostP.uid === user.uid);
            hostNameEl.textContent = Net.on && isHostMe ? `${hostP.name} (You)` : (hostP.name || "Host");
        }
        const frBalHtml = (coinsVal: any, gemsVal: any, extraCls = "") => {
            if (coinsVal === undefined && gemsVal === undefined) return "";
            const c = coinsVal === undefined ? "" : `<span class="fr-bal-c"><svg class="ic" aria-hidden="true"><use href="#ic-coin"/></svg>${Number(coinsVal || 0).toLocaleString("en-US")}</span>`;
            const g = gemsVal === undefined ? "" : `<span class="fr-bal-g"><svg class="ic" aria-hidden="true"><use href="#ic-gem"/></svg>${Number(gemsVal || 0).toLocaleString("en-US")}</span>`;
            return `<div class="fr-bal${extraCls ? " " + extraCls : ""}">${c}${g}</div>`;
        };
        const hostBalEl = $("fr-host-bal");
        if (hostBalEl) {
            if (hostP) {
                const isHostMe = !!(user && hostP.uid === user.uid);
                const hc = isHostMe && me ? me.coins : hostP.coins;
                const hg = isHostMe && me ? me.gems : hostP.gems;
                const hasBal = hc !== undefined || hg !== undefined;
                hostBalEl.innerHTML = hasBal
                    ? (hc === undefined ? "" : `<span class="fr-bal-c"><svg class="ic" aria-hidden="true"><use href="#ic-coin"/></svg>${Number(hc || 0).toLocaleString("en-US")}</span>`)
                        + (hg === undefined ? "" : `<span class="fr-bal-g"><svg class="ic" aria-hidden="true"><use href="#ic-gem"/></svg>${Number(hg || 0).toLocaleString("en-US")}</span>`)
                    : "";
                hostBalEl.classList.toggle("hidden", !hasBal);
            } else {
                hostBalEl.innerHTML = "";
                hostBalEl.classList.add("hidden");
            }
        }
        if (hostRoleEl) hostRoleEl.classList.toggle("hidden", !Net.on);

        const members = Net.joinedMembers();
        $("fr-slots").innerHTML = Array.from({ length: FR_MODES[fr.mode].slots }, (_, i) => {
            const friend = members[i];
            const bot = friend
                ? [esc(friend.name), "", 0, friend.pic || ""]
                : AUTO_DEVELOPER && !Net.on && !members.length
                    ? [esc(devName(i + 1, FR_MODES[fr.mode].slots + 1)), "", 0, i === 0 ? devPic() : ""]
                    : null;
            const style = bot && bot[3] ? ` style='background-image:url("${bot[3]}")'` : "";
            const inner = !bot ? FR_SLOT : bot[3] ? "" : `<span style="font-family:'Lilita One',sans-serif;font-size:36px;line-height:1;color:#ffe25a;text-shadow:0 2px 0 #041845">${esc(initialOf(friend ? friend.name : bot[0]))}</span>`;
            const label = friend ? `${bot![0]}${user && friend.uid === user.uid ? " (You)" : ""}` : (bot ? bot[0] : "");
            const bal = friend
                ? frBalHtml(user && friend.uid === user.uid && me ? me.coins : friend.coins, user && friend.uid === user.uid && me ? me.gems : friend.gems)
                : bot
                    ? frBalHtml(i === 0 ? DEV.coins : BOT_COINS, i === 0 ? DEV.gems : 10)
                    : "";
            return `<span class="seat"><button type="button" class="slot${bot ? " full" : ""}" aria-label="${label || "Add a player"}"${style}>${inner}</button><small>${label}</small>${bal}</span>`;
        }).join("");

        // Waiting-room color preference picker (every player picks their own local view color)
        const rcWrap = $("fr-room-colors-wrap");
        const rcEl = $("fr-room-colors");
        if (rcWrap && rcEl) {
            const showRc = Boolean(Net.on && !Net.started);
            rcWrap.classList.toggle("hidden", !showRc);
            if (showRc) {
                const count = frColorCount();
                const myColor = Math.min(count - 1, Math.max(0, user && Net.colors && typeof Net.colors[user.uid] === "number" ? Net.colors[user.uid] : fr.color));
                rcEl.innerHTML = FR_COLORS.slice(0, count).map((c, i) =>
                    `<button type="button" class="fr-rc-dot${i === myColor ? " on" : ""}" data-room-color="${i}" style="--c:${c.hex}" aria-label="Choose ${c.id}" aria-pressed="${i === myColor}"></button>`
                ).join("");
            }
        }

        // Team Play pre-game selector
        const teamsBox = $("fr-teams");
        const teamsGrid = $("fr-teams-grid");
        const teamsStatus = $("fr-teams-status");
        const teamsLock = $("fr-teams-lock");
        const isTeamRoom = Boolean(Net.on && Net.rule === "team");
        let teamReady = true;
        if (teamsBox && teamsGrid && teamsStatus && teamsLock) {
            teamsBox.classList.toggle("hidden", !isTeamRoom);
            if (isTeamRoom) {
                const targetTotal = fr.mode === 2 ? 6 : 4;
                const cap = targetTotal / 2;
                const locked = Boolean(Net.started || Net.teamsLocked);
                teamsLock.classList.toggle("hidden", !locked);
                const list = Array.isArray(Net.players) ? Net.players : [];
                const teamOfUid = (uid: string): 0 | 1 => (Net.teams && Net.teams[uid] === 1) ? 1 : 0;
                const t0 = list.filter((p: any) => teamOfUid(p.uid) === 0);
                const t1 = list.filter((p: any) => teamOfUid(p.uid) === 1);
                const myTeam = user ? teamOfUid(user.uid) : 0;
                teamReady = list.length === targetTotal && t0.length === cap && t1.length === cap;
                teamsStatus.classList.toggle("ok", teamReady);
                teamsStatus.textContent = locked
                    ? `Teams are locked (${cap}v${cap})`
                    : teamReady
                        ? `Balanced ${cap}v${cap}! Ready to start`
                        : `Need ${targetTotal} players balanced (${cap} vs ${cap}) · Currently ${t0.length} vs ${t1.length}`;
                const renderCol = (teamIdx: 0 | 1, arr: any[]) => {
                    const slotsHtml = Array.from({ length: cap }, (_, si) => {
                        const p = arr[si];
                        if (!p) return `<div class="fr-team-slot empty">Empty slot</div>`;
                        const isMe = Boolean(user && p.uid === user.uid);
                        const pic = p.pic || "";
                        const avaStyle = pic ? ` style='background-image:url("${pic}")'` : "";
                        return `<div class="fr-team-slot${isMe ? " me" : ""}"><span class="avatar"${avaStyle}>${pic ? "" : esc(initialOf(p.name))}</span><span class="fr-team-slot-name">${esc(p.name)}${isMe ? " (You)" : ""}</span></div>`;
                    }).join("");
                    const isMine = myTeam === teamIdx;
                    const isFull = arr.length >= cap;
                    const btnHtml = locked
                        ? ""
                        : `<button type="button" class="fr-team-join${isMine ? " mine" : ""}" data-join-team="${teamIdx}"${isMine || isFull ? " disabled" : ""}>${isMine ? "Your Team" : isFull ? "Team Full" : `Join Team ${teamIdx + 1}`}</button>`;
                    return `<div class="fr-team-col${teamIdx === 1 ? " t2" : ""}"><div class="fr-team-title"><span>TEAM ${teamIdx + 1}</span><span>${arr.length}/${cap}</span></div>${slotsHtml}${btnHtml}</div>`;
                };
                teamsGrid.innerHTML = renderCol(0, t0) + renderCol(1, t1);
            }
        }

        const canShowStart = !!((members.length && Net.host) || (AUTO_DEVELOPER && !Net.on && !members.length));
        show("fr-go", canShowStart);
        const startBtn = $("fr-start");
        if (startBtn && Net.on && Net.host) {
            startBtn.disabled = isTeamRoom ? !teamReady : false;
            const sn = $("fr-start-note");
            if (sn) sn.textContent = isTeamRoom && !teamReady ? "Balance teams to start" : "You will start the game";
        } else if ($("fr-start-note")) {
            $("fr-start-note").textContent = "You will start the game";
        }
        show("fr-wait-note", !!(Net.on && !Net.host));
    }
    const FR_SLOT = '<svg viewBox="0 0 64 64" fill="#fff"><circle cx="27" cy="18" r="12"/><path d="M6 52c0-30 42-30 42 0q-21 8-42 0Z"/><circle cx="47" cy="46" r="13" stroke="#5a0a10" stroke-width="2"/><path d="M47 39v14M40 46h14" stroke="#c4141c" stroke-width="5"/></svg>';

    function frStep(name: string) {
        document.querySelectorAll("#popup-friends .fr-step").forEach((s: any) => s.classList.toggle("hidden", s.dataset.s !== name));
        $("popup-friends").dataset.step = name;
        $("popup-friends").style.background = name === "room" ? "#8a0508f0" : "";
    }

    function frTab(name: string) {
        document.querySelectorAll(".fr-tabs button").forEach((b: any) => b.classList.toggle("on", b.dataset.tab === name));
        show("fr-create-opts", name === "create");
        show("fr-create", name === "create");
        show("fr-join", name === "join");
        setFrKeypad(name === "join");
    }

    function frPaint() {
        if (fr.rule === "team" && fr.mode === 1) fr.mode = 0;
        $("fr-modes").innerHTML = FR_MODES.map((m, i) => {
            const dis = fr.rule === "team" && i === 1;
            return `<button type="button" class="fr-mode${i === fr.mode ? " on" : ""}" data-mode="${i}"${dis ? ' disabled style="opacity:.45;cursor:not-allowed"' : ""}><small>${m.label}</small><i>${m.icon}</i>${i === fr.mode ? `<em>${icHtml("ic-check", "ic ic-check")}</em>` : ""}</button>`;
        }).join("");
        if ($("fr-rules")) {
            $("fr-rules").innerHTML = FR_RULE_CARDS.map((r) => {
                const on = r.id === fr.rule;
                return `<button type="button" class="fr-mode fr-rule-card${on ? " on" : ""}" data-rule="${r.id}" aria-pressed="${on}"><small>${r.label}</small><i>${r.icon}</i>${on ? `<em>${icHtml("ic-check", "ic ic-check")}</em>` : ""}</button>`;
            }).join("");
        }
        if ($("fr-rule-note")) $("fr-rule-note").textContent = FR_RULE_NOTES[fr.rule] || FR_RULE_NOTES.normal;
        $("fr-amount").textContent = FR_ENTRIES[fr.entry].toLocaleString("en-US");
        $("fr-minus").disabled = fr.entry === 0;
        $("fr-plus").disabled = fr.entry === FR_ENTRIES.length - 1;
        $("fr-colors").innerHTML = FR_COLORS.slice(0, frColorCount()).map((c, i) => `<button type="button" class="fr-color${i === fr.color ? " on" : ""}" data-color="${i}" style="background:${c.hex}" aria-label="${c.id}">${i === fr.color ? icHtml("ic-check", "ic ic-check") : ""}</button>`).join("");
    }

    $("btn-friends").onclick = () => {
        if (!Net.on) clearJoinCode();
        frStep("players");
        frTab("create");
        frPaint();
        show("popup-friends", true);
        saveView(false);
    };
    if ($("btn-game-history")) {
        $("btn-game-history").onclick = () => {
            const hadItems = GameHistory.list().length > 0;
            paintHistory();
            if (!hadItems && !offlineMode && user && $("history-list")) {
                $("history-list").innerHTML = `<div class="list-loading"><span class="ui-spinner sm" aria-hidden="true"></span><span>Loading history...</span></div>`;
            }
            show("popup-history", true);
            saveView(false);
            if (!offlineMode && user) {
                apiFetch("/api/history").then((res) => {
                    if (res && Array.isArray(res.gameHistory) && me) {
                        me.gameHistory = mergeGameHistory(me.gameHistory, res.gameHistory);
                        writeLocalSave();
                    }
                    if (!$("popup-history").classList.contains("hidden")) paintHistory();
                }).catch(() => {
                    if (!$("popup-history").classList.contains("hidden")) paintHistory();
                });
            }
        };
    }
    if ($("btn-clear-history")) {
        $("btn-clear-history").onclick = () => {
            if (!GameHistory.list().length) return;
            show("popup-history-clear", true);
        };
    }
    if ($("btn-confirm-clear-history")) {
        $("btn-confirm-clear-history").onclick = async () => {
            show("popup-history-clear", false);
            showBusy("Clearing history...");
            try {
                await GameHistory.clear();
            } finally {
                hideBusy();
            }
        };
    }
    if ($("hist-filters")) {
        $("hist-filters").onclick = (e: any) => {
            const btn = e.target.closest("[data-hfilter]");
            if (!btn) return;
            historyFilter = btn.dataset.hfilter || "all";
            paintHistory();
        };
    }
    if ($("history-list")) {
        $("history-list").onclick = (e: any) => {
            const btn = e.target.closest("[data-dl-history]");
            if (!btn) return;
            const id = btn.dataset.dlHistory;
            const entry = GameHistory.list().find(h => h.id === id);
            if (entry) downloadHistoryCard(entry);
        };
    }
    if ($("prof-an-filters")) {
        $("prof-an-filters").onclick = (e: any) => {
            const btn = e.target.closest("[data-afilter]");
            if (!btn) return;
            analyticsFilter = btn.dataset.afilter || "all";
            paintAnalytics();
        };
    }
    if ($("prof-an-body")) {
        $("prof-an-body").onclick = (e: any) => {
            const modeBtn = e.target.closest("[data-an-mode]");
            if (modeBtn) {
                const mode = modeBtn.dataset.anMode;
                analyticsFilter = analyticsFilter === mode ? "all" : mode;
                paintAnalytics();
                return;
            }
            if (e.target.closest("[data-open-history]") && $("btn-game-history")) {
                $("btn-game-history").click();
            }
        };
    }
    if ($("btn-dl-analytics")) {
        $("btn-dl-analytics").onclick = () => downloadAnalyticsCard(analyticsFilter);
    }
    if ($("btn-dl-analytics-popup")) {
        $("btn-dl-analytics-popup").onclick = () => downloadAnalyticsCard("all");
    }
    $("fr-minus").onclick = () => { fr.entry = Math.max(0, fr.entry - 1); frPaint(); };
    $("fr-plus").onclick = () => { fr.entry = Math.min(FR_ENTRIES.length - 1, fr.entry + 1); frPaint(); };
    $("fr-voice").onclick = () => {
        fr.voice = !fr.voice;
        $("fr-voice").classList.toggle("off", !fr.voice);
        $("fr-voice").setAttribute("aria-checked", String(fr.voice));
        $("fr-voice").firstElementChild.textContent = fr.voice ? "On" : "Off";
    };
    $("fr-next").onclick = () => {
        if (me && me.coins < FR_ENTRIES[fr.entry]) { toast("Not enough coins for this entry"); return; }
        frStep("color");
    };
    if ($("fr-code-in")) {
        $("fr-code-in").onclick = () => {
            setFrKeypad(true);
        };
    }
    if ($("fr-code-back")) {
        $("fr-code-back").onclick = () => {
            const inp = $("fr-code-in") as HTMLInputElement | null;
            if (!inp) return;
            inp.value = inp.value.slice(0, -1);
            SFX.play("click");
        };
    }
    if ($("fr-keypad")) {
        $("fr-keypad").onclick = (e: any) => {
            const btn = e.target.closest("[data-key]");
            const inp = $("fr-code-in") as HTMLInputElement | null;
            if (!btn || !inp) return;
            const k = String(btn.dataset.key || "");
            if (/^\d$/.test(k) && inp.value.length < 4) {
                inp.value += k;
            }
            SFX.play("click");
        };
    }
    document.addEventListener("keydown", (e: KeyboardEvent) => {
        const pop = $("popup-friends");
        const joinWrap = $("fr-join");
        const inp = $("fr-code-in") as HTMLInputElement | null;
        if (!pop || pop.classList.contains("hidden") || !joinWrap || joinWrap.classList.contains("hidden") || !inp) return;
        const active = document.activeElement;
        if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA") && active !== inp) return;
        if (/^\d$/.test(e.key)) {
            if (inp.value.length < 4) inp.value += e.key;
            setFrKeypad(true);
            e.preventDefault();
        } else if (e.key === "Backspace") {
            inp.value = inp.value.slice(0, -1);
            e.preventDefault();
        } else if (e.key === "Enter" && inp.value.length === 4) {
            $("fr-join-btn").click();
            e.preventDefault();
        }
    });
    $("fr-join-btn").onclick = async () => {
        if ($("fr-code-in").value.length !== 4) { toast("Enter the 4-digit room code"); return; }
        const code = $("fr-code-in").value, btn = $("fr-join-btn");
        setBtnBusy(btn, true, "Joining...");
        showBusy("Joining room...");
        try {
            const ready = await ensureOnlineRoomSession();
            if (!ready) {
                $("fr-code-in").value = code;
                toast("Unable to connect right now. Please try again.");
                return;
            }
            Net.leave();
            const error = await Net.join(code);
            if (error) {
                $("fr-code-in").value = code;
                toast(error);
                return;
            }
            clearJoinCode();
            show("fr-vs", true);
            show("fr-chest", false);
            frStep("room");
            saveView(false);
        } catch (e: any) {
            $("fr-code-in").value = code;
            toast(e?.message || "Could not join room.");
        } finally {
            setBtnBusy(btn, false);
            hideBusy();
        }
    };
    $("fr-create-room").onclick = async () => {
        const btn = $("fr-create-room");
        setBtnBusy(btn, true, "Creating...");
        showBusy("Creating room...");
        try {
            const ready = await ensureOnlineRoomSession();
            if (!ready) {
                toast("Unable to connect right now. Please try again.");
                return;
            }
            Net.leave();
            fr.code = await Net.create();
        } catch (e: any) {
            toast(e?.message || "Could not create the room.");
            return;
        } finally {
            setBtnBusy(btn, false);
            hideBusy();
        }
        clearJoinCode();
        $("fr-room").textContent = fr.code;
        const type = ["Classic", "5 Players", "6 Players"][fr.mode];
        const ruleLabel = FR_RULE_LABELS[fr.rule] || "Normal";
        $("fr-info").textContent = `${type} · ${ruleLabel} > Entry Amount : ${FR_ENTRIES[fr.entry]} > Voice : ${fr.voice ? "On" : "Off"}`;
        show("fr-vs", true);
        show("fr-chest", false);
        setBtnBusy($("fr-start"), false);
        $("fr-start").classList.remove("gone");
        frSlots();
        frStep("room");
        saveView(false);
    };
    document.querySelectorAll("[data-tool]").forEach((b: any) => { b.onclick = () => toggleSetting(b.dataset.tool); });
    $("fr-slots").onclick = (e: any) => {
        const slot = e.target.closest(".slot");
        if (!slot) return;
        toast("Share the room code with your friends");
    };
    function stepBackFriends() {
        const leavingRoom = Net.on;
        if (leavingRoom) showBusy("Leaving room...");
        Net.leave();
        clearJoinCode();
        if ($("popup-friends").dataset.step === "color") frStep("players");
        else show("popup-friends", false);
        saveView(false);
        if (leavingRoom) setTimeout(() => hideBusy(), 220);
    }
    if ($("friends-back")) $("friends-back").onclick = stepBackFriends;
    $("popup-friends").addEventListener("click", (e: any) => {
        const rc = e.target.closest("[data-room-color]");
        if (rc && Net.on && Net.code && !Net.started) {
            const c = Number(rc.dataset.roomColor);
            const code = Net.code;
            fr.color = c;
            persistPrefColor(c);
            (async () => {
                const wsAck = await LiveSync.sendColor(code, c);
                if (wsAck) {
                    if (!wsAck.ok) toast(wsAck.error || "Could not update color");
                    return;
                }
                try {
                    const res = await apiFetch(`/api/rooms/${encodeURIComponent(code)}/color`, {
                        method: "POST",
                        body: JSON.stringify({ color: c })
                    });
                    if (res && res.room) Net.applyRoom(res.room);
                } catch (err: any) {
                    toast(err?.message || "Could not update color");
                }
            })();
            return;
        }
        const jt = e.target.closest("[data-join-team]");
        if (jt && Net.on && Net.code && Net.rule === "team" && !Net.started && !Net.teamsLocked) {
            const team = Number(jt.dataset.joinTeam);
            const code = Net.code;
            jt.disabled = true;
            (async () => {
                const wsAck = await LiveSync.sendTeam(code, team);
                if (wsAck) {
                    if (!wsAck.ok) {
                        toast(wsAck.error || "Could not switch team");
                        frSlots();
                    }
                    return;
                }
                try {
                    const res = await apiFetch(`/api/rooms/${encodeURIComponent(code)}/team`, {
                        method: "POST",
                        body: JSON.stringify({ team })
                    });
                    if (res && res.room) Net.applyRoom(res.room);
                } catch (err: any) {
                    toast(err?.message || "Could not switch team");
                    frSlots();
                }
            })();
            return;
        }
        const t = e.target.closest("[data-mode],[data-rule],[data-color],[data-tab]");
        if (!t) return;
        if (t.dataset.rule) {
            fr.rule = t.dataset.rule;
            if (fr.rule === "team" && fr.mode === 1) {
                fr.mode = 0;
                if (fr.color >= frColorCount()) fr.color = 0;
                toast("Team Play uses 4P (2v2) or 6P (3v3)");
            }
        }
        if (t.dataset.mode) {
            const nextMode = Number(t.dataset.mode);
            if (fr.rule === "team" && nextMode === 1) {
                toast("Team Play supports 4P (2v2) or 6P (3v3)");
                return;
            }
            fr.mode = nextMode;
            if (fr.color >= frColorCount()) fr.color = 0;
        }
        if (t.dataset.color) {
            fr.color = Number(t.dataset.color);
            persistPrefColor(fr.color);
        }
        if (t.dataset.tab) frTab(t.dataset.tab);
        frPaint();
    });

    function pidOf(uid: string) {
        if (me && user && uid === user.uid && me.pid) return me.pid;
        let h = 7;
        for (const c of uid) h = (h * 31 + c.charCodeAt(0)) >>> 0;
        return String(1000 + h % 9000);
    }

    function paintFriends() {
        paintShare();
        const list = myFriends;
        $("soc-list").innerHTML = list.length
            ? list.map((f: any) => {
                const pic = pictureUrl(f.avatar || "", f.photoURL || "");
                const avaStyle = pic ? ` style='background-image:url("${pic.replace(/"/g, "%22")}")'` : "";
                const avaText = pic ? "" : esc(String(f.name).charAt(0).toUpperCase());
                const fc = f.coins === undefined ? "" : `<span class="fr-bal-c"><svg class="ic" aria-hidden="true"><use href="#ic-coin"/></svg>${Number(f.coins || 0).toLocaleString("en-US")}</span>`;
                const fg = f.gems === undefined ? "" : `<span class="fr-bal-g"><svg class="ic" aria-hidden="true"><use href="#ic-gem"/></svg>${Number(f.gems || 0).toLocaleString("en-US")}</span>`;
                const fbal = fc || fg ? `<div class="fr-bal soc-bal">${fc}${fg}</div>` : "";
                return `<li><span class="avatar"${avaStyle}>${avaText}</span><div><b>${esc(f.name)}</b><small>ID : ${esc(f.pid)}${f.online ? ` · ${icHtml("ic-dot-online", "ic ic-dot")} Online` : ""}</small>${fbal}</div><button type="button" data-soon="Invite">Invite</button></li>`;
            }).join("")
            : "";
    }

    async function addFriend() {
        if (!user || !me) return;
        const id = $("soc-id").value.trim();
        if (!/^\d{4}$/.test(id)) { toast("Enter a 4-digit Player ID"); return; }
        if (id === pidOf(user.uid)) { toast("That is your own ID"); return; }
        if (myFriends.some((f: any) => f.pid === id)) { toast("Already your friend"); return; }
        const btn = $("soc-add");
        setBtnBusy(btn, true, "Adding...");
        try {
            const res = await apiFetch("/api/friends/add", {
                method: "POST",
                body: JSON.stringify({ pid: id })
            });
            if (Array.isArray(res.friends)) {
                myFriends = res.friends;
                paintFriends();
            }
            $("soc-id").value = "";
            show("popup-friend", false);
            toast(`${res.added?.name || "Friend"} added to Friends`);
        } catch (e: any) {
            toast(e?.message || "Could not add friend.");
        } finally {
            setBtnBusy(btn, false);
        }
    }

    $("nav-social").onclick = () => showTab("friends");
    $("fl-add").onclick = () => {
        $("soc-id").value = "";
        show("popup-friend", true);
    };
    $("soc-pad").onclick = (e: any) => {
        const key = e.target.closest("[data-key]");
        if (!key) return;
        const input = $("soc-id");
        input.value = key.dataset.key === "del" ? input.value.slice(0, -1) : (input.value + key.dataset.key).slice(0, 4);
    };
    $("soc-add").onclick = addFriend;

    let startPassSquare: any, startPassStar: any, startDevSquare: any, startDevStar: any, passPlayers = 2, passTarget: "pass" | "dev" = "pass";
    const paintPass = () => {
        const isDev = passTarget === "dev";
        if (!isDev && passPlayers > 6) passPlayers = 6;
        if ($("pass-title")) $("pass-title").textContent = isDev ? "DEVELOPER" : "PASS N PLAY";
        document.querySelectorAll("#popup-pass .pass-counts").forEach((el: any) => el.classList.toggle("is-dev", isDev));
        document.querySelectorAll("[data-players]").forEach((b: any) => b.setAttribute("aria-pressed", String(Number(b.dataset.players) === passPlayers)));
    };

    let sharing: any = null;

    function paintShare() {
        if (!user) return;
        $("share-code").textContent = pidOf(user.uid);
        const list = myFriends;
        const cur = $("share-to") ? $("share-to").value : "";
        $("share-list").innerHTML = list.length
            ? list.map((f: any) => `<button type="button" class="sc-friend-btn${cur === f.pid ? " on" : ""}" data-pick="${esc(f.pid)}">${esc(f.name)} · ${esc(f.pid)}</button>`).join("")
            : '<span class="sc-no-friends">Add friends in Friends tab for quick pick</span>';
    }

    $("btn-share").onclick = () => {
        if (!user || !me) return;
        $("share-to").value = $("share-amount").value = "";
        markAmount();
        paintShare();
        paintProfile();
        show("popup-share", true);
    };
    $("share-copy").onclick = (e: any) => copyInvite(e.currentTarget, pidOf(user.uid), "Copied", "Copy", "ID copied", "Could not copy the ID");
    $("share-list").onclick = (e: any) => {
        const b = e.target.closest("[data-pick]");
        if (b) { $("share-to").value = b.dataset.pick; paintShare(); }
    };

    function markAmount() {
        document.querySelectorAll("[data-amount]").forEach((b: any) => b.classList.toggle("active", b.dataset.amount === $("share-amount").value));
    }
    document.querySelectorAll("[data-amount]").forEach((b: any) => { b.onclick = () => { $("share-amount").value = b.dataset.amount; markAmount(); }; });
    $("share-amount").oninput = (e: any) => { e.target.value = e.target.value.replace(/\D/g, ""); markAmount(); };
    $("share-to").oninput = (e: any) => { e.target.value = e.target.value.replace(/\D/g, ""); paintShare(); };

    $("share-send").onclick = async (e: any) => {
        if (!user || !me) return;
        const btn = e.currentTarget, pid = $("share-to").value, amount = Number($("share-amount").value);
        if (!/^\d{4}$/.test(pid)) { toast("Enter your friend's 4-digit Player ID"); return; }
        if (pid === pidOf(user.uid)) { toast("That is your own ID"); return; }
        if (!amount) { toast("Choose an amount"); return; }
        if (amount > me.coins) { toast("Not enough coins"); return; }
        setBtnBusy(btn, true, "Checking...");
        try {
            let to: any = myFriends.find((f: any) => f.pid === pid);
            if (!to) {
                const res = await apiFetch(`/api/players/lookup?pid=${encodeURIComponent(pid)}`);
                to = res.player;
            }
            sharing = { pid, uid: to.uid, name: to.name, amount };
            $("share-ask").textContent = `Send ${amount.toLocaleString("en-US")} coins to ${to.name} (ID ${pid})?`;
            show("popup-share-confirm", true);
        } catch (err: any) {
            console.warn("[share]", err);
            toast(err?.message || "Could not check that ID. Try again.");
        } finally {
            setBtnBusy(btn, false);
        }
    };

    $("share-yes").onclick = async () => {
        const send = sharing;
        if (!send || !user) return;
        sharing = null;
        show("popup-share-confirm", false);
        showBusy("Sending coins...");
        try {
            const res = await apiFetch("/api/share", {
                method: "POST",
                body: JSON.stringify({ pid: send.pid, amount: send.amount })
            });
            if (res.user) applySelfUser(res.user);
            $("share-amount").value = "";
            markAmount();
            toast(`Sent ${send.amount.toLocaleString("en-US")} coins to ${res.toName || send.name}`);
            SFX.play("coin");
        } catch (e: any) {
            console.warn("[share]", e);
            toast(e?.message || "Could not send coins. Try again.");
        } finally {
            hideBusy();
        }
    };

    let INVITE_HOST = 50000, INVITE_JOIN = 25000;
    let myInvite = "", inviteFor = "";
    document.querySelectorAll("[data-inv]").forEach((el: any) => { el.textContent = (el.dataset.inv === "host" ? INVITE_HOST : INVITE_JOIN).toLocaleString("en-US"); });

    function inviteCandidate(n: number) {
        let h = 2166136261;
        for (const c of user.uid + n) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
        return String(1000 + h % 9000);
    }

    function inviteNote(text: string) {
        $("inv-note").textContent = text;
        show("inv-note", !!text);
    }

    function paintCode(code: string) {
        myInvite = code;
        $("inv-code").innerHTML = [...code].map(c => `<i>${esc(c)}</i>`).join("");
    }

    function syncInvite() {
        if (!user || !me) return;
        if (inviteFor !== user.uid) { inviteFor = user.uid; paintInvite(); }
        else if (me.invite) { paintCode(me.invite); inviteNote(""); }
    }

    async function paintInvite() {
        if (!user || !me) return;
        show("inv-enter", !me.invitedBy && !(me.won || me.lost));
        paintCode(me.invite || inviteCandidate(0));
        inviteNote("");
        if ($("inv-list") && !$("inv-list").children.length) {
            $("inv-list").innerHTML = `<li class="list-loading"><span class="ui-spinner sm" aria-hidden="true"></span><span>Loading invites...</span></li>`;
        }
        try {
            const res = await apiFetch("/api/invite");
            if (res.code) {
                me.invite = res.code;
                paintCode(res.code);
            }
            const invited = Array.isArray(res.invited) ? res.invited : [];
            $("inv-count").textContent = `${invited.filter((d: any) => d.claimed).length}/${invited.length} claimed`;
            $("inv-list").innerHTML = invited.map((f: any) => {
                const state = f.claimed
                    ? `${icHtml("ic-check", "ic ic-inline ic-green")} Claimed`
                    : f.ready
                        ? `<button type="button" data-claim="${esc(f.uid)}">Claim</button>`
                        : `${icHtml("ic-lock", "ic ic-inline")} Locked`;
                return `<li><b>${esc(f.name || "A friend")}</b><span>${state}</span></li>`;
            }).join("") || "<li>No friends invited yet.</li>";
        } catch (e: any) {
            console.warn("[invite]", e);
            toast(e?.message || "Could not load invited friends.");
        }
    }

    $("inv-list").onclick = async (e: any) => {
        const b = e.target.closest("[data-claim]");
        if (!b || !user) return;
        setBtnBusy(b, true, "Claiming...");
        const id = b.dataset.claim;
        try {
            const res = await apiFetch("/api/invite/claim", {
                method: "POST",
                body: JSON.stringify({ friendUid: id })
            });
            if (res.user) applySelfUser(res.user);
            toast(`Friend invite reward: +${INVITE_HOST.toLocaleString("en-US")} coins`);
            SFX.play("coin");
            const done = document.createElement("span");
            done.append(svgUse("ic-check", "ic ic-inline ic-green"), " Claimed");
            b.replaceWith(done);
            paintInvite();
        } catch (err: any) {
            setBtnBusy(b, false);
            toast(err?.message || "Could not claim the reward. Try again.");
        }
    };

    $("inv-apply").onclick = async () => {
        if (!user) return;
        const code = $("inv-input").value.trim();
        if (!/^\d{4}$/.test(code)) { toast("Enter the 4-digit invite code."); return; }
        const btn = $("inv-apply");
        setBtnBusy(btn, true, "Applying...");
        try {
            const res = await apiFetch("/api/invite/apply", {
                method: "POST",
                body: JSON.stringify({ code })
            });
            if (res.user) applySelfUser(res.user);
            toast(`You were invited by ${res.hostName}: +${INVITE_JOIN.toLocaleString("en-US")} coins`);
            SFX.play("coin");
            show("inv-enter", false);
        } catch (e: any) {
            console.warn("[invite]", e);
            toast(e?.message || "Could not apply the code. Try again.");
        } finally {
            setBtnBusy(btn, false);
        }
    };

    async function copyInvite(btn: any, text: string, done: string, label: string, message: string, failed: string) {
        try {
            await navigator.clipboard.writeText(text);
            btn.textContent = done;
            btn.classList.add("copied");
            toast(message);
            clearTimeout(btn.timer);
            btn.timer = setTimeout(() => { btn.textContent = label; btn.classList.remove("copied"); }, 2000);
        } catch (e) { toast(failed); }
    }
    $("inv-copy-code").onclick = (e: any) => {
        if (!me.invite) { toast("Your code is not saved yet. Trying again."); paintInvite(); return; }
        copyInvite(e.currentTarget, myInvite, "Code copied", "Copy code", "Code copied", "Could not copy the code");
    };
    $("inv-copy-link").onclick = (e: any) => copyInvite(e.currentTarget, location.origin + location.pathname, "Website link copied", "Copy website link", "Website link copied", "Could not copy the link");
    $("btn-invite").onclick = () => { show("popup-invite", true); paintInvite(); };

    $("btn-developer").onclick = () => { passTarget = "dev"; paintPass(); show("popup-pass", true); };
    $("btn-pass").onclick = () => { passTarget = "pass"; paintPass(); show("popup-pass", true); };
    document.querySelectorAll("[data-players]").forEach((b: any) => { b.onclick = () => { passPlayers = Number(b.dataset.players); paintPass(); }; });
    $("pass-play").onclick = () => {
        show("popup-pass", false);
        if (passTarget === "dev") {
            (passPlayers > 4 ? startDevStar : startDevSquare)(passPlayers);
        } else {
            (passPlayers > 4 ? startPassStar : startPassSquare)(passPlayers);
        }
    };

    const PRIZE_SPLIT = (n: number) => (
        n >= 8 ? [30, 20, 15, 11, 9, 8, 7]
            : n >= 7 ? [35, 22, 16, 11, 9, 7]
                : n >= 6 ? [40, 24, 16, 12, 8]
                    : n === 5 ? [45, 25, 18, 12]
                        : n === 4 ? [50, 30, 20]
                            : n === 3 ? [70, 30]
                                : [100]
    );
    const ordinal = (n: number) => ["1st", "2nd", "3rd"][n - 1] || `${n}th`;

    const Match: any = {
        cur: null,
        start(code: string, room: any) {
            if (!user) return;
            this.cur = {
                uid: user.uid,
                code,
                rule: room.rule === "team" || room.rule === "kill" ? room.rule : "normal",
                entry: room.entry || 0,
                n: (room.uids || []).length,
                claimed: Boolean(room.places && room.places[user.uid])
            };
        },
        prize(m: any, place: number) {
            if (m && m.rule === "team") {
                return place === 1 ? Math.floor((m.entry * m.n) / Math.max(1, Math.floor(m.n / 2))) : 0;
            }
            return Math.floor(m.entry * m.n * (PRIZE_SPLIT(m.n)[place - 1] || 0) / 100);
        },
        async claim(place: number) {
            const m = this.cur;
            if (!m || !this.prize(m, place)) return;
            try {
                const res = await apiFetch(`/api/rooms/${encodeURIComponent(m.code)}/claim`, {
                    method: "POST",
                    body: JSON.stringify({ place })
                });
                if (res && res.user) applySelfUser(res.user);
            } catch (e: any) {
                console.warn("[prize]", e);
                toast(e?.message || "Could not add your prize coins.");
            }
        }
    };

    function addPlace(s: any, pl: number, mine: number, nameOf?: (pl: number) => string, totalSeats?: number) {
        if (!s.places.includes(pl)) s.places.push(pl);
        if (s.rule === "team") {
            if (!Net.replaying && nameOf) {
                toast(`${nameOf(pl)} finished all coins!`);
            }
            return;
        }
        if (pl !== mine) return;
        const place = s.places.length, m = Match.cur;
        const total = totalSeats || (Array.isArray(s.seats) ? s.seats.length : place);
        const prize = m ? Match.prize(m, place) : 0;
        const isLast = place >= total && (PRIZE_SPLIT(total)[place - 1] || 0) === 0;
        Stats.finish(s, isLast ? -1 : mine, mine);
        if (m && m.claimed) return;
        if (m) m.claimed = true;
        if (prize > 0) Match.claim(place);
        if (!Net.replaying) {
            toast(isLast
                ? `You finished Last (${ordinal(place)})!`
                : `You finished ${ordinal(place)}!${m ? ` +${prize.toLocaleString("en-US")} coins` : ""}`);
        }
    }

    function getSeatTeam(s: any, pl: number): number {
        if (s && s.teamsByPl && (s.teamsByPl[pl] === 0 || s.teamsByPl[pl] === 1)) return s.teamsByPl[pl];
        return Math.abs(pl) % 2;
    }

    function settle(s: any, seats: number[], mine: number) {
        if (s.rule === "team" && (seats.length === 4 || seats.length === 6)) {
            let winTeam = -1;
            for (const t of [0, 1]) {
                const teamPls = seats.filter(pl => getSeatTeam(s, pl) === t);
                const alive = teamPls.filter(pl => !s.out.includes(pl));
                const otherAlive = seats.some(pl => getSeatTeam(s, pl) !== t && !s.out.includes(pl));
                if ((alive.length > 0 && alive.every(pl => s.places.includes(pl))) || !otherAlive) {
                    winTeam = t;
                    break;
                }
            }
            if (winTeam < 0) return false;
            s.winTeam = winTeam;
            if (s.snap) s.snap.winTeam = winTeam;
            if (mine >= 0 && !s.out.includes(mine)) {
                const won = getSeatTeam(s, mine) === winTeam;
                Stats.finish(s, won ? mine : -1, mine);
                if (won) {
                    const m = Match.cur;
                    if (m && !m.claimed) { m.claimed = true; Match.claim(1); }
                    if (!Net.replaying) toast(`Your team wins!${m ? ` +${Match.prize(m, 1)} coins` : ""}`);
                }
            }
            return true;
        }
        const active = seats.filter(pl => !s.out.includes(pl) && !s.places.includes(pl));
        if (active.length === 1) addPlace(s, active[0], mine, undefined, seats.length);
        else if (active.length > 1) return false;
        Stats.finish(s, -1, mine);
        return true;
    }

    function showResult(id: string, s: any, seats: number[], mine: number, nameOf: (pl: number) => string) {
        const m = Match.cur || { rule: s.rule || "normal", entry: 50, n: seats.length }, num = (v: number) => v.toLocaleString("en-US");
        const row = (place: string, pl: number, coins: string, cls: string) => `<li class="${cls}${pl === mine ? " me" : ""}"><b>${place}</b><span>${esc(nameOf(pl))}</span><em>${coins}</em></li>`;
        if (s.rule === "team" && typeof s.winTeam === "number" && s.winTeam >= 0) {
            const wonTeam = s.winTeam;
            $(`${id}-result`).textContent = mine >= 0
                ? (getSeatTeam(s, mine) === wonTeam ? `TEAM ${wonTeam + 1} WINS!` : "YOU LOST")
                : `TEAM ${wonTeam + 1} WINS!`;
            const teamPrize = Match.prize({ ...m, rule: "team" }, 1);
            const winners = seats.filter(pl => getSeatTeam(s, pl) === wonTeam);
            const losers = seats.filter(pl => getSeatTeam(s, pl) !== wonTeam);
            $(`${id}-list`).innerHTML = winners.map(pl => row(`T${wonTeam + 1}`, pl, `+${num(teamPrize)} ${icHtml("ic-coin", "ic ic-inline")}`, "won"))
                .concat(losers.map(pl => row(`T${(wonTeam ? 0 : 1) + 1}`, pl, `−${num(m.entry)} ${icHtml("ic-coin", "ic ic-inline")}`, "lost"))).join("");
            return;
        }
        const total = seats.length;
        const at = s.places.indexOf(mine);
        const myPrize = at >= 0 ? Match.prize(m, at + 1) : 0;
        const mineIsLast = at === total - 1 && myPrize === 0;
        $(`${id}-result`).textContent = at === 0 ? "YOU WIN!" : mineIsLast ? "YOU FINISHED LAST"
            : at > 0 ? `YOU CAME ${ordinal(at + 1).toUpperCase()}`
            : mine >= 0 && total > 2 ? "YOU LOST" : `${String(nameOf(s.places[0])).toUpperCase()} WINS`;
        const unplaced = seats.filter(pl => !s.places.includes(pl));
        const placedRows = s.places.map((pl: number, i: number) => {
            const prize = Match.prize(m, i + 1);
            const isLast = i === total - 1 || (prize === 0 && i === s.places.length - 1 && unplaced.length === 0);
            if (isLast && prize === 0) {
                return row("Last", pl, `−${num(m.entry)} ${icHtml("ic-coin", "ic ic-inline")}`, "lost");
            }
            return row(ordinal(i + 1), pl, `+${num(prize)} ${icHtml("ic-coin", "ic ic-inline")}`, "won");
        });
        const unplacedRows = unplaced.map((pl: number, idx: number) => {
            const kicked = Array.isArray(s.kicked) && s.kicked.includes(pl);
            const left = Array.isArray(s.out) && s.out.includes(pl);
            const label = kicked ? "Kicked" : left ? "Left" : (idx === unplaced.length - 1 ? "Last" : "Lost");
            return row(label, pl, `−${num(m.entry)} ${icHtml("ic-coin", "ic ic-inline")}`, "lost");
        });
        $(`${id}-list`).innerHTML = placedRows.concat(unplacedRows).join("");
    }

    let onlineSquare: any, onlineStar: any;
    let Social: any = null;
    const Net: any = {
        on: false, players: [], colors: {}, teams: {}, teamsLocked: false, teamCounts: [0, 0], presence: {}, presenceTimer: null, seenChatIds: new Set<string>(), me: 0, code: "", rule: "normal", entry: 0, round: 1, activeRound: 0, rematch: [], rematchBusy: false, replaying: false, host: false, hostUid: "",
        others() { return this.on ? this.players.filter((p: any) => p.uid !== user.uid) : []; },
        hostPlayer() {
            if (this.on && Array.isArray(this.players) && this.players.length) {
                return this.players.find((p: any) => p.uid === this.hostUid) || this.players[0];
            }
            return { uid: user ? user.uid : "", name: me ? me.name : "Player", pic: me ? pictureUrl(me.avatar, me.photoURL) : "" };
        },
        joinedMembers() {
            if (!this.on || !Array.isArray(this.players) || !this.players.length) return [];
            const hp = this.hostPlayer();
            return this.players.filter((p: any) => !hp || p.uid !== hp.uid);
        },
        player() { return { uid: user ? user.uid : "", name: me ? me.name : "Player", pic: me ? pictureUrl(me.avatar, me.photoURL) : "" }; },
        hasBufferedMove() {
            return Boolean(this.on && this.moves && this.moves[String(this.i)] !== undefined);
        },
        isUidInGame(uid: string): boolean {
            if (!uid) return true;
            if (Array.isArray(this.quitters) && this.quitters.includes(uid)) return false;
            const entry = this.presence && this.presence[uid];
            if (entry && typeof entry.active === "boolean") return entry.active;
            return true;
        },
        awaySinceFor(uid: string): number {
            const entry = this.presence && this.presence[uid];
            return entry && !entry.active && Number(entry.awaySince) > 0 ? Number(entry.awaySince) : 0;
        },
        startPresenceHeartbeat() {
            if (this.presenceTimer) { clearInterval(this.presenceTimer); this.presenceTimer = null; }
            this.presenceTimer = setInterval(() => {
                if (!this.on || !this.code) {
                    clearInterval(this.presenceTimer);
                    this.presenceTimer = null;
                    return;
                }
                if (LiveSync.isOpen()) {
                    LiveSync.sendPresence(this.code, !document.hidden);
                } else {
                    this.sync().catch(() => {});
                }
            }, 8000);
        },
        stopPresenceHeartbeat() {
            if (this.presenceTimer) { clearInterval(this.presenceTimer); this.presenceTimer = null; }
        },

        clearWait() {
            if (!this.wait) return;
            Object.keys(this.wait).forEach(k => {
                const w = this.wait[k];
                delete this.wait[k];
                try { w.done(-1); } catch { /* ignore */ }
            });
        },

        paintRematch() {
            const pairs: [string, string][] = [["g-again", "g-rematch-info"], ["five-again", "five-rematch-info"]];
            if (!this.on || !user) {
                pairs.forEach(([btnId, infoId]) => {
                    const btn = $(btnId);
                    const info = $(infoId);
                    if (btn) { btn.disabled = false; btn.textContent = "Play Again"; }
                    if (info) { info.classList.add("hidden"); info.classList.remove("done"); info.textContent = ""; }
                });
                return;
            }
            const active = (this.players || []).filter((p: any) => !(this.quitters || []).includes(p.uid));
            const voted = active.filter((p: any) => (this.rematch || []).includes(p.uid));
            const iVoted = Boolean((this.rematch || []).includes(user.uid));
            const activeN = active.length;
            const entry = Number(this.entry || 0);
            pairs.forEach(([btnId, infoId]) => {
                const btn = $(btnId);
                const info = $(infoId);
                if (!btn || !info) return;
                info.classList.remove("hidden");
                if (activeN < 2) {
                    info.classList.remove("done");
                    info.textContent = "Other players left the room";
                    btn.disabled = true;
                    btn.textContent = "Room Empty";
                    return;
                }
                if (iVoted) {
                    info.classList.add("done");
                    info.textContent = `Waiting for players (${voted.length}/${activeN} ready)...`;
                    btn.disabled = true;
                    btn.textContent = "Waiting...";
                    return;
                }
                info.classList.remove("done");
                if (voted.length > 0) {
                    const names = voted.map((p: any) => p.name).join(", ");
                    info.textContent = `${names} want${voted.length === 1 ? "s" : ""} a rematch (${voted.length}/${activeN})`;
                } else if (entry > 0) {
                    info.innerHTML = `Entry: ${icHtml("ic-coin", "ic ic-inline")} ${entry.toLocaleString("en-US")} · Tap Rematch to play again`;
                } else {
                    info.textContent = "Tap Rematch to play again with this room";
                }
                btn.disabled = Boolean(this.rematchBusy);
                btn.classList.toggle("is-busy", Boolean(this.rematchBusy));
                if (this.rematchBusy) {
                    btn.innerHTML = `<span class="btn-spin" aria-hidden="true"></span><span>Starting...</span>`;
                } else if (entry > 0) {
                    btn.innerHTML = `Rematch (${icHtml("ic-coin", "ic ic-inline")} ${entry.toLocaleString("en-US")})`;
                } else {
                    btn.textContent = "Rematch";
                }
            });
        },

        async sendRematch() {
            if (!this.on || !this.code || !user || this.rematchBusy) return;
            const entry = Number(this.entry || 0);
            if (me && entry > 0 && Number(me.coins || 0) < entry) {
                toast(`Need ${entry.toLocaleString("en-US")} coins for a rematch`);
                return;
            }
            this.rematchBusy = true;
            this.paintRematch();
            try {
                const res = await apiFetch(`/api/rooms/${encodeURIComponent(this.code)}/rematch`, {
                    method: "POST"
                });
                if (res && res.room) this.applyRoom(res.room);
                if (res && !res.started) {
                    toast("Rematch requested! Waiting for players...");
                }
            } catch (e: any) {
                if (e?.data?.room) this.applyRoom(e.data.room);
                toast(e?.message || "Could not start rematch.");
            } finally {
                this.rematchBusy = false;
                this.paintRematch();
            }
        },

        async create() {
            if (offlineMode || !sessionToken) {
                await ensureOnlineRoomSession();
            }
            const res = await apiFetch("/api/rooms", {
                method: "POST",
                body: JSON.stringify({ mode: fr.mode, rule: fr.rule, entry: fr.entry, color: fr.color, voice: fr.voice })
            });
            const d = res && res.room;
            if (!d || !d.code) {
                throw new Error(res?.error || "Could not create the room. Please reconnect and try again.");
            }
            if (offlineMode) {
                offlineMode = false;
                localAuthoritative = false;
                LiveSync.connect();
                paintProfile();
            }
            this.watch(d.code);
            this.applyRoom(d);
            return d.code;
        },

        async join(code: string) {
            try {
                if (offlineMode || !sessionToken) {
                    await ensureOnlineRoomSession();
                }
                const res = await apiFetch(`/api/rooms/${encodeURIComponent(code)}/join`, {
                    method: "POST",
                    body: JSON.stringify({ color: fr.color })
                });
                const d = res && res.room;
                if (!d || !d.code) {
                    return res?.error || "Could not join room. Please reconnect and try again.";
                }
                if (offlineMode) {
                    offlineMode = false;
                    localAuthoritative = false;
                    LiveSync.connect();
                    paintProfile();
                }
                this.watch(d.code);
                this.applyRoom(d);
                return "";
            } catch (e: any) {
                return e?.message || "Could not join room";
            }
        },

        rejoin(d: any) {
            if (!d || !d.code || d.closed || !user) return;
            if (Array.isArray(d.gone) && d.gone.includes(user.uid)) return;
            this.watch(d.code);
            if (d.started) {
                this.replaying = Object.keys(d.moves || {}).length > 0;
                this.chatN = Array.isArray(d.chat) ? d.chat.length : 0;
                this.seenChatIds = new Set<string>();
                if (Array.isArray(d.chat)) {
                    d.chat.forEach((m: any) => {
                        const cid = m && m.id ? String(m.id) : `${m?.uid || ""}:${m?.at || 0}:${m?.text || ""}`;
                        this.seenChatIds.add(cid);
                    });
                }
                this.gone = d.left || "";
                this.applyRoom(d);
                if (Array.isArray(d.chat) && d.chat.length && $("chat-list")) {
                    d.chat.forEach((m: any) => {
                        const li = document.createElement("li");
                        const isMine = m.uid === user.uid;
                        li.className = isMine ? "me" : "them";
                        const senderName = m.name || (isMine ? (me?.name || "You") : "Player");
                        const rawText = `${senderName}: ${m.gift ? `sent ${m.text}` : m.text}`;
                        li.dataset.raw = rawText;
                        appendRichChatText(li, rawText);
                        $("chat-list").appendChild(li);
                    });
                    $("chat-list").scrollTop = $("chat-list").scrollHeight;
                }
                return;
            }
            this.applyRoom(d);
            show("fr-vs", true);
            show("fr-chest", false);
            frStep("room");
            show("popup-friends", true);
        },

        watch(code: string) {
            this.clearWait();
            Object.assign(this, {
                on: true,
                moves: {},
                wait: {},
                presence: {},
                i: 0,
                started: false,
                rule: "normal",
                entry: 0,
                round: 1,
                activeRound: 0,
                rematch: [],
                rematchBusy: false,
                replaying: false,
                players: [],
                code,
                chatN: 0,
                seenChatIds: new Set<string>(),
                quitters: [],
                gone: "",
                host: false,
                hostUid: ""
            });
            LiveSync.watchRoom(code, !document.hidden);
            this.startPresenceHeartbeat();
        },

        async sync() {
            if (!this.on || !this.code) return;
            const res = await apiFetch(`/api/rooms/${encodeURIComponent(this.code)}`, {}, false, 3500);
            if (res && res.room) this.applyRoom(res.room);
        },

        applyPresence(msg: any) {
            if (!this.on || !msg || msg.code !== this.code || !msg.presence) return;
            this.presence = { ...msg.presence };
        },

        applyChat(payload: any) {
            if (!this.on || !payload || payload.code !== this.code || !payload.msg || !user) return;
            const m = payload.msg;
            if (!this.seenChatIds) this.seenChatIds = new Set<string>();
            const cid = m.id ? String(m.id) : `${m.uid || ""}:${m.at || 0}:${m.text || ""}`;
            if (this.seenChatIds.has(cid)) return;
            this.seenChatIds.add(cid);
            if (this.seenChatIds.size > 400) {
                const first = this.seenChatIds.values().next().value;
                if (first !== undefined) this.seenChatIds.delete(first);
            }
            if (this.onChat && m.uid !== user.uid) this.onChat(m);
        },

        applyMove(msg: any) {
            if (!this.on || !msg || msg.code !== this.code) return;
            const msgRound = Number(msg.round) || 1;
            if (this.activeRound && msgRound !== this.activeRound) return;
            const seq = Number(msg.seq);
            const val = Number(msg.val);
            if (!Number.isInteger(seq) || seq < 0 || !Number.isInteger(val)) return;
            const key = String(seq);
            this.moves[key] = val;
            if (this.wait && this.wait[key]) {
                const w = this.wait[key];
                delete this.wait[key];
                w.done(val);
            }
        },

        applyRoom(d: any) {
            if (!this.on || !d || d.code !== this.code || !user) return;
            const round = Number(d.round) || 1;
            const isNewRound = Boolean(d.started && (!this.started || round !== this.activeRound));
            const staleWait = isNewRound ? this.wait : null;
            if (isNewRound) {
                this.wait = {};
                this.i = 0;
                this.replaying = Object.keys(d.moves || d.m || {}).length > 0;
            }
            const rule = d.rule === "team" || d.rule === "kill" ? d.rule : "normal";
            const rawPlayers = Array.isArray(d.players) ? d.players.slice() : [];
            const teamsMap = d.teams && typeof d.teams === "object" ? { ...d.teams } : {};
            const colorsMap = d.colors && typeof d.colors === "object" ? { ...d.colors } : {};
            // Deterministic team seat ordering once started for 4P Team Play (diagonal [0,2] vs [1,3])
            let orderedPlayers = rawPlayers;
            if (d.started && rule === "team" && d.mode === 0 && rawPlayers.length === 4) {
                const t0 = rawPlayers.filter((p: any) => teamsMap[p.uid] === 0);
                const t1 = rawPlayers.filter((p: any) => teamsMap[p.uid] === 1);
                if (t0.length === 2 && t1.length === 2) {
                    orderedPlayers = [t0[0], t1[0], t0[1], t1[1]];
                }
            }
            const incomingMoves = d.moves || d.m || {};
            const mergedMoves = isNewRound ? { ...incomingMoves } : { ...(this.moves || {}), ...incomingMoves };
            Object.assign(this, {
                players: orderedPlayers,
                moves: mergedMoves,
                color: d.color,
                colors: colorsMap,
                teams: teamsMap,
                teamsLocked: Boolean(d.teamsLocked || (d.started && rule === "team")),
                teamCounts: Array.isArray(d.teamCounts) ? d.teamCounts : [0, 0],
                presence: d.presence && typeof d.presence === "object" ? { ...d.presence } : this.presence,
                rule,
                entry: Number(d.entry) || 0,
                round,
                rematch: Array.isArray(d.rematch) ? d.rematch : [],
                hostUid: d.host || "",
                host: d.host === user.uid
            });
            this.me = this.players.findIndex((p: any) => p.uid === user.uid);
            this.quitters = d.gone || [];
            if (!isNewRound) {
                Object.keys(this.wait).forEach(k => {
                    const w = this.wait[k];
                    const v = this.moves[k] !== undefined ? this.moves[k] : this.quitters.includes(w.uid) ? -1 : undefined;
                    if (v !== undefined) { delete this.wait[k]; w.done(v); }
                });
            }
            if (Array.isArray(d.chat) && d.chat.length) {
                if (!this.seenChatIds) this.seenChatIds = new Set<string>();
                d.chat.forEach((m: any) => {
                    const cid = m && m.id ? String(m.id) : `${m?.uid || ""}:${m?.at || 0}:${m?.text || ""}`;
                    if (this.seenChatIds.has(cid)) return;
                    this.seenChatIds.add(cid);
                    if (this.seenChatIds.size > 400) {
                        const first = this.seenChatIds.values().next().value;
                        if (first !== undefined) this.seenChatIds.delete(first);
                    }
                    if (this.onChat && m.uid !== user.uid) this.onChat(m);
                });
                this.chatN = d.chat.length;
            }
            if (d.left && d.left !== this.gone) { this.gone = d.left; toast(`${d.left} left the game`); }
            if (d.closed && !d.started) { this.leave(); frStep("players"); hideBusy(true); toast("The host closed the room"); return; }
            if (!d.started) {
                Object.assign(fr, { mode: d.mode, rule, code: d.code });
                $("fr-room").textContent = d.code;
                const ruleLabel = FR_RULE_LABELS[rule as "normal" | "team" | "kill"] || "Normal";
                $("fr-info").textContent = `${["Classic", "5 Players", "6 Players"][d.mode]} · ${ruleLabel} > Entry Amount : ${d.entry} > ${this.players.length} joined`;
                frSlots();
            } else if (isNewRound) {
                this.started = true;
                this.activeRound = round;
                setBtnBusy($("fr-start"), false);
                hideBusy(true);
                Match.start(d.code, d);
                show("popup-friends", false);
                if (round > 1) toast(`Rematch Round ${round} started!`);
                if (d.mode === 0) onlineSquare(this.players.length, rule); else onlineStar(d.mode === 2 ? 6 : 5, rule);
                if (staleWait) {
                    Object.values(staleWait).forEach((w: any) => {
                        try { w.done(-1); } catch { /* ignore */ }
                    });
                }
            }
            refreshLiveRoomCards();
            if (!d.started || isNewRound || !$("g-end").classList.contains("hidden") || !$("five-end").classList.contains("hidden")) {
                this.paintRematch();
            }
        },

        async sendChat(text: string, extra?: any) {
            if (!user || !me || !this.on || !this.code) return null;
            const code = this.code;
            const wsAck = await LiveSync.sendChat(code, text, extra);
            if (wsAck) {
                if (!wsAck.ok) {
                    const msg = wsAck.error || "Could not send your message";
                    toast(msg);
                    throw new Error(msg);
                }
                if (wsAck.msg) {
                    const m = wsAck.msg;
                    if (!this.seenChatIds) this.seenChatIds = new Set<string>();
                    const cid = m.id ? String(m.id) : `${m.uid || ""}:${m.at || 0}:${m.text || ""}`;
                    this.seenChatIds.add(cid);
                }
                return wsAck;
            }
            return apiFetch(`/api/rooms/${encodeURIComponent(code)}/chat`, {
                method: "POST",
                body: JSON.stringify(Object.assign({ text }, extra || {}))
            }).then((res) => {
                if (res && res.user) applySelfUser(res.user);
                if (res && res.msg) {
                    const m = res.msg;
                    if (!this.seenChatIds) this.seenChatIds = new Set<string>();
                    const cid = m.id ? String(m.id) : `${m.uid || ""}:${m.at || 0}:${m.text || ""}`;
                    this.seenChatIds.add(cid);
                }
                return res;
            }).catch((err) => {
                toast(err?.message || "Could not send your message");
                throw err;
            });
        },
        pushMoveBackground(code: string, round: number, seq: number, val: number) {
            const delays = [400, 900, 1800, 3000];
            (async () => {
                for (let attempt = 0; attempt < delays.length; attempt++) {
                    await new Promise(r => setTimeout(r, delays[attempt]));
                    if (!this.on || this.code !== code || (this.activeRound && this.activeRound !== round)) return;
                    try {
                        const res = await apiFetch(`/api/rooms/${encodeURIComponent(code)}/move`, {
                            method: "POST",
                            body: JSON.stringify({ seq, val, round })
                        }, false, 2200);
                        if (res && typeof res.val === "number" && Number.isInteger(res.val)) {
                            this.moves[String(seq)] = res.val;
                        }
                        return;
                    } catch { /* retry on dropped internet */ }
                }
            })();
        },
        async send(v: number, fastTimeoutMs = 1500): Promise<number> {
            if (!this.on || !this.code) return v;
            const code = this.code;
            const round = this.activeRound || this.round || 1;
            const seq = this.i++;
            const seqKey = String(seq);
            // If server already broadcast a value for this slot, adopt it immediately.
            if (this.moves[seqKey] !== undefined) return this.moves[seqKey];
            // Fast path: direct WebSocket frame (~2-5ms round trip).
            const wsAck = await LiveSync.sendMove(code, round, seq, v, undefined, 900);
            if (wsAck && wsAck.ok && typeof wsAck.val === "number" && Number.isInteger(wsAck.val)) {
                this.moves[seqKey] = wsAck.val;
                return wsAck.val;
            }
            if (this.moves[seqKey] !== undefined) return this.moves[seqKey];
            // Reliable HTTP fallback when WS is disconnected or slow.
            try {
                const res = await apiFetch(`/api/rooms/${encodeURIComponent(code)}/move`, {
                    method: "POST",
                    body: JSON.stringify({ seq, val: v, round })
                }, false, fastTimeoutMs);
                if (res && typeof res.val === "number" && Number.isInteger(res.val)) {
                    this.moves[seqKey] = res.val;
                    return res.val;
                }
                if (this.moves[seqKey] !== undefined) return this.moves[seqKey];
                this.moves[seqKey] = v;
                return v;
            } catch {
                if (this.moves[seqKey] !== undefined) return this.moves[seqKey];
                this.moves[seqKey] = v;
                this.pushMoveBackground(code, round, seq, v);
                return v;
            }
        },
        next(uid: string) {
            const n = this.i++;
            if (this.moves[n] !== undefined) return Promise.resolve(this.moves[n]);
            if (this.quitters.includes(uid)) return Promise.resolve(-1);
            return new Promise(done => { this.wait[n] = { uid, done }; });
        },
        nextOrAutoMove(uid: string, s: any, timeoutMs: number, fallbackVal: number, isRoll: boolean, whoLabel = "", showCountdown = true): Promise<number> {
            const n = this.i++;
            if (this.moves[n] !== undefined) return Promise.resolve(this.moves[n]);
            if (this.quitters.includes(uid)) return Promise.resolve(-1);
            const code = this.code;
            const round = this.activeRound || this.round || 1;
            const mode: "roll" | "pick" = isRoll ? "roll" : "pick";
            return new Promise<number>(resolve => {
                let settled = false;
                let sendingFallback = false;
                let awayStartAt = 0;
                const turnStartedAt = Date.now();
                let lastSyncAt = turnStartedAt;
                let cd: any = null;
                const stopCd = () => {
                    if (cd) {
                        cd.stop();
                        cd = null;
                    }
                };
                const finish = (val: number) => {
                    if (settled) return;
                    settled = true;
                    stopCd();
                    clearInterval(timer);
                    document.removeEventListener("visibilitychange", onVis);
                    if (this.wait[n]) delete this.wait[n];
                    resolve(val);
                };
                this.wait[n] = { uid, done: finish };
                const check = async () => {
                    if (settled) return;
                    if (s.dead || !this.on || this.code !== code) {
                        finish(-1);
                        return;
                    }
                    if (this.moves[n] !== undefined) {
                        finish(this.moves[n]);
                        return;
                    }
                    if (this.quitters.includes(uid)) {
                        finish(-1);
                        return;
                    }
                    if (this.replaying || sendingFallback) return;
                    const now = Date.now();
                    // Gentle safety resync if waiting a long time while connected.
                    if (now - lastSyncAt >= 12000) {
                        lastSyncAt = now;
                        this.sync().catch(() => {});
                    }
                    // ONLY auto-roll / auto-move if the player is NOT currently in the game!
                    if (this.isUidInGame(uid)) {
                        awayStartAt = 0;
                        stopCd();
                        return;
                    }
                    if (!awayStartAt) {
                        const serverAway = this.awaySinceFor(uid);
                        awayStartAt = serverAway > turnStartedAt ? Math.min(now, serverAway) : turnStartedAt;
                        const remaining = Math.max(1000, timeoutMs - (now - awayStartAt));
                        if (showCountdown) {
                            stopCd();
                            cd = startTurnCountdown(s, remaining, () => this.isUidInGame(uid), mode, whoLabel, false);
                        }
                    }
                    const elapsed = now - awayStartAt;
                    if (elapsed < timeoutMs) return;
                    sendingFallback = true;
                    const autoVal = isRoll
                        ? ((fallbackVal >= 1 && fallbackVal <= 6 && !(s.sixes >= 1 && fallbackVal === 6)
                            ? fallbackVal
                            : (s.sixes >= 1 ? (1 + Math.floor(Math.random() * 5)) : (1 + Math.floor(Math.random() * 6)))) + 10)
                        : Math.max(0, Math.min(3, Math.floor(Number(fallbackVal) || 0)));
                    try {
                        const wsAck = await LiveSync.sendMove(code, round, n, autoVal, { auto: true, targetUid: uid }, 1000);
                        if (wsAck) {
                            if (wsAck.rejected === "player_active") {
                                // Server confirmed player IS in the game: cancel auto-roll and keep waiting!
                                sendingFallback = false;
                                awayStartAt = 0;
                                stopCd();
                                return;
                            }
                            if (wsAck.ok && typeof wsAck.val === "number" && Number.isInteger(wsAck.val)) {
                                this.moves[String(n)] = wsAck.val;
                                finish(wsAck.val);
                                return;
                            }
                        }
                        if (this.moves[n] !== undefined) {
                            finish(this.moves[n]);
                            return;
                        }
                        const res = await apiFetch(`/api/rooms/${encodeURIComponent(code)}/move`, {
                            method: "POST",
                            body: JSON.stringify({ seq: n, val: autoVal, round, auto: true, targetUid: uid })
                        }, false, 1800);
                        if (res && typeof res.val === "number" && Number.isInteger(res.val)) {
                            this.moves[String(n)] = res.val;
                            finish(res.val);
                            return;
                        }
                    } catch (err: any) {
                        if (err?.data?.rejected === "player_active" || err?.status === 409) {
                            sendingFallback = false;
                            awayStartAt = 0;
                            stopCd();
                            return;
                        }
                    }
                    // If request transiently failed, sync with server before retrying.
                    sendingFallback = false;
                    this.sync().catch(() => {});
                };
                const onVis = () => { if (!document.hidden) check(); };
                document.addEventListener("visibilitychange", onVis);
                const timer = setInterval(check, 200);
                check();
            });
        },
        nextOrAutoRoll(uid: string, s: any, timeoutMs: number, fallbackVal: number, whoLabel = ""): Promise<number> {
            return this.nextOrAutoMove(uid, s, timeoutMs, fallbackVal, true, whoLabel, true);
        },

        leave() {
            this.stopPresenceHeartbeat();
            if (!this.on) {
                this.paintRematch();
                return;
            }
            const code = this.code;
            this.clearWait();
            LiveSync.unwatchRoom();
            if (user && code) {
                apiFetch(`/api/rooms/${encodeURIComponent(code)}/leave`, { method: "POST" }).catch(() => {});
            }
            Object.assign(this, { on: false, code: "", rule: "normal", colors: {}, teams: {}, teamsLocked: false, teamCounts: [0, 0], presence: {}, seenChatIds: new Set<string>(), entry: 0, round: 1, activeRound: 0, rematch: [], rematchBusy: false, players: [], gone: "", wait: {}, replaying: false, host: false, hostUid: "" });
            Match.cur = null;
            clearJoinCode();
            this.paintRematch();
        }
    };

    window.addEventListener("online", () => {
        if (Net.on && Net.code) {
            LiveSync.sendPresence(Net.code, !document.hidden);
            Net.sync().catch(() => {});
        }
    });
    window.addEventListener("offline", () => {
        if (Net.on && Net.code) LiveSync.sendPresence(Net.code, false);
    });
    window.addEventListener("pagehide", () => {
        if (Net.on && Net.code) LiveSync.sendPresence(Net.code, false);
    });
    document.addEventListener("visibilitychange", () => {
        if (Net.on && Net.code) {
            LiveSync.sendPresence(Net.code, !document.hidden);
            if (!document.hidden) Net.sync().catch(() => {});
        }
    });

    const HOP = 270;
    function hopTok(el: any) {
        const inner = el && el.firstElementChild;
        if (!inner || !inner.animate || (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches)) return;
        if (el._hopAnim) {
            try { el._hopAnim.cancel(); } catch {}
            el._hopAnim = null;
        }
        el._hopAnim = inner.animate([
            { transform: "translate3d(0, 0, 0) scale(1.03, 0.97)", offset: 0, easing: "cubic-bezier(.25, .8, .35, 1)" },
            { transform: "translate3d(0, -38%, 0) scale(0.96, 1.04)", offset: 0.48, easing: "cubic-bezier(.52, 0, .78, .48)" },
            { transform: "translate3d(0, 0, 0) scale(1.03, 0.97)", offset: 0.88, easing: "ease-out" },
            { transform: "translate3d(0, 0, 0) scale(1, 1)", offset: 1 }
        ], { duration: HOP });
    }

    const OUT_MS = 400;
    function glide(el: any, ms: number) {
        el.style.willChange = "transform";
        el.style.transition = `transform ${ms}ms cubic-bezier(.24, .82, .34, 1)`;
        clearTimeout(el.glide);
        el.glide = setTimeout(() => { el.style.transition = ""; el.style.willChange = ""; }, ms + 30);
    }

    const AFK_MS = 10000, AFK_COUNTDOWN_MS = 10000, AFK_URGENT_MS = 5000, AFK_PICK_MS = 3000;
    const AFK_WARN = 1, AFK_KICK = 6;

    let activeRingEl: HTMLElement | null = null;
    let activeRingCard: HTMLElement | null = null;
    let lastRingPct = -1;
    let lastRingUrgent: boolean | null = null;

    function clearTurnBorder() {
        if (activeRingEl && activeRingEl.parentNode) activeRingEl.parentNode.removeChild(activeRingEl);
        activeRingEl = null;
        lastRingPct = -1;
        lastRingUrgent = null;
        if (activeRingCard) {
            activeRingCard.classList.remove("timer-active", "timer-urgent");
            activeRingCard = null;
        }
        document.querySelectorAll(".turn-border-ring").forEach(el => el.remove());
        document.querySelectorAll(".p5-card.timer-active, .p5-card.timer-urgent").forEach(el => {
            el.classList.remove("timer-active", "timer-urgent");
        });
    }

    function findActiveTurnCard(): HTMLElement | null {
        const fiveScreen = $("screen-five");
        if (fiveScreen && !fiveScreen.classList.contains("hidden")) {
            const c = fiveScreen.querySelector(".p5.on .p5-card") as HTMLElement | null;
            if (c) return c;
        }
        const gameScreen = $("screen-game");
        if (gameScreen && !gameScreen.classList.contains("hidden")) {
            const c = gameScreen.querySelector(".pp-pin.on .p5-card, .pp.on .p5-card") as HTMLElement | null;
            if (c) return c;
        }
        return null;
    }

    function updateTurnBorder(pct: number, urgent: boolean, card?: HTMLElement | null) {
        const targetCard = card || findActiveTurnCard();
        if (!targetCard) return;
        const clamped = Math.max(0, Math.min(100, pct));
        const isNewCard = activeRingCard !== targetCard;
        if (isNewCard) {
            clearTurnBorder();
            activeRingCard = targetCard;
            const host = (targetCard.parentElement || targetCard) as HTMLElement;
            const ring = document.createElement("span");
            ring.className = "turn-border-ring";
            ring.setAttribute("aria-hidden", "true");
            const pad = 5;
            ring.style.left = `${targetCard.offsetLeft - pad}px`;
            ring.style.top = `${targetCard.offsetTop - pad}px`;
            ring.style.width = `${targetCard.offsetWidth + pad * 2}px`;
            ring.style.height = `${targetCard.offsetHeight + pad * 2}px`;
            host.appendChild(ring);
            activeRingEl = ring;
            targetCard.classList.add("timer-active");
        }
        if (activeRingEl && (isNewCard || Math.abs(clamped - lastRingPct) >= 1.5 || urgent !== lastRingUrgent)) {
            lastRingPct = clamped;
            lastRingUrgent = urgent;
            activeRingEl.style.setProperty("--tp", clamped.toFixed(1));
            activeRingEl.classList.toggle("urgent", urgent);
            targetCard.classList.toggle("timer-urgent", urgent);
        }
    }

    let activeCountdownCancel: ((hideDom?: boolean) => void) | null = null;

    function hideTurnTimer() {
        if (activeCountdownCancel) {
            const cancel = activeCountdownCancel;
            activeCountdownCancel = null;
            cancel(false);
        }
        const el = $("turn-timer");
        if (el) {
            el.classList.add("hidden");
            el.classList.remove("urgent", "ok");
        }
        clearTimerToast();
        clearTurnBorder();
    }

    function showTurnTimer(_secs: number, _mode: "roll" | "pick" = "roll", _who = "", _isYou = true) {
        // Auto-roll countdown pill is intentionally hidden; turn border ring + 5s warning toast handle feedback.
        const el = $("turn-timer");
        if (el) {
            el.classList.add("hidden");
            el.classList.remove("urgent", "ok");
        }
    }

    function startTurnCountdown(
        s: any,
        ms: number,
        paused: () => boolean,
        mode: "roll" | "pick" = "roll",
        who = "",
        isYou = true,
        onExpire?: () => void
    ) {
        if (activeCountdownCancel) {
            const prev = activeCountdownCancel;
            activeCountdownCancel = null;
            prev(false);
        }
        let left = ms, last = Date.now(), lastShown = -1, warned5 = false, raf = 0, closed = false;
        const totalForRing = Math.max(1, ms);
        const stop = (hideDom = true) => {
            if (closed) return;
            closed = true;
            clearInterval(tick);
            if (raf) cancelAnimationFrame(raf);
            if (activeCountdownCancel === stop) activeCountdownCancel = null;
            if (hideDom) hideTurnTimer();
        };
        activeCountdownCancel = stop;
        const expireNow = () => {
            if (closed) return;
            stop(true);
            if (onExpire && !s.dead) onExpire();
        };
        const paintFrame = () => {
            if (closed || s.dead) {
                if (s.dead) stop(true);
                return;
            }
            const now = Date.now();
            const liveLeft = paused() ? left : Math.max(0, left - (now - last));
            if (!document.hidden && liveLeft <= AFK_COUNTDOWN_MS) {
                const pct = (liveLeft / totalForRing) * 100;
                const urgent = liveLeft <= AFK_URGENT_MS;
                updateTurnBorder(pct, urgent);
            }
            if (liveLeft <= 0) {
                expireNow();
                return;
            }
            raf = requestAnimationFrame(paintFrame);
        };
        const step = () => {
            if (closed) return;
            const now = Date.now();
            if (!paused()) left -= now - last;
            last = now;
            if (s.dead) {
                stop(true);
                return;
            }
            if (left <= 0) {
                expireNow();
                return;
            }
            if (left <= AFK_COUNTDOWN_MS) {
                const secs = Math.ceil(left / 1000);
                if (secs !== lastShown) {
                    lastShown = secs;
                    showTurnTimer(secs, mode, who, isYou);
                    if (secs <= 5 && secs >= 1) {
                        SFX.play(secs === 1 ? "tickLast" : "tick");
                        if (!warned5 && secs === 5) {
                            warned5 = true;
                            const label = who || "Player";
                            toast(
                                isYou
                                    ? (mode === "pick" ? "5s left! Move your token" : "5s left! Roll the dice")
                                    : (mode === "pick" ? `${label} has 5s left to move` : `${label} has 5s left to roll`)
                            );
                            activeTimerToast = true;
                            const tEl = $("toast");
                            if (tEl) tEl.classList.add("red");
                        }
                    }
                }
                updateTurnBorder((left / totalForRing) * 100, left <= AFK_URGENT_MS);
            }
        };
        const tick = setInterval(step, 100);
        step();
        if (!closed && typeof requestAnimationFrame === "function") raf = requestAnimationFrame(paintFrame);
        return { stop: () => stop(true) };
    }

    function orAway(
        s: any,
        ms: number,
        paused: () => boolean,
        listen: (done: (v: any) => void) => void,
        showCountdown = false,
        mode: "roll" | "pick" = "roll",
        who = "",
        isYou = true
    ): Promise<any> {
        return new Promise(resolve => {
            let left = ms, last = Date.now(), closed = false;
            let exactTimer: any = null;
            let tick: any = null;
            let cd: any = null;
            const end = (v: any) => {
                if (closed) return;
                closed = true;
                if (tick) clearInterval(tick);
                if (exactTimer) clearTimeout(exactTimer);
                document.removeEventListener("visibilitychange", onVis);
                if (cd) cd.stop();
                resolve(v);
            };
            cd = showCountdown ? startTurnCountdown(s, ms, paused, mode, who, isYou, () => end(true)) : null;
            const step = () => {
                if (closed) return;
                const now = Date.now();
                if (!paused()) left -= now - last;
                last = now;
                if (s.dead) {
                    closed = true;
                    if (tick) clearInterval(tick);
                    if (exactTimer) clearTimeout(exactTimer);
                    document.removeEventListener("visibilitychange", onVis);
                    if (cd) cd.stop();
                    return;
                }
                if (left <= 0) {
                    end(true);
                }
            };
            const onVis = () => { if (!document.hidden) step(); };
            document.addEventListener("visibilitychange", onVis);
            tick = setInterval(step, 100);
            if (!paused()) exactTimer = setTimeout(step, Math.max(0, ms));
            listen(end);
        });
    }

    function waitForChoice<T>(s: any, listen: (done: (v: T) => void) => void): Promise<T | null> {
        return new Promise(resolve => {
            let closed = false;
            const finish = (v: T | null) => {
                if (closed) return;
                closed = true;
                clearInterval(guard);
                resolve(v);
            };
            const guard = setInterval(() => {
                if (s.dead) finish(null);
            }, 250);
            listen(v => finish(v));
        });
    }

    function markLeft(p5: any, kicked: boolean) {
        if (!p5) return;
        p5.classList.add("left");
        const card = p5.querySelector(".p5-card");
        if (!card || card.querySelector(".p5-gone")) return;
        const run = document.createElement("span");
        run.className = "p5-gone";
        run.setAttribute("aria-hidden", "true");
        run.appendChild(svgUse("ic-runner", "ic"));
        card.appendChild(run);
        const row = card.querySelector(".p5-dots");
        if (row) { row.dataset.gone = "1"; row.className = "p5-dots p5-gone-note"; row.textContent = kicked ? "Kicked out" : "Left"; }
    }

    function paintMiss(card: any, n = 0) {
        const row = card && card.querySelector(".p5-dots");
        if (!row || row.dataset.gone) return;
        row.classList.toggle("away", n > 0);
        [...row.children].forEach((dot: any, i: number) => { dot.classList.toggle("miss", i < n); dot.textContent = i < n ? String(i + 1) : ""; });
    }

    const placeOf = (s: any, pl: number) => {
        if (!s) return 0;
        const idx = Array.isArray(s.places) ? s.places.indexOf(pl) : -1;
        if (idx >= 0) return idx + 1;
        if (s.rule === "team" && typeof s.winTeam === "number" && s.winTeam >= 0 && !(s.out || []).includes(pl) && getSeatTeam(s, pl) === s.winTeam) return 1;
        return 0;
    };

    function paintWinCard(p5: any, place: number) {
        if (!p5) return;
        const card = p5.querySelector(".p5-card");
        const ava = card && (card.querySelector(".avatar") as HTMLElement | null);
        if (place > 0) {
            if (p5.classList.contains("won") && p5.dataset.place === String(place)) return;
            p5.classList.add("won");
            p5.classList.remove("on");
            const pin = p5.closest && p5.closest(".pp-pin");
            if (pin) pin.classList.remove("on");
            p5.dataset.place = String(place);
            if (ava) {
                ava.classList.add("won-place");
                ava.style.backgroundImage = "";
                ava.style.background = "";
                ava.innerHTML = `<span class="p5-confetti" aria-hidden="true">${"<i></i>".repeat(10)}</span><span class="won-num">${place}</span>`;
            }
            return;
        }
        p5.classList.remove("won");
        delete p5.dataset.place;
        if (ava) ava.classList.remove("won-place");
    }

    function paintWinCoins(boardSel: string, s: any, seats: number[]) {
        const board = document.querySelector(boardSel);
        if (!board || !s) return;
        const winners = new Set<number>();
        if (s.rule === "team" && typeof s.winTeam === "number" && s.winTeam >= 0) {
            seats.forEach(pl => {
                if (!(s.out || []).includes(pl) && getSeatTeam(s, pl) === s.winTeam) winners.add(pl);
            });
        }
        if (Array.isArray(s.places) && s.places.length > 0 && s.rule !== "team") {
            const total = seats.length;
            const splits = PRIZE_SPLIT(total);
            const outSet = new Set<number>(Array.isArray(s.out) ? s.out : []);
            s.places.forEach((pl: number, idx: number) => {
                if (outSet.has(pl)) return;
                const isLast = idx >= total - 1 && (splits[idx] || 0) === 0;
                if (isLast) return;
                winners.add(pl);
            });
        }
        board.querySelectorAll(".tok").forEach((el: Element) => {
            const tok = el as HTMLElement;
            const pl = Number(tok.dataset.pl);
            const i = Number(tok.dataset.i) || 0;
            const won = winners.has(pl);
            tok.classList.toggle("win-dance", won);
            if (won) tok.style.setProperty("--di", String(i));
            else tok.style.removeProperty("--di");
        });
    }

    function markAway(s: any, pl: number, who: string) {
        const n = s.miss[pl] = (s.miss[pl] || 0) + 1;
        if (n >= AFK_KICK) { s.out.push(pl); s.kicked = (s.kicked || []).concat(pl); }
        const msg = n >= AFK_KICK
            ? `${who} kicked (${AFK_KICK - 1}/${AFK_KICK - 1} warnings)`
            : n >= AFK_WARN
                ? `Warning ${n}/${AFK_KICK - 1}: ${who} auto-rolled`
                : `${who} auto-rolled`;
        toast(msg);
        if (Social) Social.warn(msg);
        $("toast").classList.add("red");
        SFX.play("bad");
    }

    async function walkBack(_s: any, ts: number[], j: number, el: any, render: () => void, _dec?: (t: number) => number) {
        clearTimeout(el.glide);
        if (el._hopAnim) {
            try { el._hopAnim.cancel(); } catch {}
            el._hopAnim = null;
        }
        el.style.willChange = "transform";
        el.style.transition = "none";
        const fromTf = el.style.transform;
        ts[j] = -1;
        render();
        const toTf = el.style.transform;
        const ms = 460;
        if (el.animate && fromTf && toTf) {
            el.animate([{ transform: fromTf }, { transform: toTf }], { duration: ms, easing: "cubic-bezier(.22, .82, .36, 1)" });
        }
        await new Promise(r => setTimeout(r, ms));
        el.style.transition = "";
        el.style.willChange = "";
    }

    const Dice = (() => {
        const TIME = 680;
        const PIPS = [[4], [0, 8], [0, 4, 8], [0, 2, 6, 8], [0, 2, 4, 6, 8], [0, 2, 3, 5, 6, 8]];
        const TURN = [[0, 0], [0, -90], [-90, 0], [90, 0], [0, 90], [0, 180]];

        function build(el: any) {
            const side = (pips: number[], n: number) => `<span class="s${n + 1}">${Array.from({ length: 9 }, (_, k) => `<i${pips.includes(k) ? ' class="p"' : ""}></i>`).join("")}</span>`;
            el.innerHTML = `<div class="cube"><b></b><b></b><b></b>${PIPS.map(side).join("")}</div>`;
        }

        function showDice(el: any, v: number, spin?: boolean) {
            if (!el.firstElementChild) build(el);
            const cube = el.firstElementChild, still = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
            const [x, y] = TURN[v - 1], old = el.turn || [0, 0];
            const ahead = (from: number, to: number, n: number) => (Math.floor(from / 360) + n) * 360 + to;
            const nextTurn = spin ? [ahead(old[0], x, 2), ahead(old[1], y, 1)] : [x, y];
            el.turn = nextTurn;
            if (el._cubeAnim) {
                try { el._cubeAnim.cancel(); } catch {}
                el._cubeAnim = null;
            }
            if (el._diceAnim) {
                try { el._diceAnim.cancel(); } catch {}
                el._diceAnim = null;
            }
            cube.style.transition = "none";
            cube.style.transform = `translateZ(-44cqw) rotateX(${nextTurn[0]}deg) rotateY(${nextTurn[1]}deg)`;
            if (spin && !still) {
                cube.classList.add("rolling");
                clearTimeout(el.done);
                el.done = setTimeout(() => cube.classList.remove("rolling"), TIME + 25);
                if (cube.animate) {
                    el._cubeAnim = cube.animate([
                        { transform: `translateZ(-44cqw) rotateX(${old[0]}deg) rotateY(${old[1]}deg)` },
                        { transform: `translateZ(-44cqw) rotateX(${nextTurn[0]}deg) rotateY(${nextTurn[1]}deg)` }
                    ], { duration: TIME, easing: "cubic-bezier(.18, .82, .25, 1)" });
                }
                if (el.animate) {
                    el._diceAnim = el.animate([
                        { transform: "translate3d(0, 0, 0) scale(1)", offset: 0, easing: "cubic-bezier(.25, .8, .35, 1)" },
                        { transform: "translate3d(0, -14%, 0) scale(1.13)", offset: 0.44, easing: "cubic-bezier(.45, 0, .75, .38)" },
                        { transform: "translate3d(0, 0, 0) scale(0.97)", offset: 0.84, easing: "ease-out" },
                        { transform: "translate3d(0, 0, 0) scale(1)", offset: 1 }
                    ], { duration: TIME });
                }
            }
        }

        return { show: showDice, TIME };
    })();

    /* ---------- game: You vs Developer, or Pass N Play ---------- */
    (() => {
        const COLORS: Record<string, string> = { red: "#e8212a", green: "#0fa83c", yellow: "#ffdd15", blue: "#29a9f9" };
        const PATH: [number, number][] = [];
        const seg = (c: number, r: number, dc: number, dr: number, n: number) => { for (let i = 0; i < n; i++) PATH.push([c + dc * i, r + dr * i]); };
        seg(1, 6, 1, 0, 5); seg(6, 5, 0, -1, 6); seg(7, 0, 1, 0, 2); seg(8, 1, 0, 1, 5);
        seg(9, 6, 1, 0, 6); seg(14, 7, 0, 1, 2); seg(13, 8, -1, 0, 5); seg(8, 9, 0, 1, 6);
        seg(7, 14, -1, 0, 2); seg(6, 13, 0, -1, 5); seg(5, 8, -1, 0, 6); seg(0, 7, 0, -1, 2);
        const SAFE = new Set([0, 8, 13, 21, 26, 34, 39, 47]);
        const STARTS: Record<number, string> = { 0: "red", 13: "green", 26: "yellow", 39: "blue" };
        const HC: Record<string, [number, number][]> = {
            red: [[1, 7], [2, 7], [3, 7], [4, 7], [5, 7]], green: [[7, 1], [7, 2], [7, 3], [7, 4], [7, 5]],
            yellow: [[13, 7], [12, 7], [11, 7], [10, 7], [9, 7]], blue: [[7, 13], [7, 12], [7, 11], [7, 10], [7, 9]]
        };
        const P = [
            { color: COLORS.blue, start: 39, home: HC.blue, base: [0, 9], fin: [[6.96, 8.64], [7.50, 8.64], [8.04, 8.64], [7.50, 8.15]] },
            { color: COLORS.red, start: 0, home: HC.red, base: [0, 0], fin: [[6.34, 6.88], [6.34, 7.50], [6.34, 8.12], [6.90, 7.50]] },
            { color: COLORS.green, start: 13, home: HC.green, base: [9, 0], fin: [[6.96, 6.36], [7.50, 6.36], [8.04, 6.36], [7.50, 6.85]] },
            { color: COLORS.yellow, start: 26, home: HC.yellow, base: [9, 9], fin: [[8.66, 6.88], [8.66, 7.50], [8.66, 8.12], [8.10, 7.50]] }
        ];
        const SEATS: Record<number, number[]> = { 2: [0, 2], 3: [0, 1, 2], 4: [0, 1, 2, 3] };
        let passCount = 0, devMode = false, curRule = "normal";
        const myPl = () => Net.on ? SEATS[passCount][Net.me] : (devMode || !passCount) ? 0 : -1;
        const SLOT = [[1.5, 1.5], [3.5, 1.5], [1.5, 3.5], [3.5, 3.5]];
        const U = 100 / 15, BYPASS = 57;
        const LOCK_X_HTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5L19 19M19 5L5 19" stroke="#ffffff" stroke-width="5.6" stroke-linecap="round"/><path d="M5 5L19 19M19 5L5 19" stroke="#c40000" stroke-width="3.2" stroke-linecap="round"/></svg>';
        const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
        const onTrack = (t: number) => (t >= 0 && t <= 50) || t === BYPASS;
        const cellOf = (pl: number, t: number) => (P[pl].start + (t === BYPASS ? 51 : t)) % 52;
        const canEnterHome = (s: any, pl: number) => !s || s.rule !== "kill" || Boolean(s.kills && s.kills[pl] > 0);
        const isTeam = (s: any) => Boolean(s && s.rule === "team" && s.seats.length === 4);
        const teamOf = (s: any, pl: number) => isTeam(s) ? getSeatTeam(s, pl) : -1;
        const sameTeam = (s: any, a: number, b: number) => a === b || (isTeam(s) && getSeatTeam(s, a) === getSeatTeam(s, b));
        let seatHex = [COLORS.blue, COLORS.red, COLORS.green, COLORS.yellow];
        let seatColorNames = ["blue", "red", "green", "yellow"];
        function refreshSquarePalette(seats: number[]) {
            if (Net.on && user && Array.isArray(Net.players) && Net.players.length) {
                const pref = Net.colors && typeof Net.colors[user.uid] === "number" ? Net.colors[user.uid] : fr.color;
                const assigned = assignLocalColors(Net.players, user.uid, pref, Net.colors, 4);
                const nextHex = [COLORS.blue, COLORS.red, COLORS.green, COLORS.yellow];
                const nextNames = ["blue", "red", "green", "yellow"];
                seats.forEach((pl, n) => {
                    const ci = assigned[n];
                    const c = FR_COLORS[ci];
                    if (c) {
                        nextHex[pl] = c.hex;
                        nextNames[pl] = c.id;
                    }
                });
                // Guarantee any unused corner base gets a distinct remaining color
                const used = new Set(seats.map(pl => nextNames[pl]));
                const unused = FR_COLORS.slice(0, 4).filter(c => !used.has(c.id));
                let ui = 0;
                for (let pl = 0; pl < 4; pl++) {
                    if (!seats.includes(pl) && unused[ui]) {
                        nextHex[pl] = unused[ui].hex;
                        nextNames[pl] = unused[ui].id;
                        ui++;
                    }
                }
                seatHex = nextHex;
                seatColorNames = nextNames;
            } else {
                seatHex = [COLORS.blue, COLORS.red, COLORS.green, COLORS.yellow];
                seatColorNames = ["blue", "red", "green", "yellow"];
            }
        }
        const stepOne = (s: any, pl: number, t: number) => {
            if (t === BYPASS) return 0;
            if (t === 50 && !canEnterHome(s, pl)) return BYPASS;
            return t + 1;
        };
        const simulateSteps = (s: any, pl: number, t: number, v: number) => {
            if (t < 0) return 0;
            let nt = t;
            for (let k = 0; k < v; k++) {
                if (nt === 56) return -1;
                nt = stepOne(s, pl, nt);
            }
            return nt;
        };
        function controlPl(s: any, pl: number): number {
            if (!s.places.includes(pl) && !s.out.includes(pl)) return pl;
            if (isTeam(s)) {
                const startIdx = s.seats.indexOf(pl);
                for (let off = 1; off < s.seats.length; off++) {
                    const ally = s.seats[(startIdx + off) % s.seats.length];
                    if (sameTeam(s, pl, ally) && !s.out.includes(ally) && !s.places.includes(ally)) return ally;
                }
            }
            return -1;
        }
        let S: any = null, tokEls: any[][] = [[], [], [], []];

        const face = (v: number, spin?: boolean) => Dice.show($("g-face"), v, spin);

        function paintEntranceLocks(s: any) {
            document.querySelectorAll("#board [data-lock-pl]").forEach((el: any) => {
                const pl = Number(el.dataset.lockPl);
                const locked = Boolean(s && s.rule === "kill" && !s.out.includes(pl) && !(s.kills && s.kills[pl] > 0));
                if (el._lastLocked !== locked) {
                    el._lastLocked = locked;
                    el.classList.toggle("hidden", !locked);
                }
            });
        }

        function build() {
            refreshSquarePalette(S.seats);
            const box = (c: number, r: number, w: number, hh: number, cls: string, style?: string, inner?: string) => `<div class="${cls}" style="left:${c * U}%;top:${r * U}%;width:${w * U}%;height:${hh * U}%;${style || ""}">${inner || ""}</div>`;
            const basePlOrder: [number, number, number][] = [[0, 0, 1], [9, 0, 2], [9, 9, 3], [0, 9, 0]];
            let h = "";
            basePlOrder.forEach(([c, r, pl]) => {
                const hex = seatHex[pl];
                h += box(c, r, 6, 6, "base", `background:${hex};--bc:${hex}`, "").replace('class="base"', `class="base" data-base-pl="${pl}"`)
                    + box(c + 1, r + 1, 4, 4, "base-in", `--bc:${hex}`).replace('class="base-in"', `class="base-in" data-base-pl="${pl}"`);
                SLOT.forEach(([x, y]) => { h += box(c + x, r + y, 1, 1, "pad", `--c:${hex}`).replace('class="pad"', `class="pad" data-base-pl="${pl}"`); });
            });
            if (passCount) SEATS[passCount].forEach((pl, n) => { const [c, r] = P[pl].base; h += box(c, r ? 14 : 0, 6, 1, r || Net.on || devMode || AUTO_DEVELOPER ? "lbl" : "lbl flip", "", Net.on ? esc(Net.players[n].name) : (devMode || AUTO_DEVELOPER) ? esc(n === 0 ? (me ? me.name : "You") : devName(n, passCount)) : `Player ${n + 1}`); });
            const startPlByIdx: Record<number, number> = { 0: 1, 13: 2, 26: 3, 39: 0 };
            PATH.forEach(([c, r], i) => {
                const spl = startPlByIdx[i];
                h += box(c, r, 1, 1, "cell" + (SAFE.has(i) && spl === undefined ? " star" : ""), spl !== undefined ? `background:${seatHex[spl]}` : "");
            });
            const hcList: [number, [number, number][]][] = [[1, HC.red], [2, HC.green], [3, HC.yellow], [0, HC.blue]];
            hcList.forEach(([plIdx, cells]) => cells.forEach(([c, r], idx) => {
                const lock = idx === 0 && S.seats.includes(plIdx) ? `<span class="entrance-lock hidden" data-lock-pl="${plIdx}">${LOCK_X_HTML}</span>` : "";
                h += box(c, r, 1, 1, "cell", `background:${seatHex[plIdx]}`, lock);
            }));
            h += box(6, 6, 3, 3, "center", `background:conic-gradient(from -45deg, ${seatHex[2]} 0 25%, ${seatHex[3]} 0 50%, ${seatHex[0]} 0 75%, ${seatHex[1]} 0)`);
            tokEls = [[], [], [], []];
            $("board").innerHTML = h;
            S.seats.forEach((pl: number) => {
                const hex = seatHex[pl];
                for (let i = 0; i < 4; i++) {
                    const el = document.createElement("div");
                    el.className = "tok"; el.dataset.pl = String(pl); el.dataset.i = String(i); el.style.setProperty("--c", hex);
                    el.innerHTML = "<i></i>";
                    el.style.width = el.style.height = U + "%";
                    $("board").appendChild(el);
                    tokEls[pl].push(el);
                }
            });
            paintEntranceLocks(S);
        }

        function pos(pl: number, i: number) {
            const t = S.t[pl][i], p = P[pl];
            if (t < 0) return [p.base[0] + SLOT[i][0], p.base[1] + SLOT[i][1]];
            if (t <= 50 || t === BYPASS) return PATH[cellOf(pl, t)];
            if (t < 56) return p.home[t - 51];
            const [vx, vy] = p.fin[i];
            return [vx - 0.5, vy - 0.21];
        }

        function render() {
            const items: any[] = [], grp: Record<string, any[]> = {};
            S.seats.forEach((pl: number) => S.t[pl].forEach((t: number, i: number) => { const [x, y] = pos(pl, i); const o = { pl, i, t, x, y, dx: 0, s: t === 56 ? 0.42 : 1 }; items.push(o); (grp[x + "," + y] = grp[x + "," + y] || []).push(o); }));
            Object.values(grp).forEach(g => { if (g.length > 1 && g[0].t >= 0 && g[0].t < 56 && g[0].t !== 56) g.forEach((o, k) => { o.dx = (k - (g.length - 1) / 2) * 0.3; o.s = 0.75; }); });
            items.forEach(o => {
                const el = tokEls[o.pl][o.i];
                const tf = `translate3d(${(o.x + o.dx) * 100}%, ${(o.y - 0.22) * 100}%, 0) scale(${o.s})`;
                const z = String(Math.round(o.y * 10) + 1);
                if (!el._placed) {
                    el._placed = true;
                    el._lastTf = tf;
                    el._lastZ = z;
                    el.style.transition = "none";
                    el.style.transform = tf;
                    el.style.zIndex = z;
                    requestAnimationFrame(() => { if (el.style.transition === "none") el.style.transition = ""; });
                } else {
                    if (el._lastTf !== tf) { el._lastTf = tf; el.style.transform = tf; }
                    if (el._lastZ !== z) { el._lastZ = z; el.style.zIndex = z; }
                }
            });
        }

        function options(s: any, pl: number, v: number) {
            const out: number[] = []; let baseSeen = false;
            s.t[pl].forEach((t: number, i: number) => {
                if (t < 0) { if (v === 6 && !baseSeen) { baseSeen = true; out.push(i); } }
                else if (simulateSteps(s, pl, t, v) >= 0) out.push(i);
            });
            return out;
        }

        function ai(s: any, pl: number, opts: number[], v: number) {
            const enemies = s.seats.filter((o: number) => !sameTeam(s, pl, o));
            const unlocked = canEnterHome(s, pl);
            const score = (i: number) => {
                const t = s.t[pl][i], nt = t < 0 ? 0 : simulateSteps(s, pl, t, v);
                let sc = nt === BYPASS ? 51 : nt;
                if (nt === 56) sc += 100;
                if (t < 0) sc += 60;
                if (onTrack(nt)) {
                    const c = cellOf(pl, nt);
                    if (SAFE.has(c)) sc += 20;
                    else {
                        if (enemies.some((o: number) => s.t[o].some((ot: number) => onTrack(ot) && cellOf(o, ot) === c))) sc += unlocked ? 120 : 250;
                        if (enemies.some((o: number) => s.t[o].some((ot: number) => onTrack(ot) && (c - cellOf(o, ot) + 52) % 52 <= 6 && cellOf(o, ot) !== c))) sc -= 40;
                    }
                    if (!unlocked) {
                        if (enemies.some((o: number) => s.t[o].some((ot: number) => onTrack(ot) && (cellOf(o, ot) - c + 52) % 52 > 0 && (cellOf(o, ot) - c + 52) % 52 <= 6))) sc += 30;
                    }
                }
                return sc;
            };
            return opts.reduce((b, i) => score(i) > score(b) ? i : b);
        }

        function smartRollValue(sixes: number, noMoveCount: number, hasBase: boolean, hasAnyMove: (val: number) => boolean): number {
            if (sixes >= 1) return 1 + Math.floor(Math.random() * 5);
            const stuckAll = hasBase && [1, 2, 3, 4, 5].every(x => !hasAnyMove(x));
            if (stuckAll && noMoveCount >= 2) return 6;
            const r = 1 + Math.floor(Math.random() * 6);
            if (r !== 6 && hasBase && noMoveCount >= 2 && !hasAnyMove(r)) return 6;
            return r;
        }

        async function roll(s: any, pl: number) {
            const you = Net.on ? s.turn === Net.me : (devMode || !passCount) ? pl === 0 : (passCount > 0 && (!AUTO_DEVELOPER || pl === 0));
            $("g-you").classList.toggle("on", pl === 0);
            $("g-com").classList.toggle("on", pl === 2);
            $("screen-game").classList.toggle("my-turn", you);
            document.querySelectorAll("#screen-game .pp-pin").forEach((el: any) => el.classList.toggle("on", Number(el.dataset.k) === s.seats.indexOf(pl)));
            document.querySelectorAll("#board [data-base-pl]").forEach((el: any) => el.classList.toggle("turn-on", Number(el.dataset.basePl) === pl));
            if (passCount) {
                document.querySelectorAll(".pp").forEach((el: any) => el.classList.toggle("on", Number(el.dataset.pl) === pl));
            }
            $("g-face").style.setProperty("--dc", seatHex[pl]);
            if (s.snap.v) { face(s.snap.v); await wait(180); return s.snap.v; }
            const seatUid = Net.on && Net.players[s.turn] ? Net.players[s.turn].uid : "";
            const hasBuffered = Net.on && (Net.hasBufferedMove() || (seatUid && Net.quitters.includes(seatUid)));
            let auto = false;
            const ctrl = controlPl(s, pl);
            const hasBase = ctrl >= 0 && s.t[ctrl].some((posVal: number) => posVal < 0);
            const noMoveCount = ctrl >= 0 ? (Number(s.noMove?.[ctrl]) || 0) : 0;
            let v = smartRollValue(s.sixes, noMoveCount, hasBase, val => ctrl >= 0 && options(s, ctrl, val).length > 0);
            if (hasBuffered) {
                const n = await Net.next(seatUid);
                if (s.dead) return 0;
                if (n === -1) { s.out.push(pl); return 0; }
                auto = n > 10;
                v = n % 10;
                if (auto) {
                    if (Net.replaying) {
                        s.miss[pl] = (s.miss[pl] || 0) + 1;
                        if (s.miss[pl] >= AFK_KICK) { s.out.push(pl); s.kicked = (s.kicked || []).concat(pl); }
                    } else {
                        markAway(s, pl, nameOf(pl));
                        paintAway(s);
                    }
                    s.snap.miss = { ...s.miss };
                    s.snap.out = s.out.slice();
                    s.snap.kicked = (s.kicked || []).slice();
                    if (s.out.includes(pl)) return 0;
                }
                s.auto = auto;
                s.snap.v = v;
                if (Net.replaying) {
                    if (!Net.hasBufferedMove()) face(v, false);
                    return v;
                }
            } else {
                if (Net.replaying) {
                    Net.replaying = false;
                    render();
                    paintAway(s);
                    paintWon(s);
                    paintEntranceLocks(s);
                }
                if (you) {
                    $("g-dice").classList.add("ready");
                    SFX.play("turn");
                    const tapped = await waitForChoice<boolean>(s, done => { s.tap = () => done(true); });
                    s.tap = null;
                    $("g-dice").classList.remove("ready");
                    if (!tapped || s.dead) return 0;
                    auto = false;
                } else if (!Net.on) await wait(280);
                if (s.dead) return 0;
                if (Net.on && !you) {
                    const mySeatIdx = Math.max(0, Net.players.findIndex((p: any) => p.uid === user?.uid));
                    const n = await Net.nextOrAutoRoll(seatUid, s, AFK_MS + mySeatIdx * 120, v, nameOf(pl));
                    if (n === -1) { s.out.push(pl); return 0; }
                    auto = n > 10; v = n % 10;
                }
                if (s.dead) return 0;
                const rollSendP = (Net.on && you) ? Net.send(v) : null;
                if (auto) {
                    markAway(s, pl, nameOf(pl));
                    paintAway(s);
                    s.snap.miss = { ...s.miss };
                    s.snap.out = s.out.slice();
                    s.snap.kicked = (s.kicked || []).slice();
                    if (s.out.includes(pl)) return 0;
                }
                s.auto = auto;
                s.snap.v = v;
                if (!Net.on) saveView(false);
                SFX.play("dice");
                face(v, true);
                if (!Net.replaying && you) {
                    Stats.add("rolls");
                    if (v === 6) Stats.add("sixes");
                }
                await wait(Dice.TIME);
                if (s.dead) return 0;
                if (rollSendP) {
                    const locked = await rollSendP;
                    if (Number.isInteger(locked) && locked >= 1 && locked <= 20) {
                        const lockedAuto = locked > 10;
                        const lockedV = locked % 10;
                        if (lockedV !== v) { v = lockedV; s.snap.v = v; face(v, false); }
                        if (lockedAuto && !auto) {
                            auto = true;
                            s.auto = true;
                            markAway(s, pl, nameOf(pl));
                            paintAway(s);
                            s.snap.miss = { ...s.miss };
                            s.snap.out = s.out.slice();
                            s.snap.kicked = (s.kicked || []).slice();
                            if (s.out.includes(pl)) return 0;
                        }
                    }
                }
                if (v === 6) SFX.play("six");
                await wait(100);
                return v;
            }
            SFX.play("dice");
            face(v, true);
            if (!Net.replaying && you) {
                Stats.add("rolls");
                if (v === 6) Stats.add("sixes");
            }
            await wait(Dice.TIME);
            if (s.dead) return 0;
            if (v === 6) SFX.play("six");
            await wait(100);
            return v;
        }

        function pick(s: any, pl: number, opts: number[], v: number): Promise<number> {
            const base = opts.find(i => s.t[pl][i] < 0);
            const group = base === undefined ? opts : opts.concat([0, 1, 2, 3].filter(i => s.t[pl][i] < 0 && i !== base));
            group.forEach(i => { tokEls[pl][i].classList.add("go"); if (v === 6) tokEls[pl][i].classList.add("six"); });
            return new Promise(r => {
                s.opts = group;
                s.pickPl = pl;
                s.pick = (i: number) => { group.forEach(j => tokEls[pl][j].classList.remove("go", "six")); s.pick = null; r(i); };
            });
        }

        async function move(s: any, pl: number, i: number, v: number) {
            const ts = s.t[pl];
            if (Net.replaying) {
                ts[i] = simulateSteps(s, pl, ts[i], v);
                let bonus = ts[i] === 56;
                if (onTrack(ts[i]) && !SAFE.has(cellOf(pl, ts[i]))) {
                    const c = cellOf(pl, ts[i]);
                    s.seats.filter((o: number) => !sameTeam(s, pl, o)).forEach((o: number) => {
                        const j = s.t[o].findIndex((t: number) => onTrack(t) && cellOf(o, t) === c);
                        if (j >= 0) {
                            s.t[o][j] = -1;
                            s.kills[pl] = (s.kills[pl] || 0) + 1;
                            if (s.snap) s.snap.kills = { ...s.kills };
                            bonus = true;
                        }
                    });
                }
                return bonus;
            }
            const leftBase = ts[i] < 0;
            if (leftBase) { ts[i] = 0; glide(tokEls[pl][i], OUT_MS); render(); SFX.play("out"); await wait(OUT_MS); }
            else for (let k = 0; k < v; k++) { ts[i] = stepOne(s, pl, ts[i]); render(); hopTok(tokEls[pl][i]); SFX.play("step"); await wait(HOP); if (s.dead) return false; }
            let bonus = ts[i] === 56;
            if (bonus) {
                SFX.play("home");
                if (pl === myPl()) Stats.add("tokensHome");
            }
            let killed = false;
            const backs: Promise<void>[] = [];
            const landedOnSafe = onTrack(ts[i]) && SAFE.has(cellOf(pl, ts[i]));
            if (landedOnSafe) {
                if (!leftBase) SFX.play("safe");
            } else if (onTrack(ts[i]) && !SAFE.has(cellOf(pl, ts[i]))) {
                const c = cellOf(pl, ts[i]);
                s.seats.filter((o: number) => !sameTeam(s, pl, o)).forEach((o: number) => {
                    const j = s.t[o].findIndex((t: number) => onTrack(t) && cellOf(o, t) === c);
                    if (j >= 0) {
                        const prev = s.kills[pl] || 0;
                        s.kills[pl] = prev + 1;
                        if (s.snap) s.snap.kills = { ...s.kills };
                        backs.push(walkBack(s, s.t[o], j, tokEls[o][j], render, (t: number) => t === BYPASS ? 50 : t - 1));
                        killed = true; bonus = true; SFX.play("kill");
                        if (s.rule === "kill" && prev === 0) toast(`${nameOf(pl)} unlocked home entrance!`);
                        if (pl === myPl()) Stats.add("captured");
                        if (o === myPl()) { s.myKilled = (s.myKilled || 0) + 1; Stats.add("killed"); }
                    }
                });
            }
            paintEntranceLocks(s);
            render();
            if (killed) await Promise.all(backs);
            else await wait(140);
            if (s.dead) return false;
            return bonus;
        }

        function nextTurn(s: any) {
            for (let step = 0; step < s.seats.length; step++) {
                s.turn = (s.turn + 1) % s.seats.length;
                const cand = s.seats[s.turn];
                if (!s.out.includes(cand) && controlPl(s, cand) >= 0) break;
            }
            s.sixes = 0;
        }

        const nameOf = (pl: number) => {
            const n = SEATS[passCount] ? SEATS[passCount].indexOf(pl) : -1;
            return Net.on ? (Net.players[n] ? Net.players[n].name : "Player") : passCount ? ((devMode || AUTO_DEVELOPER) ? (n === 0 ? (me ? me.name : "You") : devName(n, passCount)) : `Player ${n + 1}`) : pl === 0 ? (me ? me.name : "You") : devName(1, 2);
        };

        function saveSquareHistory(s: any, forcedOutcome?: "quit" | "kicked" | "completed", useKeepalive = false) {
            if (!s || s.historySaved) return;
            const source: "developer" | "pass" | "friends" = Net.on ? "friends" : (devMode || !passCount) ? "developer" : "pass";
            const mine = myPl();
            const m = Net.on ? Match.cur : null;
            const rule: "normal" | "team" | "kill" = s.rule === "team" || s.rule === "kill" ? s.rule : "normal";
            const players: GameHistoryPlayer[] = (s.seats || []).map((pl: number) => {
                const place = placeOf(s, pl);
                const kicked = (s.kicked || []).includes(pl);
                const left = (s.out || []).includes(pl);
                const status: GameHistoryPlayer["status"] = place > 0
                    ? (rule !== "team" && place >= s.seats.length ? "lost" : "won")
                    : kicked ? "kicked" : left ? "left" : s.snap?.end ? "lost" : "playing";
                return {
                    name: nameOf(pl) || "Player",
                    color: seatColorNames[pl] || "",
                    hex: seatHex[pl] || "#29a9f9",
                    place,
                    ...(isTeam(s) ? { team: getSeatTeam(s, pl) } : {}),
                    kills: Number(s.kills && s.kills[pl]) || 0,
                    home: Array.isArray(s.t && s.t[pl]) ? s.t[pl].filter((t: number) => t === 56).length : 0,
                    status,
                    ...(mine >= 0 && pl === mine ? { you: true } : {})
                };
            });
            let myPlace = mine >= 0 ? placeOf(s, mine) : 0;
            let outcome: GameHistoryEntry["outcome"] = "completed";
            let prize = 0;
            const entryFee = m ? Math.max(0, Number(m.entry) || 0) : 0;
            if (forcedOutcome === "quit" || forcedOutcome === "kicked") {
                outcome = forcedOutcome;
                myPlace = 0;
            } else if (mine >= 0) {
                if (rule === "team" && typeof s.winTeam === "number" && s.winTeam >= 0) {
                    const wonTeam = getSeatTeam(s, mine) === s.winTeam;
                    outcome = wonTeam ? "won" : "lost";
                    myPlace = wonTeam ? (myPlace || 1) : 0;
                    prize = wonTeam && m ? Match.prize({ ...m, rule: "team" }, 1) : 0;
                } else {
                    const idx = Array.isArray(s.places) ? s.places.indexOf(mine) : -1;
                    if (idx >= 0) {
                        myPlace = idx + 1;
                        prize = m ? Match.prize(m, myPlace) : 0;
                        const isLast = idx === (s.seats.length - 1) && prize === 0;
                        outcome = isLast ? "lost" : "won";
                    } else {
                        outcome = "lost";
                    }
                }
            } else {
                outcome = "completed";
            }
            const winner = rule === "team" && typeof s.winTeam === "number" && s.winTeam >= 0
                ? `Team ${s.winTeam + 1}`
                : (Array.isArray(s.places) && s.places.length ? nameOf(s.places[0]) : "");
            const myPlayer = mine >= 0 ? players.find(p => p.you) : null;
            GameHistory.record(s, {
                id: s.matchId,
                source,
                board: "Classic",
                playersCount: (s.seats || []).length || 2,
                rule,
                roomCode: Net.on && Net.code ? String(Net.code) : "",
                entry: entryFee,
                prize,
                netCoins: prize - entryFee,
                outcome,
                myPlace,
                myName: mine >= 0 ? nameOf(mine) : "Pass N Play",
                myColor: mine >= 0 ? (seatColorNames[mine] || "") : "",
                winner,
                kills: mine >= 0 ? (Number(s.kills && s.kills[mine]) || 0) : players.reduce((a, b) => a + b.kills, 0),
                killed: Number(s.myKilled) || 0,
                tokensHome: myPlayer ? myPlayer.home : Math.max(0, ...players.map(p => p.home)),
                players
            }, useKeepalive);
        }

        function endGame(s: any) {
            hideTurnTimer();
            $("screen-game").classList.remove("my-turn");
            const wasReplaying = Net.replaying;
            Net.replaying = false;
            render();
            paintAway(s);
            paintWon(s);
            paintEntranceLocks(s);
            showResult("g", s, s.seats, myPl(), nameOf);
            Net.paintRematch();
            s.snap = { t: s.t, turn: s.turn, sixes: 0, noMove: {}, end: true, rule: s.rule, teamsByPl: s.teamsByPl ? { ...s.teamsByPl } : undefined, kills: { ...(s.kills || {}) }, winTeam: s.winTeam, places: s.places.slice(), out: s.out.slice(), kicked: (s.kicked || []).slice(), miss: { ...s.miss }, matchId: s.matchId, counted: !!s.counted, startedAt: s.startedAt, myKilled: s.myKilled || 0, historySaved: !!s.historySaved };
            saveSquareHistory(s);
            if (!Net.on) saveView(false);
            if (!wasReplaying) {
                const myIdx = s.places.indexOf(myPl());
                const won = s.rule === "team" && typeof s.winTeam === "number"
                    ? ((passCount && !devMode) || (myPl() >= 0 && getSeatTeam(s, myPl()) === s.winTeam))
                    : ((passCount && !devMode) || (myIdx >= 0 && myIdx < s.seats.length - 1));
                SFX.play(won ? "win" : "lose");
                setTimeout(() => {
                    if (s.dead) return;
                    show("g-end", true);
                    flushRewardPopups(500);
                }, 1700);
            } else {
                show("g-end", true);
                flushRewardPopups(500);
            }
        }

        function retire(s: any, pl: number) {
            if (!s.places.includes(pl)) { s.t[pl] = [-1, -1, -1, -1]; tokEls[pl].forEach(el => { el.style.display = "none"; }); }
            paintEntranceLocks(s);
            markLeft(document.querySelector(`#screen-game [data-k="${s.seats.indexOf(pl)}"] .p5`), (s.kicked || []).includes(pl));
            if (pl === myPl()) {
                const kicked = (s.kicked || []).includes(pl);
                Stats.finish(s, -1, pl, false);
                saveSquareHistory(s, kicked ? "kicked" : "quit");
                quit();
                toast(kicked ? "You crossed 5 warnings and were kicked out from the room" : "You were removed for not playing");
                $("toast").classList.add("red");
                return true;
            }
            if (settle(s, s.seats, myPl())) { endGame(s); return true; }
            nextTurn(s);
            return false;
        }

        async function run(s: any) {
            while (!s.dead) {
                s.snap = { t: s.t.map((a: number[]) => a.slice()), turn: s.turn, sixes: s.sixes, noMove: { ...(s.noMove || {}) }, v: s.resume || 0, mv: s.resumeMove, rule: s.rule, teamsByPl: s.teamsByPl ? { ...s.teamsByPl } : undefined, kills: { ...(s.kills || {}) }, winTeam: s.winTeam, miss: { ...s.miss }, out: s.out.slice(), kicked: (s.kicked || []).slice(), places: s.places.slice(), matchId: s.matchId, counted: !!s.counted, startedAt: s.startedAt, myKilled: s.myKilled || 0, historySaved: !!s.historySaved };
                if (!Net.on) saveView(false);
                s.resume = 0;
                const replay = s.resumeMove;
                s.resumeMove = undefined;
                const pl = s.seats[s.turn], ctrl = controlPl(s, pl);
                if (ctrl < 0) { if (settle(s, s.seats, myPl())) { endGame(s); return; } nextTurn(s); continue; }
                const v = await roll(s, pl);
                if (s.dead) return;
                if (s.out.includes(pl)) { if (retire(s, pl)) return; continue; }
                s.sixes = v === 6 ? s.sixes + 1 : 0;
                if (!s.noMove) s.noMove = {};
                let again = false;
                if (s.sixes === 3) {
                    s.noMove[ctrl] = 0;
                    if (!Net.replaying) {
                        toast("Three sixes in a row! Turn skipped");
                        SFX.play("bad");
                        await wait(650);
                    }
                }
                else {
                    const opts = options(s, ctrl, v);
                    if (v === 6 || opts.length) s.noMove[ctrl] = 0;
                    else s.noMove[ctrl] = (Number(s.noMove[ctrl]) || 0) + 1;
                    if (!opts.length) {
                        if (!Net.replaying) {
                            await wait(300);
                        }
                    }
                    else {
                        const you = Net.on ? s.turn === Net.me : (devMode || !passCount) ? pl === 0 : (passCount > 0 && (!AUTO_DEVELOPER || pl === 0));
                        const seatUid = Net.on && Net.players[s.turn] ? Net.players[s.turn].uid : "";
                        let i: any = opts[0];
                        let pickSendP: Promise<number> | null = null;
                        if (opts.includes(replay)) i = replay;
                        else if (opts.length > 1 || (v === 6 && s.t[ctrl][i] < 0)) {
                            if (Net.on && (Net.hasBufferedMove() || (seatUid && Net.quitters.includes(seatUid)))) {
                                i = await Net.next(seatUid);
                            } else {
                                if (Net.replaying) { Net.replaying = false; face(v, false); render(); paintAway(s); paintWon(s); paintEntranceLocks(s); }
                                if (you) {
                                    if (!Net.replaying && ctrl !== pl) toast(`Playing for teammate ${nameOf(ctrl)}`);
                                    const chosen = pick(s, ctrl, opts, v);
                                    const picked = await waitForChoice<number>(s, done => chosen.then(done));
                                    if (picked === null || s.dead) return;
                                    i = picked;
                                    if (Net.on) pickSendP = Net.send(i);
                                } else if (Net.on) {
                                    const mySeatIdx = Math.max(0, Net.players.findIndex((p: any) => p.uid === user?.uid));
                                    const fb = ai(s, ctrl, opts, v);
                                    const got = await Net.nextOrAutoMove(seatUid, s, s.auto ? AFK_PICK_MS : AFK_MS + mySeatIdx * 120, fb, false, nameOf(pl), !Net.replaying && !s.auto);
                                    i = got === -1 || opts.includes(got) ? got : fb;
                                }
                                else i = ai(s, ctrl, opts, v);
                            }
                        }
                        if (i === -1) { s.out.push(pl); if (retire(s, pl)) return; continue; }
                        if (s.dead) return;
                        s.snap.mv = i;
                        const bonus = await move(s, ctrl, i, v);
                        if (pickSendP) await pickSendP;
                        if (s.dead) return;
                        if (s.t[ctrl].every((t: number) => t === 56)) {
                            addPlace(s, ctrl, myPl(), nameOf, s.seats.length);
                            paintWon(s);
                            if (settle(s, s.seats, myPl())) { endGame(s); return; }
                        } else
                            again = v === 6 || bonus;
                    }
                }
                if (!again) nextTurn(s);
            }
        }

        function newGame() {
            hideTurnTimer();
            if (S) S.dead = true;
            $("g-dice").classList.remove("ready");
            const seats = passCount ? SEATS[passCount] : [0, 2];
            const teamsByPl: Record<number, 0 | 1> = {};
            if (curRule === "team" && seats.length === 4) {
                seats.forEach(pl => { teamsByPl[pl] = (pl % 2) as 0 | 1; });
            }
            S = { t: P.map(() => [-1, -1, -1, -1]), seats, teamsByPl, turn: 0, sixes: 0, noMove: {}, dead: false, rule: curRule || "normal", kills: {}, myKilled: 0, startedAt: Date.now(), historySaved: false, miss: {}, out: [], places: [], matchId: Net.on && Net.code ? `room:${Net.code}:r${Net.round || 1}` : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}` };
            refreshSquarePalette(seats);
            layout(); build(); face(1); render(); paintAway(S); paintWon(S); paintEntranceLocks(S);
            Net.paintRematch();
            show("g-end", false);
            show("g-quit", false);
            show("screen-game", true);
            run(S);
        }

        const social = () => !passCount || Net.on || devMode || AUTO_DEVELOPER;
        function pinArt(k: number, art: string, on: boolean, info: any) {
            const you = !passCount || !Net.on ? k === 0 : k === Net.me;
            const top = !!info.top;
            const num = (v: any) => Number(v).toLocaleString("en-US");
            const coins = info.coins === undefined ? "" : `<div class="p5-coins"><svg class="ic" aria-hidden="true"><use href="#ic-coin"/></svg>${num(info.coins)}</div>`;
            const gems = info.gems === undefined ? "" : `<div class="p5-gems"><svg class="ic" aria-hidden="true"><use href="#ic-gem"/></svg>${num(info.gems)}</div>`;
            const bal = coins || gems ? `<div class="p5-bal">${coins}${gems}</div>` : "";
            const teamTag = info.team >= 0 ? `<span class="p5-team${info.team === 1 ? " t2" : ""}">Team ${info.team + 1}</span>` : "";
            const cardBtn = `<button type="button" class="p5-card" data-open aria-label="Profile"><span class="avatar"${art ? ` style='${art}'` : ""}>${art && art.includes("url(") ? "" : esc(initialOf(info.name))}</span><b>${esc(info.name)}</b><span class="p5-dots"><i></i><i></i><i></i><i></i><i></i></span></button>`;
            const cardWrap = teamTag ? `<span class="p5-card-wrap">${cardBtn}${teamTag}</span>` : cardBtn;
            const act = !on ? "" : you
                ? `<button type="button" class="p5-act chat-btn" data-chat aria-label="Chat">${Social.icon}${Social.badge()}</button>`
                : `<button type="button" class="p5-act" data-gift aria-label="Send gift">${icHtml("ic-gift")}</button>`;
            const online = on;
            return `<div class="p5 ${you ? "me" : "them"}" style="--c:${info.color || "#ffc61a"}">
                ${top && online ? bal : ""}
                <div class="p5-main">
                    ${cardWrap}
                    ${act}
                </div>
                ${online ? (top ? "" : bal) : ""}
            </div>`;
        }
        function setupSocial() {
            if (!social()) { if (Social) Social.release(); return; }
            const mk = (p: any, you: boolean) => ({ you, dev: !!p.dev, uid: p.uid, name: p.name, pic: p.pic || "", coins: p.coins, gems: p.gems, allow: { voice: true, chat: true, gift: true }, buddy: "no" });
            const list = !passCount
                ? [mk({ uid: user ? user.uid : "", name: me ? me.name : "You", pic: me ? pictureUrl(me.avatar, me.photoURL) : "", coins: me ? me.coins : 0, gems: me ? me.gems : 0 }, true), mk({ dev: true, uid: DEV.uid, name: devName(1, 2), pic: devPic(), coins: DEV.coins, gems: DEV.gems }, false)]
                : Net.on ? Net.players.map((p: any, n: number) => mk(Object.assign({}, p, n === Net.me && me ? { coins: me.coins, gems: me.gems } : {}), n === Net.me))
                    : SEATS[passCount].map((_pl, n) => n === 1 ? mk({ dev: true, uid: DEV.uid, name: devName(1, passCount), pic: devPic(), coins: DEV.coins, gems: DEV.gems }, false)
                        : n ? mk({ name: devName(n, passCount), pic: "", coins: BOT_COINS, gems: 10 }, false)
                            : mk({ uid: user ? user.uid : "", name: me ? me.name : "You", pic: me ? pictureUrl(me.avatar, me.photoURL) : "", coins: me ? me.coins : 0, gems: me ? me.gems : 0 }, true));
            const keep = S;
            Social.use({
                seats: list,
                cur: () => S === keep ? S : null,
                say(k: number, text: string, big: boolean, from?: number) {
                    const el = document.querySelector(`#screen-game [data-k="${k}"] .p5-say`);
                    if (!el) return;
                    if (big) giftFx(el, text, from === undefined ? null : document.querySelector(`#screen-game [data-k="${from}"] .p5-say`));
                }
            });
        }
        $("screen-game").addEventListener("click", (e: any) => {
            const pin = e.target.closest("[data-k]");
            if (!social() || !pin) return;
            const k = Number(pin.dataset.k);
            if (e.target.closest("[data-chat]")) Social.chat();
            else if (e.target.closest("[data-gift]")) Social.gift(k);
            else if (e.target.closest("[data-open]")) Social.profile(k);
        });

        function paintAway(s: any) {
            s.seats.forEach((pl: number) => paintMiss(document.querySelector(passCount ? `#screen-game .pp[data-pl="${pl}"]` : `#screen-game [data-k="${pl ? 1 : 0}"]`), s.miss[pl]));
        }

        function paintWon(s: any) {
            if (!s) return;
            s.seats.forEach((pl: number) => {
                const sel = passCount ? `#screen-game .pp[data-pl="${pl}"] .p5` : `#screen-game [data-k="${pl ? 1 : 0}"] .p5`;
                paintWinCard(document.querySelector(sel), placeOf(s, pl));
            });
            paintWinCoins("#board", s, s.seats);
        }

        function layout() {
            document.querySelector(".g-bar")!.insertBefore($("g-dice"), $("g-com"));
            $("screen-game").classList.toggle("pass", passCount > 0);
            const isDevMatch = devMode || AUTO_DEVELOPER;
            const prof = (pl: number) => {
                const n = SEATS[passCount].indexOf(pl), p = Net.on && Net.players[n] ? Net.players[n] : null;
                const name = p ? p.name : isDevMatch ? (n === 0 ? (me ? me.name : "You") : devName(n, passCount)) : `Player ${n + 1}`;
                const pic = p ? (p.pic || "") : isDevMatch ? (n === 0 && me ? pictureUrl(me.avatar, me.photoURL) : n === 1 ? devPic() : "") : "";
                const art = pic ? `background-image:url("${pic}")` : (Net.on || isDevMatch) ? "" : `background:${seatHex[pl]}`;
                const mine = (Net.on ? n === Net.me : isDevMatch && n === 0) && me;
                const info = { name, color: seatHex[pl], team: teamOf(S, pl), top: pl === 1 || pl === 2, coins: mine ? me.coins : p ? p.coins : isDevMatch && n ? (n === 1 ? DEV.coins : BOT_COINS) : undefined, gems: mine ? me.gems : p ? p.gems : isDevMatch && n ? (n === 1 ? DEV.gems : 10) : undefined };
                return `<span class="pp-pin" data-k="${n}">${pinArt(n, art, social(), info)}<span class="p5-say hidden"></span></span>`;
            };
            const flipped = (pl: number) => !Net.on && !isDevMatch && (pl === 1 || pl === 2);
            const boxFor = (pl: number) => passCount && S.seats.includes(pl)
                ? `<div class="pp${flipped(pl) ? " flip" : ""}${(pl === 2 || pl === 3) !== flipped(pl) ? " rev" : ""}" data-pl="${pl}">${prof(pl)}<em>◀</em></div>`
                : "<div></div>";
            if (!passCount) {
                const you = me ? { name: me.name, pic: pictureUrl(me.avatar, me.photoURL), coins: me.coins, gems: me.gems, top: false, team: -1, color: seatHex[0] } : { name: "You", pic: "", top: false, team: -1, color: seatHex[0] };
                const dev = { name: devName(1, 2), pic: devPic(), coins: DEV.coins, gems: DEV.gems, top: true, team: -1, color: seatHex[2] };
                const side = (k: number, p: any) => `<span class="pp-pin" data-k="${k}">${pinArt(k, p.pic ? `background-image:url("${p.pic}")` : "", true, p)}<span class="p5-say hidden"></span></span>`;
                $("g-you").innerHTML = "";
                $("g-com").innerHTML = "";
                $("pp-top").innerHTML = `<div></div><div class="pp">${side(1, dev)}</div>`;
                $("pp-bottom").innerHTML = `<div class="pp">${side(0, you)}</div><div></div>`;
            }
            $("screen-game").classList.toggle("duel", !passCount);
            setupSocial();
            if (passCount) {
                $("pp-top").innerHTML = boxFor(1) + boxFor(2);
                $("pp-bottom").innerHTML = boxFor(0) + boxFor(3);
            }
        }

        GAMES.square = {
            save: () => Net.on || $("screen-game").classList.contains("hidden") ? null
                : { passCount, devMode, snap: S?.snap || {}, quit: !$("g-quit").classList.contains("hidden") },
            load(d: any) {
                if (!d || !d.snap || !Array.isArray(d.snap.t)) return;
                passCount = d.passCount;
                devMode = !!d.devMode;
                curRule = d.snap.rule === "team" || d.snap.rule === "kill" ? d.snap.rule : "normal";
                const loadedSeats = passCount ? SEATS[passCount] : [0, 2];
                const loadedTeamsByPl: Record<number, 0 | 1> = d.snap.teamsByPl && typeof d.snap.teamsByPl === "object" ? { ...d.snap.teamsByPl } : {};
                if (curRule === "team" && loadedSeats.length === 4 && !Object.keys(loadedTeamsByPl).length) {
                    loadedSeats.forEach(pl => { loadedTeamsByPl[pl] = (pl % 2) as 0 | 1; });
                }
                S = { t: d.snap.t.map((a: number[]) => a.slice()), seats: loadedSeats, teamsByPl: loadedTeamsByPl, turn: d.snap.turn, sixes: d.snap.sixes, noMove: { ...(d.snap.noMove || {}) }, dead: false, rule: curRule, kills: { ...(d.snap.kills || {}) }, myKilled: Number(d.snap.myKilled) || 0, startedAt: Number(d.snap.startedAt) || Date.now(), historySaved: !!d.snap.historySaved, winTeam: d.snap.winTeam, miss: { ...d.snap.miss }, out: (d.snap.out || []).slice(), kicked: (d.snap.kicked || []).slice(), places: (d.snap.places || []).slice(), snap: d.snap, resume: d.snap.v, resumeMove: d.snap.mv, matchId: d.snap.matchId, counted: !!d.snap.counted };
                layout(); build(); face(d.snap.v || 1); render(); paintAway(S); paintWon(S); paintEntranceLocks(S);
                S.out.forEach((pl: number) => { tokEls[pl].forEach(el => { el.style.display = "none"; }); markLeft(document.querySelector(`#screen-game [data-k="${S.seats.indexOf(pl)}"] .p5`), (S.kicked || []).includes(pl)); });
                show("g-end", false);
                show("g-quit", d.quit);
                show("screen-game", true);
                if (d.snap.end) { showResult("g", S, S.seats, myPl(), nameOf); saveSquareHistory(S); show("g-end", true); }
                else run(S);
            }
        };

        function quit() {
            const wasOnline = Net.on;
            showBusy(wasOnline ? "Leaving room..." : "Quitting...");
            hideTurnTimer();
            if (S && !S.historySaved) saveSquareHistory(S, S.snap?.end ? "completed" : "quit", true);
            Net.leave();
            if (S) { S.dead = true; if (S.tap) S.tap(); }
            $("g-dice").classList.remove("ready");
            if (Social) Social.release();
            show("g-quit", false); show("g-end", false);
            setTimeout(() => {
                show("screen-game", false);
                flushOffscreenPaints();
                flushRewardPopups(220);
                hideBusy(true);
            }, wasOnline ? 260 : 160);
        }

        startDevSquare = (n: number) => { Net.leave(); devMode = true; passCount = n === 2 ? 0 : n; curRule = "normal"; newGame(); };
        startPassSquare = (n: number, rule = "normal") => { Net.leave(); devMode = false; passCount = n; curRule = rule; newGame(); };
        onlineSquare = (n: number, rule = "normal") => { devMode = false; passCount = n; curRule = rule; newGame(); };
        $("g-again").onclick = () => Net.on ? Net.sendRematch() : newGame();
        $("g-home").onclick = quit;
        $("g-menu").onclick = () => show("g-quit", true);
        $("g-quit-yes").onclick = quit;
        $("g-quit-no").onclick = () => show("g-quit", false);
        if ($("g-quit-x")) $("g-quit-x").onclick = $("g-quit-no").onclick;
        const fireDice = () => { if (S && S.tap) { const f = S.tap; S.tap = null; f(); } };
        $("g-dice").onpointerdown = (e: PointerEvent) => { if (e.button <= 0) fireDice(); };
        $("g-dice").onclick = fireDice;
        const pickFromBoard = (e: any) => {
            if (!S || !S.pick) return;
            const direct = e.target && e.target.closest ? e.target.closest(".tok.go") : null;
            if (direct && Number(direct.dataset.pl) === S.pickPl && S.opts.includes(Number(direct.dataset.i))) {
                S.pick(Number(direct.dataset.i));
                return;
            }
            if (typeof e.clientX !== "number" || typeof e.clientY !== "number") return;
            const boardEl = $("board");
            const bRect = boardEl.getBoundingClientRect();
            const maxDist = Math.max(24, bRect.width * 0.068);
            let best: any = null, bestD2 = maxDist * maxDist;
            boardEl.querySelectorAll(".tok.go").forEach((el: any) => {
                if (Number(el.dataset.pl) !== S.pickPl || !S.opts.includes(Number(el.dataset.i))) return;
                const r = el.getBoundingClientRect();
                const dx = e.clientX - (r.left + r.width / 2);
                const dy = e.clientY - (r.top + r.height / 2);
                const d2 = dx * dx + dy * dy;
                if (d2 <= bestD2) { bestD2 = d2; best = el; }
            });
            if (best) S.pick(Number(best.dataset.i));
        };
        $("board").onpointerdown = (e: PointerEvent) => { if (e.button <= 0) pickFromBoard(e); };
        $("board").onclick = pickFromBoard;
    })();

    /* ---------- game: 5 and 6 players ---------- */
    (() => {
        const BOARDS: Record<number, any> = {
            5: {
                names: ["red", "yellow", "blue", "orange", "green"], hex: ["#e8212a", "#ffdd15", "#29a9f9", "#f7931e", "#0fa83c"],
                view: 168, pads: [[0, 47], [0, 58], [-11.5, 63], [11.5, 63]], join: [3, 2, 4, 1], top: [2, 3], bottom: [1, 0, 4]
            },
            6: {
                names: ["red", "green", "orange", "blue", "yellow", "purple"], hex: ["#e8212a", "#0fa83c", "#f7931e", "#29a9f9", "#ffdd15", "#b02cf5"],
                view: 184, pads: [[0, 53], [0, 65], [-10, 70], [10, 70]], join: [3, 1, 4, 2, 5], top: [2, 3, 4], bottom: [1, 0, 5]
            },
            7: {
                names: ["red", "green", "orange", "blue", "yellow", "purple", "pink"], hex: ["#e8212a", "#0fa83c", "#f7931e", "#29a9f9", "#ffdd15", "#b02cf5", "#ff4da6"],
                view: 196, pads: [[0, 60.5], [0, 71.2], [-8.4, 76.2], [8.4, 76.2]], join: [3, 1, 4, 2, 5, 6], top: [2, 3, 4, 5], bottom: [1, 0, 6]
            },
            8: {
                names: ["red", "green", "orange", "blue", "yellow", "purple", "pink", "teal"], hex: ["#e8212a", "#0fa83c", "#f7931e", "#29a9f9", "#ffdd15", "#b02cf5", "#ff4da6", "#14d4c6"],
                view: 206, pads: [[0, 66.2], [0, 75.6], [-7, 82.6], [7, 82.6]], join: [4, 2, 6, 1, 5, 3, 7], top: [2, 3, 4, 5], bottom: [1, 0, 7, 6]
            }
        };
        let B: any, N: number, LEN: number, LAST: number, DONE: number, BYPASS: number, A: number, STEP: number, HEX: string[];
        let ext: any = null;
        const ss = () => ext ? ext.seats : seats;
        const cur = () => ext ? ext.cur() : S;
        const GIFTS: [string, number][] = [["😠", 0], ["🥿", 0], ["👄", 0], ["💪", 0], ["🌹", 0], ["👍", 0], ["😘", 0]];
        const MORE: [string, number][] = [["😂", 0], ["😎", 0], ["😭", 0], ["🔥", 0], ["👏", 0], ["🎉", 0], ["💔", 0], ["🤝", 0]];
        const PRESETS = ["Hi!", "Good luck", "Well played", "Oops!", "Hurry up", "Thanks"];

        const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
        const startOf = (pl: number) => pl * 13 + 8;
        const cellOf = (pl: number, t: number) => (startOf(pl) + (t === BYPASS ? LEN - 1 : t)) % LEN;
        const onTrack = (t: number) => (t >= 0 && t <= LAST) || t === BYPASS;
        const safe = (c: number) => c % 13 === 8 || c % 13 === 3;
        let passN = 0, devMode = false, curRule = "normal";
        const myPl = () => (passN && !devMode) ? -1 : (seats.find(x => x.you) || { pl: -1 }).pl;
        let S: any = null, mine = 2, rot = 0, toks: any[][] = [], seats: any[] = [], more = false, target: any = null, tipSeen = false;
        const canEnterHome = (s: any, pl: number) => !s || s.rule !== "kill" || Boolean(s.kills && s.kills[pl] > 0);
        const isTeam = (s: any) => Boolean(s && s.rule === "team" && N === 6);
        const teamOf = (s: any, pl: number) => isTeam(s) ? getSeatTeam(s, pl) : -1;
        const sameTeam = (s: any, a: number, b: number) => a === b || (isTeam(s) && getSeatTeam(s, a) === getSeatTeam(s, b));
        let starColorNames: string[] = [];
        const stepOne = (s: any, pl: number, t: number) => {
            if (t === BYPASS) return 0;
            if (t === LAST && !canEnterHome(s, pl)) return BYPASS;
            return t + 1;
        };
        const simulateSteps = (s: any, pl: number, t: number, v: number) => {
            if (t < 0) return 0;
            let nt = t;
            for (let k = 0; k < v; k++) {
                if (nt === DONE) return -1;
                nt = stepOne(s, pl, nt);
            }
            return nt;
        };
        function controlPl(s: any, pl: number): number {
            if (!s.places.includes(pl) && !s.out.includes(pl)) return pl;
            if (isTeam(s)) {
                const startIdx = seats.findIndex(x => x.pl === pl);
                for (let off = 1; off < seats.length; off++) {
                    const ally = seats[(startIdx + off) % seats.length].pl;
                    if (sameTeam(s, pl, ally) && !s.out.includes(ally) && !s.places.includes(ally)) return ally;
                }
            }
            return -1;
        }
        function paintEntranceLocks(s: any) {
            document.querySelectorAll("#board5 [data-lock-pl]").forEach((el: any) => {
                const pl = Number(el.dataset.lockPl);
                const locked = Boolean(s && s.rule === "kill" && !s.out.includes(pl) && !(s.kills && s.kills[pl] > 0));
                if (el._lastLocked !== locked) {
                    el._lastLocked = locked;
                    el.classList.toggle("hidden", !locked);
                }
            });
        }

        const at = (deg: number, x: number, d: number) => { const r = deg * Math.PI / 180; return [Math.sin(r) * d + Math.cos(r) * x, -Math.cos(r) * d + Math.sin(r) * x]; };

        let PATH: [number, number, number][] = [];
        function setBoard(n: number) {
            B = BOARDS[n]; N = n; HEX = B.hex;
            LEN = 13 * N; LAST = LEN - 2; DONE = LEN + 4; BYPASS = DONE + 1;
            STEP = 360 / N; A = 15 / Math.tan(Math.PI / N);
            PATH = [];
            for (let arm = 0; arm < N; arm++) {
                for (let r = 0; r < 6; r++) PATH.push([arm, -1, r]);
                PATH.push([arm, 0, 5]);
                for (let r = 5; r >= 0; r--) PATH.push([arm, 1, r]);
            }
        }
        const cellPos = ([arm, c, r]: [number, number, number]) => at(arm * STEP + rot, c * 10, A + r * 10 + 5);

        function draw() {
            const line = 'stroke="#222" stroke-width=".5"';
            let bases = "", arms = "";
            const apex = A / Math.cos(Math.PI / N), sin = Math.sin(Math.PI / N), cos = Math.cos(Math.PI / N);
            const x = 60 * sin, y = apex + 60 * cos, mid = (apex + 2 * y) / 3;
            const tri = (k: number) => `M0 ${-(mid + k * (apex - mid))}L${x * k} ${-(mid + k * (y - mid))}H${-x * k}Z`;
            HEX.forEach((hex, i) => {
                bases += `<g class="base5" data-base-pl="${i}" style="--bc:${hex}" transform="rotate(${(i + .5) * STEP + rot})">`
                    + `<path class="base5-outer" d="${tri(1)}" fill="${hex}" stroke="#111" stroke-width="1.2" stroke-linejoin="round"/>`
                    + `<path class="base5-inner" d="${tri(.64)}" fill="#fff" ${line}/>`
                    + B.pads.map(([px, d]: number[]) => `<circle cx="${px}" cy="${-d}" r="4.2" fill="${hex}" ${line}/>`).join("") + "</g>";
                let g = "";
                [-1, 0, 1].forEach(c => {
                    for (let r = 0; r < 6; r++) {
                        const home = c === 0 && r < 5, start = c === 1 && r === 4;
                        const cy = -(A + r * 10 + 10);
                        g += `<rect x="${c * 10 - 5}" y="${cy}" width="10" height="10" fill="${home || start ? hex : "#fff"}" ${line}/>`;
                        if (c === -1 && r === 3) g += `<polygon points="-10,${cy + 2.2} -9.2,${cy + 4.1} -7.1,${cy + 4.3} -8.7,${cy + 5.7} -8.2,${cy + 7.7} -10,${cy + 6.6} -11.8,${cy + 7.7} -11.3,${cy + 5.7} -12.9,${cy + 4.3} -10.8,${cy + 4.1}" fill="none" stroke="#333" stroke-width=".6" stroke-linejoin="round"/>`;
                        if (c === 0 && r === 5) g += `<path d="M0 ${cy + 2}v5M-2 ${cy + 5}l2 2 2-2" fill="none" stroke="${hex}" stroke-width=".9" stroke-linecap="round" stroke-linejoin="round"/>`;
                        if (c === 0 && r === 4 && seats.some(s => s.pl === i)) {
                            g += `<g class="entrance-lock hidden" data-lock-pl="${i}"><path d="M-3.2 ${cy + 1.8}L3.2 ${cy + 8.2}M3.2 ${cy + 1.8}L-3.2 ${cy + 8.2}" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round"/><path d="M-3.2 ${cy + 1.8}L3.2 ${cy + 8.2}M3.2 ${cy + 1.8}L-3.2 ${cy + 8.2}" stroke="#c40000" stroke-width="1.3" stroke-linecap="round"/></g>`;
                        }
                    }
                });
                g += `<path d="M0 0L-15 ${-A}H15Z" fill="${hex}" ${line} stroke-linejoin="round"/>`;
                arms += `<g transform="rotate(${i * STEP + rot})">${g}</g>`;
            });
            $("board5").innerHTML = `<svg viewBox="${-B.view / 2} ${-B.view / 2} ${B.view} ${B.view}">${bases}${arms}</svg>`;
            toks = HEX.map(() => []);
            seats.forEach(({ pl }) => {
                for (let i = 0; i < 4; i++) {
                    const el = document.createElement("div");
                    el.className = "tok"; el.dataset.pl = String(pl); el.dataset.i = String(i); el.style.setProperty("--c", HEX[pl]);
                    el.innerHTML = "<i></i>";
                    el.style.width = el.style.height = 1000 / B.view + "%";
                    $("board5").appendChild(el);
                    toks[pl].push(el);
                }
            });
            paintEntranceLocks(S);
        }

        function spot(pl: number, i: number) {
            const t = S.t[pl][i];
            if (t < 0) return at((pl + .5) * STEP + rot, B.pads[i][0], B.pads[i][1]);
            if (t <= LAST || t === BYPASS) return cellPos(PATH[cellOf(pl, t)]);
            if (t < DONE) return cellPos([pl, 0, 4 - (t - LAST - 1)]);
            const [px, py] = at(pl * STEP + rot, (i - 1.5) * 4.8, A * 0.855);
            return [px, py + 2.95];
        }

        function render() {
            const items: any[] = [], groups: Record<string, any[]> = {};
            seats.forEach(({ pl }) => S.t[pl].forEach((t: number, i: number) => {
                const [x, y] = spot(pl, i);
                const o = { pl, i, t, x, y, dx: 0, s: t === DONE ? .44 : 1 };
                items.push(o);
                const key = Math.round(x) + "," + Math.round(y);
                (groups[key] = groups[key] || []).push(o);
            }));
            Object.values(groups).forEach(g => { if (g.length > 1 && g[0].t >= 0 && g[0].t < DONE && g[0].t !== DONE) g.forEach((o, k) => { o.dx = (k - (g.length - 1) / 2) * 3; o.s = .75; }); });
            items.forEach(o => {
                const el = toks[o.pl][o.i];
                const tx = (o.x + o.dx + B.view / 2 - 5) * 10;
                const ty = (o.y + B.view / 2 - 7.2) * 10;
                const tf = `translate3d(${tx}%, ${ty}%, 0) scale(${o.s})`;
                const z = String(Math.round(o.y + 110));
                if (!el._placed) {
                    el._placed = true;
                    el._lastTf = tf;
                    el._lastZ = z;
                    el.style.transition = "none";
                    el.style.transform = tf;
                    el.style.zIndex = z;
                    requestAnimationFrame(() => { if (el.style.transition === "none") el.style.transition = ""; });
                } else {
                    if (el._lastTf !== tf) { el._lastTf = tf; el.style.transform = tf; }
                    if (el._lastZ !== z) { el._lastZ = z; el.style.zIndex = z; }
                }
            });
        }

        const face = (v: number, spin?: boolean) => Dice.show($("five-face"), v, spin);

        function makeSeats() {
            starColorNames = B.names.slice();
            if (Net.on) {
                if (curRule === "team" && N === 6 && Net.players.length === 6) {
                    // Place Team 1 on one half [0, 1, 5] and Team 2 on the opposite half [3, 2, 4]
                    const t0 = Net.players.filter((p: any) => Net.teams && Net.teams[p.uid] === 0);
                    const t1 = Net.players.filter((p: any) => !Net.teams || Net.teams[p.uid] !== 0);
                    const t0Slots = [0, 1, 5];
                    const t1Slots = [3, 2, 4];
                    const all: any[] = [];
                    t0.forEach((p: any, idx: number) => {
                        const n = Net.players.indexOf(p);
                        all.push({ pl: t0Slots[idx], team: 0, you: p.uid === user.uid, uid: p.uid, name: p.name, pic: p.pic || "", allow: { voice: true, chat: true, gift: true }, buddy: "no", coins: n === Net.me && me ? me.coins : p.coins, gems: n === Net.me && me ? me.gems : p.gems });
                    });
                    t1.forEach((p: any, idx: number) => {
                        const n = Net.players.indexOf(p);
                        all.push({ pl: t1Slots[idx], team: 1, you: p.uid === user.uid, uid: p.uid, name: p.name, pic: p.pic || "", allow: { voice: true, chat: true, gift: true }, buddy: "no", coins: n === Net.me && me ? me.coins : p.coins, gems: n === Net.me && me ? me.gems : p.gems });
                    });
                    const myEntry = all.find((x: any) => x.you) || all[0];
                    mine = myEntry.pl;
                    rot = 180 - (mine + .5) * STEP;
                    seats = all.map((x: any) => Object.assign(x, { k: (x.pl - mine + N) % N })).sort((a: any, b: any) => a.pl - b.pl);
                } else {
                    const host = Math.max(0, B.names.indexOf(FR_COLORS[Net.color].id));
                    const all = Net.players.map((p: any, n: number) => ({ pl: (host + (n ? B.join[n - 1] : 0)) % N, you: n === Net.me, uid: p.uid, name: p.name, pic: p.pic || "", allow: { voice: true, chat: true, gift: true }, buddy: "no", coins: n === Net.me && me ? me.coins : p.coins, gems: n === Net.me && me ? me.gems : p.gems }));
                    mine = all[Net.me].pl;
                    rot = 180 - (mine + .5) * STEP;
                    seats = all.map((x: any) => Object.assign(x, { k: (x.pl - mine + N) % N })).sort((a: any, b: any) => a.pl - b.pl);
                }
                // Official Ludo local unique colors: local player sees their own selected color
                const pref = user && Net.colors && typeof Net.colors[user.uid] === "number" ? Net.colors[user.uid] : fr.color;
                const assigned = assignLocalColors(seats, user ? user.uid : "", pref, Net.colors, N);
                const nextHex = B.hex.slice();
                const nextNames = B.names.slice();
                seats.forEach((s: any, idx: number) => {
                    const ci = assigned[idx];
                    const c = FR_COLORS[ci];
                    if (c) {
                        nextHex[s.pl] = c.hex;
                        nextNames[s.pl] = c.id;
                    }
                });
                HEX = nextHex;
                starColorNames = nextNames;
                return;
            }
            HEX = B.hex.slice();
            if (passN) {
                const isDevMatch = devMode || AUTO_DEVELOPER;
                seats = Array.from({ length: N }, (_, k) => ({ pl: (mine + k) % N, k, team: curRule === "team" && N === 6 ? (k < 3 ? 0 : 1) : -1, you: !isDevMatch || k === 0, name: isDevMatch && k > 0 ? devName(k, N) : isDevMatch ? (me ? me.name : "You") : `Player ${k + 1}`, pic: isDevMatch ? (k === 0 && me ? pictureUrl(me.avatar, me.photoURL) : k === 1 ? devPic() : "") : "", dev: isDevMatch && k === 1 }));
                if (isDevMatch) seats.forEach((x, k) => Object.assign(x, { allow: { voice: true, chat: true, gift: true }, buddy: "no" }, k === 1 ? { coins: DEV.coins, gems: DEV.gems } : k ? { coins: BOT_COINS, gems: 10 } : me ? { uid: user ? user.uid : "", name: me.name, pic: pictureUrl(me.avatar, me.photoURL), coins: me.coins, gems: me.gems } : {}));
                return;
            }
            const you = { pl: mine, k: 0, you: true, name: me ? me.name : "You", pic: me ? pictureUrl(me.avatar) : "", coins: me ? me.coins : 0, gems: me ? me.gems : 0 };
            seats = [you];
        }

        let unread = 0;
        const CHAT_ICON = '<svg viewBox="0 0 48 44" aria-hidden="true"><path d="M8 2h32a6 6 0 0 1 6 6v18a6 6 0 0 1-6 6H22L12 42V32H8a6 6 0 0 1-6-6V8a6 6 0 0 1 6-6Z" fill="#fff" stroke="#06245f" stroke-width="3" stroke-linejoin="round"/><circle cx="14" cy="17" r="3.4" fill="#06245f"/><circle cx="24" cy="17" r="3.4" fill="#06245f"/><circle cx="34" cy="17" r="3.4" fill="#06245f"/></svg>';

        function card(offset: number) {
            const k = seats.findIndex(x => x.k === offset), s = seats[k];
            if (!s) return '<div class="p5 none"></div>';
            const tIdx = teamOf(S, s.pl);
            const teamTag = tIdx >= 0 ? `<span class="p5-team${tIdx === 1 ? " t2" : ""}">Team ${tIdx + 1}</span>` : "";
            if (passN && !devMode && !AUTO_DEVELOPER) {
                const passCard = `<div class="p5-card"><span class="avatar"${s.pic ? ` style='background:url("${esc(s.pic)}") center / cover'` : ""}>${s.pic ? "" : esc(initialOf(s.name))}</span><b>${esc(s.name)}</b><span class="p5-dots"><i></i><i></i><i></i><i></i><i></i></span></div>`;
                return `<div class="p5 pass${!Net.on && B.top.includes(offset) ? " flip" : ""}" data-seat="${k}" style="--c:${HEX[s.pl]}">${teamTag ? `<span class="p5-card-wrap">${passCard}${teamTag}</span>` : passCard}</div>`;
            }
            const top = B.top.includes(offset);
            const coins = s.coins === undefined ? "" : `<div class="p5-coins"><svg class="ic" aria-hidden="true"><use href="#ic-coin"/></svg>${Number(s.coins).toLocaleString("en-US")}</div>`;
            const gems = s.gems === undefined ? "" : `<div class="p5-gems"><svg class="ic" aria-hidden="true"><use href="#ic-gem"/></svg>${Number(s.gems).toLocaleString("en-US")}</div>`;
            const bal = coins || gems ? `<div class="p5-bal">${coins}${gems}</div>` : "";
            const act = s.you
                ? `<button type="button" class="p5-act chat-btn" data-chat aria-label="Chat">${CHAT_ICON}<i class="p5-badge${unread ? "" : " hidden"}">${unread}</i></button>`
                : `<button type="button" class="p5-act" data-gift aria-label="Send gift">${icHtml("ic-gift")}</button>`;
            const cardBtn = `<button type="button" class="p5-card" data-open><span class="avatar"${s.pic ? ` style='background-image:url("${esc(s.pic)}")'` : ""}>${s.pic ? "" : esc(initialOf(s.name))}</span><b>${esc(s.name)}</b><span class="p5-dots"><i></i><i></i><i></i><i></i><i></i></span></button>`;
            return `<div class="p5 ${s.you ? "me" : "them"}" data-seat="${k}" style="--c:${HEX[s.pl]}">
                ${top ? bal : ""}
                <div class="p5-main">
                    ${teamTag ? `<span class="p5-card-wrap">${cardBtn}${teamTag}</span>` : cardBtn}
                    ${act}
                </div>
                ${top ? "" : bal}
                <span class="p5-say hidden"></span></div>`;
        }

        function paintAway(s: any) {
            seats.forEach((x, k) => paintMiss(document.querySelector(`#screen-five .p5[data-seat="${k}"]`), s.miss[x.pl]));
        }

        function paintWon(s: any) {
            if (!s) return;
            seats.forEach((x, k) => {
                paintWinCard(document.querySelector(`#screen-five .p5[data-seat="${k}"]`), placeOf(s, x.pl));
            });
            paintWinCoins("#board5", s, seats.map(x => x.pl));
        }

        function paintCards() {
            $("five-top").innerHTML = B.top.map(card).join("");
            $("five-bottom").innerHTML = B.bottom.map(card).join("");
        }

        function say(k: number, text: string, big: boolean, from?: number) {
            if (ext) return ext.say(k, text, big, from);
            const el = document.querySelector(`.p5[data-seat="${k}"] .p5-say`);
            if (!el) return;
            if (big) giftFx(el, text, from === undefined ? null : document.querySelector(`.p5[data-seat="${from}"] .p5-say`));
        }

        function options(pl: number, v: number) {
            const out: number[] = []; let baseSeen = false;
            S.t[pl].forEach((t: number, i: number) => {
                if (t < 0) { if (v === 6 && !baseSeen) { baseSeen = true; out.push(i); } }
                else if (simulateSteps(S, pl, t, v) >= 0) out.push(i);
            });
            return out;
        }

        function ai(pl: number, opts: number[], v: number) {
            const enemies = seats.filter(s => !sameTeam(S, pl, s.pl)).flatMap(s => S.t[s.pl].filter(onTrack).map((t: number) => cellOf(s.pl, t)));
            const unlocked = canEnterHome(S, pl);
            const score = (i: number) => {
                const t = S.t[pl][i], nt = t < 0 ? 0 : simulateSteps(S, pl, t, v);
                let sc = (nt === BYPASS ? LAST + 1 : nt) + (nt === DONE ? 100 : 0) + (t < 0 ? 60 : 0);
                if (onTrack(nt)) {
                    const c = cellOf(pl, nt);
                    if (safe(c)) sc += 20;
                    else {
                        if (enemies.includes(c)) sc += unlocked ? 120 : 250;
                        if (enemies.some(e => { const gap = (c - e + LEN) % LEN; return gap > 0 && gap <= 6; })) sc -= 40;
                    }
                    if (!unlocked && enemies.some(e => { const ahead = (e - c + LEN) % LEN; return ahead > 0 && ahead <= 6; })) sc += 30;
                }
                return sc;
            };
            return opts.reduce((b, i) => score(i) > score(b) ? i : b);
        }

        const paused = () => !$("five-quit").classList.contains("hidden");

        async function roll(s: any, seat: number) {
            const { pl, you } = seats[seat];
            $("screen-five").classList.toggle("my-turn", you);
            document.querySelectorAll(".p5").forEach((el: any) => el.classList.toggle("on", Number(el.dataset.seat) === seat));
            document.querySelectorAll("#board5 [data-base-pl]").forEach((el: any) => el.classList.toggle("turn-on", Number(el.dataset.basePl) === pl));
            $("five-face").style.setProperty("--dc", HEX[pl]);
            if (s.snap.v) { face(s.snap.v); await wait(180); return s.snap.v; }
            const seatUid = Net.on && seats[seat] ? seats[seat].uid : "";
            const hasBuffered = Net.on && (Net.hasBufferedMove() || (seatUid && Net.quitters.includes(seatUid)));
            let auto = false;
            const ctrl = controlPl(s, pl);
            const hasBase = ctrl >= 0 && s.t[ctrl].some((posVal: number) => posVal < 0);
            const noMoveCount = ctrl >= 0 ? (Number(s.noMove?.[ctrl]) || 0) : 0;
            let v = (() => {
                if (s.sixes >= 1) return 1 + Math.floor(Math.random() * 5);
                const hasAnyMove = (val: number) => ctrl >= 0 && options(ctrl, val).length > 0;
                const stuckAll = hasBase && [1, 2, 3, 4, 5].every(x => !hasAnyMove(x));
                if (stuckAll && noMoveCount >= 2) return 6;
                const r = 1 + Math.floor(Math.random() * 6);
                if (r !== 6 && hasBase && noMoveCount >= 2 && !hasAnyMove(r)) return 6;
                return r;
            })();
            if (hasBuffered) {
                const n = await Net.next(seatUid);
                if (s.dead) return 0;
                if (n === -1) { s.out.push(pl); return 0; }
                auto = n > 10;
                v = n % 10;
                if (auto) {
                    if (Net.replaying) {
                        s.miss[pl] = (s.miss[pl] || 0) + 1;
                        if (s.miss[pl] >= AFK_KICK) { s.out.push(pl); s.kicked = (s.kicked || []).concat(pl); }
                    } else {
                        markAway(s, pl, nameOf(pl));
                        paintAway(s);
                    }
                    s.snap.miss = { ...s.miss };
                    s.snap.out = s.out.slice();
                    s.snap.kicked = (s.kicked || []).slice();
                    if (s.out.includes(pl)) return 0;
                }
                s.auto = auto;
                s.snap.v = v;
                if (Net.replaying) {
                    if (!Net.hasBufferedMove()) face(v, false);
                    return v;
                }
            } else {
                if (Net.replaying) {
                    Net.replaying = false;
                    render();
                    paintAway(s);
                    paintWon(s);
                    paintEntranceLocks(s);
                }
                if (you) {
                    $("five-dice").classList.add("ready");
                    SFX.play("turn");
                    const tapped = await waitForChoice<boolean>(s, done => { s.tap = () => done(true); });
                    s.tap = null;
                    $("five-dice").classList.remove("ready");
                    if (!tapped || s.dead) return 0;
                    auto = false;
                } else if (!Net.on) {
                    do await wait(280); while (paused() && !s.dead);
                }
                if (s.dead) return 0;
                if (Net.on && !you) {
                    const mySeatIdx = Math.max(0, Net.players.findIndex((p: any) => p.uid === user?.uid));
                    const n = await Net.nextOrAutoRoll(seatUid, s, AFK_MS + mySeatIdx * 120, v, nameOf(pl));
                    if (n === -1) { s.out.push(pl); return 0; }
                    auto = n > 10; v = n % 10;
                }
                if (s.dead) return 0;
                const rollSendP = (Net.on && you) ? Net.send(v) : null;
                if (auto) {
                    markAway(s, pl, nameOf(pl));
                    paintAway(s);
                    s.snap.miss = { ...s.miss };
                    s.snap.out = s.out.slice();
                    s.snap.kicked = (s.kicked || []).slice();
                    if (s.out.includes(pl)) return 0;
                }
                s.auto = auto;
                s.snap.v = v;
                if (!Net.on) saveView(false);
                SFX.play("dice");
                face(v, true);
                if (!Net.replaying && you) {
                    Stats.add("rolls");
                    if (v === 6) Stats.add("sixes");
                }
                await wait(Dice.TIME);
                if (s.dead) return 0;
                if (rollSendP) {
                    const locked = await rollSendP;
                    if (Number.isInteger(locked) && locked >= 1 && locked <= 20) {
                        const lockedAuto = locked > 10;
                        const lockedV = locked % 10;
                        if (lockedV !== v) { v = lockedV; s.snap.v = v; face(v, false); }
                        if (lockedAuto && !auto) {
                            auto = true;
                            s.auto = true;
                            markAway(s, pl, nameOf(pl));
                            paintAway(s);
                            s.snap.miss = { ...s.miss };
                            s.snap.out = s.out.slice();
                            s.snap.kicked = (s.kicked || []).slice();
                            if (s.out.includes(pl)) return 0;
                        }
                    }
                }
                if (v === 6) SFX.play("six");
                await wait(100);
                return v;
            }
            SFX.play("dice");
            face(v, true);
            if (!Net.replaying && you) {
                Stats.add("rolls");
                if (v === 6) Stats.add("sixes");
            }
            await wait(Dice.TIME);
            if (s.dead) return 0;
            if (v === 6) SFX.play("six");
            await wait(100);
            return v;
        }

        function pick(s: any, pl: number, opts: number[], v: number): Promise<number> {
            const base = opts.find(i => s.t[pl][i] < 0);
            const group = base === undefined ? opts : opts.concat([0, 1, 2, 3].filter(i => s.t[pl][i] < 0 && i !== base));
            group.forEach(i => { toks[pl][i].classList.add("go"); if (v === 6) toks[pl][i].classList.add("six"); });
            return new Promise(r => {
                s.opts = group;
                s.pickPl = pl;
                s.pick = (i: number) => { group.forEach(j => toks[pl][j].classList.remove("go", "six")); s.pick = null; r(i); };
            });
        }

        async function move(s: any, pl: number, i: number, v: number) {
            const ts = s.t[pl];
            if (Net.replaying) {
                ts[i] = simulateSteps(s, pl, ts[i], v);
                let bonus = ts[i] === DONE;
                if (onTrack(ts[i]) && !safe(cellOf(pl, ts[i]))) {
                    const c = cellOf(pl, ts[i]);
                    seats.forEach(({ pl: o }) => {
                        if (sameTeam(s, pl, o)) return;
                        const j = s.t[o].findIndex((t: number) => onTrack(t) && cellOf(o, t) === c);
                        if (j >= 0) {
                            s.t[o][j] = -1;
                            s.kills[pl] = (s.kills[pl] || 0) + 1;
                            if (s.snap) s.snap.kills = { ...s.kills };
                            bonus = true;
                        }
                    });
                }
                return bonus;
            }
            const leftBase = ts[i] < 0;
            if (leftBase) { ts[i] = 0; glide(toks[pl][i], OUT_MS); render(); SFX.play("out"); await wait(OUT_MS); }
            else for (let k = 0; k < v; k++) { ts[i] = stepOne(s, pl, ts[i]); render(); hopTok(toks[pl][i]); SFX.play("step"); await wait(HOP); if (s.dead) return false; }
            let bonus = ts[i] === DONE;
            if (bonus) {
                SFX.play("home");
                if (pl === myPl()) Stats.add("tokensHome");
            }
            let killed = false;
            const backs: Promise<void>[] = [];
            const landedOnSafe = onTrack(ts[i]) && safe(cellOf(pl, ts[i]));
            if (landedOnSafe) {
                if (!leftBase) SFX.play("safe");
            } else if (onTrack(ts[i]) && !safe(cellOf(pl, ts[i]))) {
                const c = cellOf(pl, ts[i]);
                seats.forEach(({ pl: o }) => {
                    if (sameTeam(s, pl, o)) return;
                    const j = s.t[o].findIndex((t: number) => onTrack(t) && cellOf(o, t) === c);
                    if (j >= 0) {
                        const prev = s.kills[pl] || 0;
                        s.kills[pl] = prev + 1;
                        if (s.snap) s.snap.kills = { ...s.kills };
                        backs.push(walkBack(s, s.t[o], j, toks[o][j], render, (t: number) => t === BYPASS ? LAST : t - 1));
                        killed = true; bonus = true; SFX.play("kill");
                        if (s.rule === "kill" && prev === 0) toast(`${nameOf(pl)} unlocked home entrance!`);
                        if (pl === myPl()) Stats.add("captured");
                        if (o === myPl()) { s.myKilled = (s.myKilled || 0) + 1; Stats.add("killed"); }
                    }
                });
            }
            paintEntranceLocks(s);
            render();
            if (killed) await Promise.all(backs);
            else await wait(140);
            if (s.dead) return false;
            return bonus;
        }

        function nextTurn(s: any) {
            for (let step = 0; step < seats.length; step++) {
                s.turn = (s.turn + 1) % seats.length;
                const cand = seats[s.turn].pl;
                if (!s.out.includes(cand) && controlPl(s, cand) >= 0) break;
            }
            s.sixes = 0;
        }

        const nameOf = (pl: number) => (seats.find(x => x.pl === pl) || { name: "" }).name;

        function saveStarHistory(s: any, forcedOutcome?: "quit" | "kicked" | "completed", useKeepalive = false) {
            if (!s || s.historySaved) return;
            const source: "developer" | "pass" | "friends" = Net.on ? "friends" : (devMode || AUTO_DEVELOPER) ? "developer" : "pass";
            const minePl = myPl();
            const m = Net.on ? Match.cur : null;
            const rule: "normal" | "team" | "kill" = s.rule === "team" || s.rule === "kill" ? s.rule : "normal";
            const players: GameHistoryPlayer[] = seats.map(({ pl, name, you }) => {
                const place = placeOf(s, pl);
                const kicked = (s.kicked || []).includes(pl);
                const left = (s.out || []).includes(pl);
                const status: GameHistoryPlayer["status"] = place > 0
                    ? (rule !== "team" && place >= seats.length ? "lost" : "won")
                    : kicked ? "kicked" : left ? "left" : s.snap?.end ? "lost" : "playing";
                return {
                    name: name || "Player",
                    color: (starColorNames[pl] || B.names[pl]) || "",
                    hex: HEX[pl] || "#29a9f9",
                    place,
                    ...(isTeam(s) ? { team: getSeatTeam(s, pl) } : {}),
                    kills: Number(s.kills && s.kills[pl]) || 0,
                    home: Array.isArray(s.t && s.t[pl]) ? s.t[pl].filter((t: number) => t === DONE).length : 0,
                    status,
                    ...((minePl >= 0 ? pl === minePl : !!you) ? { you: true } : {})
                };
            });
            let myPlace = minePl >= 0 ? placeOf(s, minePl) : 0;
            let outcome: GameHistoryEntry["outcome"] = "completed";
            let prize = 0;
            const entryFee = m ? Math.max(0, Number(m.entry) || 0) : 0;
            if (forcedOutcome === "quit" || forcedOutcome === "kicked") {
                outcome = forcedOutcome;
                myPlace = 0;
            } else if (minePl >= 0) {
                if (rule === "team" && typeof s.winTeam === "number" && s.winTeam >= 0) {
                    const wonTeam = getSeatTeam(s, minePl) === s.winTeam;
                    outcome = wonTeam ? "won" : "lost";
                    myPlace = wonTeam ? (myPlace || 1) : 0;
                    prize = wonTeam && m ? Match.prize({ ...m, rule: "team" }, 1) : 0;
                } else {
                    const idx = Array.isArray(s.places) ? s.places.indexOf(minePl) : -1;
                    if (idx >= 0) {
                        myPlace = idx + 1;
                        prize = m ? Match.prize(m, myPlace) : 0;
                        const isLast = idx === (seats.length - 1) && prize === 0;
                        outcome = isLast ? "lost" : "won";
                    } else {
                        outcome = "lost";
                    }
                }
            } else {
                outcome = "completed";
            }
            const winner = rule === "team" && typeof s.winTeam === "number" && s.winTeam >= 0
                ? `Team ${s.winTeam + 1}`
                : (Array.isArray(s.places) && s.places.length ? nameOf(s.places[0]) : "");
            const myPlayer = minePl >= 0 ? players.find(p => p.you) : null;
            GameHistory.record(s, {
                id: s.matchId,
                source,
                board: N === 8 ? "8 Players" : N === 7 ? "7 Players" : N === 6 ? "6 Players" : "5 Players",
                playersCount: N,
                rule,
                roomCode: Net.on && Net.code ? String(Net.code) : "",
                entry: entryFee,
                prize,
                netCoins: prize - entryFee,
                outcome,
                myPlace,
                myName: minePl >= 0 ? nameOf(minePl) : "Pass N Play",
                myColor: minePl >= 0 ? ((starColorNames[minePl] || B.names[minePl]) || "") : "",
                winner,
                kills: minePl >= 0 ? (Number(s.kills && s.kills[minePl]) || 0) : players.reduce((a, b) => a + b.kills, 0),
                killed: Number(s.myKilled) || 0,
                tokensHome: myPlayer ? myPlayer.home : Math.max(0, ...players.map(p => p.home)),
                players
            }, useKeepalive);
        }

        function endGame(s: any) {
            hideTurnTimer();
            $("screen-five").classList.remove("my-turn");
            const wasReplaying = Net.replaying;
            Net.replaying = false;
            render();
            paintAway(s);
            paintWon(s);
            paintEntranceLocks(s);
            showResult("five", s, seats.map(x => x.pl), myPl(), nameOf);
            Net.paintRematch();
            s.snap = { t: s.t, turn: s.turn, sixes: 0, noMove: {}, end: true, rule: s.rule, teamsByPl: s.teamsByPl ? { ...s.teamsByPl } : undefined, kills: { ...(s.kills || {}) }, winTeam: s.winTeam, places: s.places.slice(), out: s.out.slice(), kicked: (s.kicked || []).slice(), miss: { ...s.miss }, matchId: s.matchId, counted: !!s.counted, startedAt: s.startedAt, myKilled: s.myKilled || 0, historySaved: !!s.historySaved };
            saveStarHistory(s);
            if (!Net.on) saveView(false);
            if (!wasReplaying) {
                const myIdx = s.places.indexOf(myPl());
                const won = s.rule === "team" && typeof s.winTeam === "number"
                    ? ((passN && !devMode) || (myPl() >= 0 && getSeatTeam(s, myPl()) === s.winTeam))
                    : ((passN && !devMode) || (myIdx >= 0 && myIdx < seats.length - 1));
                SFX.play(won ? "win" : "lose");
                setTimeout(() => {
                    if (s.dead) return;
                    show("five-end", true);
                    flushRewardPopups(500);
                }, 1700);
            } else {
                show("five-end", true);
                flushRewardPopups(500);
            }
        }

        function retire(s: any, pl: number) {
            if (!s.places.includes(pl)) { s.t[pl] = [-1, -1, -1, -1]; toks[pl].forEach(el => { el.style.display = "none"; }); }
            paintEntranceLocks(s);
            markLeft(document.querySelector(`#screen-five .p5[data-seat="${seats.findIndex(x => x.pl === pl)}"]`), (s.kicked || []).includes(pl));
            if (pl === myPl()) {
                const kicked = (s.kicked || []).includes(pl);
                Stats.finish(s, -1, pl, false);
                saveStarHistory(s, kicked ? "kicked" : "quit");
                quit();
                toast(kicked ? "You crossed 5 warnings and were kicked out from the room" : "You were removed for not playing");
                $("toast").classList.add("red");
                return true;
            }
            if (settle(s, seats.map(x => x.pl), myPl())) { endGame(s); return true; }
            nextTurn(s);
            return false;
        }

        async function run(s: any) {
            while (!s.dead) {
                s.snap = { t: s.t.map((a: number[]) => a.slice()), turn: s.turn, sixes: s.sixes, noMove: { ...(s.noMove || {}) }, v: s.resume || 0, mv: s.resumeMove, rule: s.rule, teamsByPl: s.teamsByPl ? { ...s.teamsByPl } : undefined, kills: { ...(s.kills || {}) }, winTeam: s.winTeam, miss: { ...s.miss }, out: s.out.slice(), kicked: (s.kicked || []).slice(), places: s.places.slice(), matchId: s.matchId, counted: !!s.counted, startedAt: s.startedAt, myKilled: s.myKilled || 0, historySaved: !!s.historySaved };
                if (!Net.on) saveView(false);
                s.resume = 0;
                const replay = s.resumeMove;
                s.resumeMove = undefined;
                const seat = s.turn, { pl, you } = seats[seat], ctrl = controlPl(s, pl);
                if (ctrl < 0) { if (settle(s, seats.map(x => x.pl), myPl())) { endGame(s); return; } nextTurn(s); continue; }
                const v = await roll(s, seat);
                if (s.dead) return;
                if (s.out.includes(pl)) { if (retire(s, pl)) return; continue; }
                s.sixes = v === 6 ? s.sixes + 1 : 0;
                if (!s.noMove) s.noMove = {};
                let again = false;
                if (s.sixes === 3) {
                    s.noMove[ctrl] = 0;
                    if (!Net.replaying) {
                        toast("Three sixes in a row! Turn skipped");
                        SFX.play("bad");
                        await wait(650);
                    }
                }
                else {
                    const opts = options(ctrl, v);
                    if (v === 6 || opts.length) s.noMove[ctrl] = 0;
                    else s.noMove[ctrl] = (Number(s.noMove[ctrl]) || 0) + 1;
                    if (!opts.length) {
                        if (!Net.replaying) {
                            await wait(300);
                        }
                    }
                    else {
                        const seatUid = Net.on && seats[seat] ? seats[seat].uid : "";
                        let i: any = opts[0];
                        let pickSendP: Promise<number> | null = null;
                        if (opts.includes(replay)) i = replay;
                        else if (opts.length > 1 || (v === 6 && s.t[ctrl][i] < 0)) {
                            if (Net.on && (Net.hasBufferedMove() || (seatUid && Net.quitters.includes(seatUid)))) {
                                i = await Net.next(seatUid);
                            } else {
                                if (Net.replaying) { Net.replaying = false; face(v, false); render(); paintAway(s); paintWon(s); paintEntranceLocks(s); }
                                if (you) {
                                    if (!Net.replaying && ctrl !== pl) toast(`Playing for teammate ${nameOf(ctrl)}`);
                                    const chosen = pick(s, ctrl, opts, v);
                                    const picked = await waitForChoice<number>(s, done => chosen.then(done));
                                    if (picked === null || s.dead) return;
                                    i = picked;
                                    if (Net.on) pickSendP = Net.send(i);
                                } else if (Net.on) {
                                    const mySeatIdx = Math.max(0, Net.players.findIndex((p: any) => p.uid === user?.uid));
                                    const fb = ai(ctrl, opts, v);
                                    const got = await Net.nextOrAutoMove(seatUid, s, s.auto ? AFK_PICK_MS : AFK_MS + mySeatIdx * 120, fb, false, nameOf(pl), !Net.replaying && !s.auto);
                                    i = got === -1 || opts.includes(got) ? got : fb;
                                }
                                else i = ai(ctrl, opts, v);
                            }
                        }
                        if (i === -1) { s.out.push(pl); if (retire(s, pl)) return; continue; }
                        if (s.dead) return;
                        s.snap.mv = i;
                        const bonus = await move(s, ctrl, i, v);
                        if (pickSendP) await pickSendP;
                        if (s.dead) return;
                        if (s.t[ctrl].every((t: number) => t === DONE)) {
                            addPlace(s, ctrl, myPl(), nameOf, seats.length);
                            paintWon(s);
                            if (settle(s, seats.map(x => x.pl), myPl())) { endGame(s); return; }
                        } else
                            again = v === 6 || bonus;
                    }
                }
                if (!again) nextTurn(s);
            }
        }

        const shut = () => document.querySelectorAll("#screen-five .g-end, #room-ui .g-end").forEach(el => el.classList.add("hidden"));

        function stop() {
            hideTurnTimer();
            $("screen-five").classList.remove("my-turn");
            if (!S) return;
            S.dead = true;
            hideNote();
            if (S.tap) S.tap();
        }

        function newGame() {
            stop();
            if (Social) Social.release();
            setBoard(passN || (fr.mode === 2 ? 6 : 5));
            mine = Math.max(0, B.names.indexOf(passN ? "blue" : FR_COLORS[fr.color].id));
            rot = 180 - (mine + .5) * STEP;
            makeSeats();
            const teamsByPl: Record<number, 0 | 1> = {};
            if (curRule === "team" && N === 6) {
                seats.forEach((x: any, idx: number) => {
                    teamsByPl[x.pl] = (x.team === 0 || x.team === 1) ? x.team : (idx < 3 ? 0 : 1);
                });
            }
            S = { t: HEX.map(() => [-1, -1, -1, -1]), teamsByPl, turn: 0, sixes: 0, noMove: {}, dead: false, rule: curRule || "normal", kills: {}, myKilled: 0, startedAt: Date.now(), historySaved: false, miss: {}, out: [], places: [], matchId: Net.on && Net.code ? `room:${Net.code}:r${Net.round || 1}` : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}` };
            draw(); paintCards(); paintAway(S); paintWon(S); paintEntranceLocks(S); face(1); render(); shut();
            Net.paintRematch();
            $("chat-list").innerHTML = "";
            unread = 0; paintBadge();
            $("five-dice").classList.remove("ready");
            show("screen-five", true);
            run(S);
        }

        function quit() {
            const wasOnline = Net.on;
            showBusy(wasOnline ? "Leaving room..." : "Quitting...");
            hideTurnTimer();
            if (S && !S.historySaved) saveStarHistory(S, S.snap?.end ? "completed" : "quit", true);
            Net.leave(); stop(); $("five-dice").classList.remove("ready"); shut();
            setTimeout(() => {
                show("screen-five", false);
                flushOffscreenPaints();
                flushRewardPopups(220);
                hideBusy(true);
            }, wasOnline ? 260 : 160);
        }

        let lastSeat = 0;
        $("screen-five").addEventListener("click", (e: any) => { const p = e.target.closest(".p5"); if (p) lastSeat = Number(p.dataset.seat); }, true);

        GAMES.five = {
            save() {
                if (Net.on || $("screen-five").classList.contains("hidden")) return null;
                const panel = document.querySelector("#screen-five .g-end:not(.hidden), #room-ui .g-end:not(.hidden)");
                const chatItems = Array.from($("chat-list").children).map((li: any) => ({
                    text: li.dataset?.raw ?? li.textContent ?? "",
                    kind: li.className || ""
                }));
                return {
                    passN, devMode, mode: fr.mode, color: fr.color, snap: S?.snap || {}, panel: panel ? panel.id : "", seat: lastSeat, chatItems,
                    more, text: $("chat-text").value, presets: !$("chat-presets").classList.contains("hidden"),
                    perms: seats.map(x => ({ allow: x.allow, buddy: x.buddy }))
                };
            },
            load(d: any) {
                if (!d || !d.snap || !Array.isArray(d.snap.t)) return;
                stop();
                passN = d.passN;
                devMode = !!d.devMode;
                curRule = d.snap.rule === "team" || d.snap.rule === "kill" ? d.snap.rule : "normal";
                if (typeof d.mode === "number") fr.mode = d.mode;
                if (typeof d.color === "number") fr.color = d.color;
                setBoard(passN || (fr.mode === 2 ? 6 : 5));
                mine = Math.max(0, B.names.indexOf(passN ? "blue" : FR_COLORS[fr.color].id));
                rot = 180 - (mine + .5) * STEP;
                makeSeats();
                seats.forEach((x, k) => { if (Array.isArray(d.perms) && d.perms[k] && d.perms[k].allow) Object.assign(x, d.perms[k]); });
                const loadedTeamsByPl: Record<number, 0 | 1> = d.snap.teamsByPl && typeof d.snap.teamsByPl === "object" ? { ...d.snap.teamsByPl } : {};
                if (curRule === "team" && N === 6 && !Object.keys(loadedTeamsByPl).length) {
                    seats.forEach((x, idx) => { loadedTeamsByPl[x.pl] = (x.team === 0 || x.team === 1) ? x.team : (idx < 3 ? 0 : 1); });
                }
                S = { t: d.snap.t.map((a: number[]) => a.slice()), teamsByPl: loadedTeamsByPl, turn: d.snap.turn, sixes: d.snap.sixes, noMove: { ...(d.snap.noMove || {}) }, dead: false, rule: curRule, kills: { ...(d.snap.kills || {}) }, myKilled: Number(d.snap.myKilled) || 0, startedAt: Number(d.snap.startedAt) || Date.now(), historySaved: !!d.snap.historySaved, winTeam: d.snap.winTeam, miss: { ...d.snap.miss }, out: (d.snap.out || []).slice(), kicked: (d.snap.kicked || []).slice(), places: (d.snap.places || []).slice(), snap: d.snap, resume: d.snap.v, resumeMove: d.snap.mv, matchId: d.snap.matchId, counted: !!d.snap.counted };
                draw(); paintCards(); paintAway(S); paintWon(S); paintEntranceLocks(S); face(d.snap.v || 1); render(); shut();
                S.out.forEach((pl: number) => { toks[pl].forEach(el => { el.style.display = "none"; }); markLeft(document.querySelector(`#screen-five .p5[data-seat="${seats.findIndex(x => x.pl === pl)}"]`), (S.kicked || []).includes(pl)); });
                $("chat-list").textContent = "";
                if (Array.isArray(d.chatItems)) {
                    d.chatItems.forEach((m: any) => {
                        if (m && typeof m.text === "string") addLine(m.text, typeof m.kind === "string" ? m.kind : "");
                    });
                }
                more = !!d.more;
                $("chat-text").value = d.text || "";
                $("chat-text").dispatchEvent(new Event("input"));
                show("chat-presets", !!d.presets);
                $("five-dice").classList.remove("ready");
                show("screen-five", true);
                if (d.panel === "five-gift" || d.panel === "five-bot") {
                    const btn: any = document.querySelector(`.p5[data-seat="${d.seat}"] ${d.panel === "five-gift" ? "[data-gift]" : "[data-open]"}`);
                    if (btn) btn.click();
                } else if (d.panel && d.panel !== "five-end") show(d.panel, true);
                if (d.snap.end) { showResult("five", S, seats.map(x => x.pl), myPl(), nameOf); saveStarHistory(S); show("five-end", true); }
                else run(S);
            }
        };

        function paintGifts() {
            const diceRow = `<div class="gift-dice-row">${DICE_GLYPHS.map((glyph, i) => `<button type="button" class="gift-dice-btn" data-send="${glyph}" aria-label="Dice ${i + 1}"><i>${icHtml(`dice-face-${i + 1}`, "ic chat-dice-ic")}</i></button>`).join("")}</div>`;
            const emojiGrid = `<div class="gift-emoji-grid">${GIFTS.concat(MORE).map(([icon]) => {
                const meta = giftMeta(icon);
                return `<button type="button" data-send="${icon}" aria-label="${esc(meta.label)}"><i>${icHtml(meta.sym, "ic gift-ic")}</i></button>`;
            }).join("")}</div>`;
            $("gift-grid").innerHTML = diceRow + emojiGrid;
        }

        function openGifts(seat: number) {
            const seatObj = ss()[seat];
            if (!seatObj || !seatObj.allow?.gift) { toast("Gifts are off for this player"); return; }
            shut(); target = seat; paintGifts(); show("five-gift", true);
        }

        function addLine(text: string, kind = "") {
            const li = document.createElement("li");
            li.className = kind;
            const rawText = String(text || "");
            li.dataset.raw = rawText;
            if (kind === "warn") {
                li.append(svgUse("ic-warn", "ic ic-inline"), " ");
                appendRichChatText(li, rawText);
            } else {
                const trimmed = rawText.trim();
                if (trimmed.length === 1 && DICE_GLYPH_MAP[trimmed]) {
                    li.classList.add("dice-only");
                }
                appendRichChatText(li, rawText);
            }
            const list = $("chat-list");
            if (!list) return;
            list.appendChild(li);
            while (list.children.length > 120) list.removeChild(list.firstElementChild!);
            list.scrollTop = list.scrollHeight;
        }

        let noteTimer: any = null;
        const hideNote = () => { clearTimeout(noteTimer); show("msg-note", false); syncNoteGap(); };
        const chatOpen = () => !$("five-chat").classList.contains("hidden");
        function paintBadge() {
            document.querySelectorAll(".p5-badge").forEach((b: any) => { b.textContent = unread > 9 ? "9+" : String(unread); b.classList.toggle("hidden", !unread); });
        }
        function openChat() {
            hideNote(); shut(); unread = 0; paintBadge();
            show("chat-presets", true); show("five-chat", true);
            const list = $("chat-list"); list.scrollTop = list.scrollHeight;
        }

        function banner(s: any, text: string) {
            $("msg-pic").style.backgroundImage = s.pic ? `url("${s.pic}")` : "";
            $("msg-pic").textContent = s.pic ? "" : initialOf(s.name);
            $("msg-name").textContent = s.name;
            const msgText = $("msg-text");
            msgText.textContent = "";
            appendRichChatText(msgText, text, "ic msg-dice-ic");
            const note = $("msg-note");
            note.classList.remove("hidden");
            note.style.animation = "none"; void note.offsetWidth; note.style.animation = "";
            syncNoteGap();
            clearTimeout(noteTimer);
            noteTimer = setTimeout(hideNote, 5000);
        }

        function receive(seat: number, text: string) {
            const s = ss()[seat];
            if (!s || !s.allow.chat) return;
            addLine(`${s.name}: ${text}`, "them");
            if (chatOpen()) hideNote();
            else { unread++; paintBadge(); banner(s, text); }
            SFX.play("msg", true);
            if (navigator.vibrate) navigator.vibrate(60);
        }

        function chat(text: string) {
            const own = ss().find((s: any) => s.you);
            const ownName = own?.name || me?.name || "You";
            addLine(`${ownName}: ${text}`, "me");
            if (own) { shut(); banner(own, text); SFX.play("msg"); }
            if (Net.on) { Net.sendChat(text); return; }
            if (!ext && passN && !devMode && !AUTO_DEVELOPER) return;
            const game = cur(), bot = ss().findIndex((s: any) => !s.you);
            setTimeout(() => {
                if (game === cur() && game && !game.dead) receive(bot, PRESETS[Math.floor(Math.random() * PRESETS.length)]);
            }, 1500);
        }

        $("msg-note").onclick = openChat;
        Net.onChat = (m: any) => {
            const g = cur();
            if (!g || g.dead) return;
            if (m.gift) {
                const k = ss().findIndex((s: any) => s.uid === m.to);
                if (k >= 0) say(k, m.text, true, ss().findIndex((s: any) => s.uid === m.uid));
                const now = Date.now();
                if (now - lastGiftSfxAt >= 130) { lastGiftSfxAt = now; SFX.play("gift", true); }
                if (user && m.to === user.uid && now - lastGiftToastAt >= 1200) {
                    lastGiftToastAt = now;
                    toast(`${m.name} sent you ${giftMeta(m.text).label}`);
                }
                return;
            }
            const k = ss().findIndex((s: any) => s.uid === m.uid);
            if (k >= 0) receive(k, m.text);
        };

        $("fr-start").onclick = () => {
            const startBtn = $("fr-start");
            setBtnBusy(startBtn, true, "Starting...");
            startBtn.classList.add("gone");
            show("fr-vs", false);
            show("fr-chest", true);
            if (Net.others().length && Net.on && Net.code) {
                showBusy("Starting match...");
                apiFetch(`/api/rooms/${encodeURIComponent(Net.code)}/start`, {
                    method: "POST"
                }).then((res) => {
                    if (res && res.room) Net.applyRoom(res.room);
                    setBtnBusy(startBtn, false);
                    hideBusy(true);
                }).catch(err => {
                    setBtnBusy(startBtn, false);
                    startBtn.classList.remove("gone");
                    show("fr-vs", true);
                    show("fr-chest", false);
                    hideBusy(true);
                    toast(err?.message || "Could not start the match.");
                });
            } else if (AUTO_DEVELOPER) {
                const n = fr.mode === 2 ? 6 : fr.mode === 1 ? 5 : 4;
                if (fr.rule === "team" && n !== 4 && n !== 6) {
                    setBtnBusy(startBtn, false);
                    startBtn.classList.remove("gone");
                    show("fr-vs", true);
                    show("fr-chest", false);
                    toast("Team Play requires 4P or 6P mode");
                    return;
                }
                showBusy("Loading game...");
                setTimeout(() => {
                    setBtnBusy(startBtn, false);
                    show("popup-friends", false);
                    (fr.mode ? startPassStar : startPassSquare)(n, fr.rule);
                    hideBusy(true);
                }, 180);
            } else {
                setBtnBusy(startBtn, false);
                startBtn.classList.remove("gone");
                show("fr-vs", true);
                show("fr-chest", false);
            }
        };
        startDevStar = (n: number) => { Net.leave(); devMode = true; passN = n; curRule = "normal"; newGame(); };
        startPassStar = (n: number, rule = "normal") => { Net.leave(); devMode = false; passN = n; curRule = rule; newGame(); };
        onlineStar = (n: number, rule = "normal") => { devMode = false; passN = 0; fr.mode = n === 6 ? 2 : 1; curRule = rule; newGame(); };
        $("five-again").onclick = () => Net.on ? Net.sendRematch() : newGame();
        $("five-home").onclick = quit;
        $("five-yes").onclick = quit;
        $("five-menu").onclick = () => show("five-quit", true);
        const fireDice = () => { if (S && S.tap) { const f = S.tap; S.tap = null; f(); } };
        $("five-dice").onpointerdown = (e: PointerEvent) => { if (e.button <= 0) fireDice(); };
        $("five-dice").onclick = fireDice;
        const pickFromBoard5 = (e: any) => {
            if (!S || !S.pick) return;
            const direct = e.target && e.target.closest ? e.target.closest(".tok.go") : null;
            if (direct && Number(direct.dataset.pl) === S.pickPl && S.opts.includes(Number(direct.dataset.i))) {
                S.pick(Number(direct.dataset.i));
                return;
            }
            if (typeof e.clientX !== "number" || typeof e.clientY !== "number") return;
            const boardEl = $("board5");
            const bRect = boardEl.getBoundingClientRect();
            const maxDist = Math.max(22, bRect.width * 0.064);
            let best: any = null, bestD2 = maxDist * maxDist;
            boardEl.querySelectorAll(".tok.go").forEach((el: any) => {
                if (Number(el.dataset.pl) !== S.pickPl || !S.opts.includes(Number(el.dataset.i))) return;
                const r = el.getBoundingClientRect();
                const dx = e.clientX - (r.left + r.width / 2);
                const dy = e.clientY - (r.top + r.height / 2);
                const d2 = dx * dx + dy * dy;
                if (d2 <= bestD2) { bestD2 = d2; best = el; }
            });
            if (best) S.pick(Number(best.dataset.i));
        };
        $("board5").onpointerdown = (e: PointerEvent) => { if (e.button <= 0) pickFromBoard5(e); };
        $("board5").onclick = pickFromBoard5;
        $("screen-five").addEventListener("click", (e: any) => {
            if (e.target.closest("[data-shut]")) { shut(); return; }
            const p = e.target.closest(".p5");
            if (!p || (passN && !devMode && !AUTO_DEVELOPER)) return;
            const seat = Number(p.dataset.seat);
            if (e.target.closest("[data-chat]")) openChat();
            else if (e.target.closest("[data-gift]")) openGifts(seat);
            else if (e.target.closest("[data-open]")) openProfile(seat);
        });
        function openProfile(seat: number) {
            const seatsList = ss();
            const s = seatsList[seat];
            if (!s || s.you) return;
            target = seat;
            const pic = s.dev ? devPic() : s.pic;
            const name = s.dev ? devName(1, seatsList ? seatsList.length : 2) : s.name;
            $("bot-pic").style.backgroundImage = pic ? `url("${pic}")` : "";
            $("bot-pic").textContent = pic ? "" : initialOf(name);
            $("bot-name").textContent = name;
            paintStats(s);
            paintBot();
            show("five-bot", true);
        }
        function paintStats(s: any) {
            const fill = (d: any) => document.querySelectorAll("#five-bot [data-stat]").forEach((el: any) => { el.textContent = Number(d[el.dataset.stat] || 0).toLocaleString("en-US"); });
            if (s.dev) {
                $("bot-id").textContent = "Developer opponent";
                fill(Object.assign({ coins: DEV.coins, gems: DEV.gems }, DEV.data));
            } else {
                $("bot-id").textContent = s.uid ? "ID : " + pidOf(s.uid) : "Developer player";
                fill({ coins: s.coins, gems: s.gems });
            }
        }
        liveDevRefreshFn = () => {
            const seatsList = ss();
            const liveDevName = devName(1, Array.isArray(seatsList) ? seatsList.length : 2);
            if (Array.isArray(seatsList)) {
                seatsList.forEach((s: any, idx: number) => {
                    if (!s || !s.dev) return;
                    const pic = devPic();
                    Object.assign(s, { uid: DEV.uid, name: liveDevName, pic, coins: DEV.coins, gems: DEV.gems });
                    const card = document.querySelector(`#screen-game [data-k="${idx}"] .p5, #screen-five .p5[data-seat="${idx}"]`);
                    if (card) {
                        const ava = card.querySelector(".avatar") as HTMLElement | null;
                        if (ava && !ava.classList.contains("won-place")) {
                            ava.style.backgroundImage = pic ? `url("${pic}")` : "";
                            ava.textContent = pic ? "" : initialOf(liveDevName);
                        }
                        const nameEl = card.querySelector(".p5-card b") as HTMLElement | null;
                        if (nameEl) nameEl.textContent = liveDevName;
                        const coinsEl = card.querySelector(".p5-coins");
                        if (coinsEl && coinsEl.lastChild) {
                            coinsEl.lastChild.textContent = Number(DEV.coins || 0).toLocaleString("en-US");
                        }
                    }
                });
            }
            if (!$("five-bot").classList.contains("hidden") && seatsList && seatsList[target] && seatsList[target].dev) {
                const pic = devPic();
                $("bot-pic").style.backgroundImage = pic ? `url("${pic}")` : "";
                $("bot-pic").textContent = pic ? "" : initialOf(liveDevName);
                $("bot-name").textContent = liveDevName;
                paintStats(seatsList[target]);
            }
            if (!$("popup-friends").classList.contains("hidden") && $("popup-friends").dataset.step === "room") {
                frSlots();
            }
        };
        liveRoomRefreshFn = () => {
            const seatsList = ss();
            if (!Array.isArray(seatsList)) return;
            const netMap = new Map<string, any>();
            if (Net.on && Array.isArray(Net.players)) {
                Net.players.forEach((p: any) => { if (p && p.uid) netMap.set(p.uid, p); });
            }
            const setBalText = (el: any, val: any) => {
                if (!el || val === undefined || val === null) return;
                const textVal = Number(val || 0).toLocaleString("en-US");
                if (el._lastBal === textVal) return;
                el._lastBal = textVal;
                if (el.lastChild && el.lastChild.nodeType === 3) {
                    el.lastChild.textContent = textVal;
                } else {
                    const svg = el.querySelector("svg");
                    el.textContent = "";
                    if (svg) el.appendChild(svg);
                    el.append(textVal);
                }
            };
            seatsList.forEach((s: any, idx: number) => {
                if (!s) return;
                const src = s.you && me
                    ? { name: me.name, pic: pictureUrl(me.avatar, me.photoURL), coins: me.coins, gems: me.gems }
                    : (s.uid && netMap.has(s.uid) ? netMap.get(s.uid) : null);
                if (src) {
                    if (src.name) s.name = src.name;
                    if (src.pic !== undefined) s.pic = src.pic;
                    if (src.coins !== undefined) s.coins = Number(src.coins) || 0;
                    if (src.gems !== undefined) s.gems = Number(src.gems) || 0;
                }
                const cards = document.querySelectorAll(`#screen-game [data-k="${idx}"] .p5, #screen-five .p5[data-seat="${idx}"]`);
                cards.forEach((cardEl: Element) => {
                    if (s.coins !== undefined) setBalText(cardEl.querySelector(".p5-coins"), s.coins);
                    if (s.gems !== undefined) setBalText(cardEl.querySelector(".p5-gems"), s.gems);
                    const nameEl = cardEl.querySelector(".p5-card b") as any;
                    if (nameEl && s.name && nameEl.textContent !== s.name) nameEl.textContent = s.name;
                    const ava = cardEl.querySelector(".avatar") as any;
                    if (ava && src && !ava.classList.contains("won-place")) {
                        const nextPic = src.pic || "";
                        const nextLetter = nextPic ? "" : initialOf(s.name);
                        if (ava._lastPic !== nextPic || ava._lastLetter !== nextLetter) {
                            ava._lastPic = nextPic;
                            ava._lastLetter = nextLetter;
                            ava.style.backgroundImage = nextPic ? `url("${nextPic}")` : "";
                            ava.textContent = nextLetter;
                        }
                    }
                });
            });
            if (!$("five-bot").classList.contains("hidden") && seatsList[target] && !seatsList[target].dev) {
                const s = seatsList[target];
                $("bot-pic").style.backgroundImage = s.pic ? `url("${s.pic}")` : "";
                $("bot-pic").textContent = s.pic ? "" : initialOf(s.name);
                $("bot-name").textContent = s.name || "Player";
                paintStats(s);
            }
            if (!$("popup-friends").classList.contains("hidden") && $("popup-friends").dataset.step === "room") {
                frSlots();
            }
        };
        function paintBot() {
            const s = ss()[target];
            if (!s) return;
            $("buddy-btn").textContent = ({ no: "Add Buddy", sent: "Buddy request sent, Not accepted yet", yes: "Remove Buddy" } as any)[s.buddy];
            $("buddy-btn").disabled = s.buddy === "sent";
            show("buddy-tip", !tipSeen && s.buddy === "no");
        }
        $("buddy-btn").onclick = () => {
            const s = ss()[target], game = cur();
            if (!s) return;
            tipSeen = true;
            if (s.buddy === "yes") s.buddy = "no";
            else {
                s.buddy = "sent";
                setTimeout(() => {
                    if (!game || game !== cur() || game.dead) return;
                    s.buddy = "yes";
                    toast(`${s.name} has accepted buddy request.`);
                    if (ss()[target] === s) paintBot();
                }, 2500);
            }
            paintBot();
        };
        $("chat-gift").onclick = () => openGifts(Math.max(0, ss().findIndex((s: any) => !s.you)));
        $("gift-grid").onclick = (e: any) => {
            const b = e.target.closest("[data-send]");
            if (!b) return;
            const giftKey = b.dataset.send;
            const to = ss()[target];
            if (!to) return;
            b.classList.remove("gift-sent-tap");
            requestAnimationFrame(() => b.classList.add("gift-sent-tap"));
            say(target, giftKey, true, ss().findIndex((s: any) => s.you));
            const now = Date.now();
            if (now - lastGiftSfxAt >= 130) { lastGiftSfxAt = now; SFX.play("gift"); }
            if (now - lastGiftToastAt >= 1200) {
                lastGiftToastAt = now;
                toast(`${giftMeta(giftKey).label} sent to ${to.name}`);
            }
            if (Net.on && to.uid) {
                Net.sendChat(giftKey, { gift: true, to: to.uid, price: 0 }).catch(() => {});
            }
        };
        $("chat-presets").innerHTML = `<div class="chat-preset-row">${PRESETS.map(t => `<button type="button">${esc(t)}</button>`).join("")}</div>`;
        $("chat-presets").onclick = (e: any) => {
            const btn = e.target.closest("button");
            if (!btn) return;
            chat(btn.textContent || "");
        };
        $("chat-text").oninput = () => { $("chat-count").textContent = `${$("chat-text").value.length}/70`; };
        $("chat-form").onsubmit = (e: Event) => {
            e.preventDefault();
            const text = $("chat-text").value.trim();
            if (!text) return;
            chat(text);
            $("chat-text").value = "";
            $("chat-count").textContent = "0/70";
        };

        $("room-ui").addEventListener("click", (e: any) => { if (e.target.closest("[data-shut]")) shut(); });

        Social = {
            use(o: any) { ext = o; unread = 0; paintBadge(); $("chat-list").innerHTML = ""; shut(); },
            release() { if (ext) { ext = null; shut(); hideNote(); } },
            chat: openChat, gift: openGifts, profile: openProfile,
            warn(text: string) {
                addLine(text, "warn");
                if (!chatOpen()) { unread++; paintBadge(); }
            },
            icon: CHAT_ICON,
            badge: () => `<i class="p5-badge${unread ? "" : " hidden"}">${unread}</i>`,
            say
        };
    })();

    /* ---------- back gesture (history + edge swipe + backdrop + Escape) ---------- */
    (() => {
        const open = (id: string) => { const el = $(id); return !!el && !el.classList.contains("hidden"); };

        const SIMPLE_POPUPS = [
            "popup-history-clear",
            "popup-history",
            "popup-share-confirm",
            "popup-share",
            "popup-friend",
            "popup-settings",
            "popup-updates",
            "popup-pass",
            "popup-invite",
            "popup-analytics"
        ];

        function hasOpenLayer() {
            if (open("profile-body") && open("edit-view")) return true;
            if (open("event-body") && (open("tasks-goals-view") || open("tasks-bonus-view"))) return true;
            if (SIMPLE_POPUPS.some(open)) return true;
            if (open("popup-reward") || open("popup-spin") || open("popup-friends")) return true;
            if (document.querySelector("#room-ui .g-end:not(.hidden)")) return true;
            if (open("screen-five") || open("screen-game")) return true;
            if (open("event-body") || open("friends-body") || open("profile-body")) return true;
            return false;
        }

        function stepBack() {
            if (open("profile-body") && open("edit-view")) { editing(false); return true; }
            if (open("event-body") && (open("tasks-goals-view") || open("tasks-bonus-view"))) { showTasksView("hub"); return true; }
            const simple = SIMPLE_POPUPS.find(open);
            if (simple) { show(simple, false); saveView(false); return true; }
            if (open("popup-reward")) { closeRewardPopup(); return true; }
            if (open("popup-spin")) {
                if (spinning) return true;
                if (open("spin-won")) closeSpinWon(); else show("popup-spin", false);
                saveView(false);
                return true;
            }
            if (open("popup-friends")) { stepBackFriends(); return true; }
            const roomPanel = document.querySelector("#room-ui .g-end:not(.hidden)");
            if (roomPanel) { roomPanel.classList.add("hidden"); return true; }
            if (open("screen-five")) {
                const panel = document.querySelector("#screen-five .g-end:not(.hidden)");
                if (open("five-end")) { if ($("five-home")) $("five-home").click(); }
                else if (panel) panel.classList.add("hidden");
                else show("five-quit", true);
                return true;
            }
            if (open("screen-game")) {
                if (open("g-end")) { if ($("g-home")) $("g-home").click(); }
                else show("g-quit", !open("g-quit"));
                return true;
            }
            if (open("event-body") || open("friends-body") || open("profile-body")) { showTab("home"); return true; }
            return false;
        }

        // Safe single-sentinel browser/Android back-button guard (never spams history stack)
        let guardActive = false;
        let syncScheduled = false;
        const safePushGuard = () => {
            if (guardActive) return;
            try {
                history.pushState({ ludoGuard: true }, "");
                guardActive = true;
            } catch { /* ignore in restricted contexts */ }
        };
        const syncGuard = () => {
            if (syncScheduled) return;
            syncScheduled = true;
            requestAnimationFrame(() => {
                syncScheduled = false;
                if (hasOpenLayer()) {
                    safePushGuard();
                }
            });
        };

        try {
            if (history.state && history.state.ludoGuard) guardActive = true;
            else if (hasOpenLayer()) safePushGuard();
        } catch { /* ignore */ }

        window.addEventListener("click", syncGuard, true);
        window.addEventListener("popstate", () => {
            guardActive = false;
            const handled = stepBack();
            if (handled && hasOpenLayer()) {
                safePushGuard();
            } else if (!handled && hasOpenLayer()) {
                safePushGuard();
            }
            // Never call history.back()/history.go() inside the iframe when already at Home root.
        });

        // Global Escape key closes the top-most layer
        window.addEventListener("keydown", (e: KeyboardEvent) => {
            if (e.key === "Escape" && hasOpenLayer()) {
                e.preventDefault();
                stepBack();
            }
        });

        // Tap outside modal card on dimmed backdrop to dismiss popups cleanly
        const BACKDROP_CLOSABLE = new Set([
            "popup-friend",
            "popup-reward",
            "popup-analytics",
            "popup-settings",
            "popup-updates",
            "popup-share-confirm",
            "popup-pass",
            "popup-history-clear",
            "popup-spin",
            "g-quit",
            "five-quit",
            "five-chat",
            "five-gift",
            "five-bot"
        ]);
        document.addEventListener("click", (e: MouseEvent) => {
            const target = e.target as HTMLElement | null;
            if (!target || !target.id || !BACKDROP_CLOSABLE.has(target.id)) return;
            if (target.id === "popup-spin" && spinning) return;
            if (target.id === "popup-reward") { closeRewardPopup(); return; }
            if (target.id === "popup-spin") {
                if (open("spin-won")) closeSpinWon(); else show("popup-spin", false);
                saveView(false);
                return;
            }
            show(target.id, false);
            if (!target.id.startsWith("g-") && !target.id.startsWith("five-")) saveView(false);
        });

        // Smooth in-app left/right edge swipe-back gesture for phones & WebViews
        const pill = document.createElement("div");
        pill.className = "swipe-back-pill";
        pill.setAttribute("aria-hidden", "true");
        pill.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
        document.body.appendChild(pill);

        let swipeActive = false;
        let swipeSide: "left" | "right" = "left";
        let startX = 0;
        let startY = 0;
        let startAt = 0;
        let lastDx = 0;
        const EDGE = 34;
        const THRESH = 52;

        const resetPill = () => {
            swipeActive = false;
            lastDx = 0;
            pill.classList.remove("show", "ready", "right");
            pill.style.transform = "";
            pill.style.top = "";
        };

        window.addEventListener("touchstart", (e: TouchEvent) => {
            if (e.touches.length !== 1 || !hasOpenLayer()) return;
            const t = e.touches[0];
            const el = t.target as HTMLElement | null;
            if (el && el.closest("input, textarea, select, .wheel-box")) return;
            const w = window.innerWidth;
            if (t.clientX <= EDGE) {
                swipeSide = "left";
            } else if (t.clientX >= w - EDGE) {
                swipeSide = "right";
            } else {
                return;
            }
            swipeActive = true;
            startX = t.clientX;
            startY = t.clientY;
            startAt = Date.now();
            lastDx = 0;
            pill.classList.toggle("right", swipeSide === "right");
            pill.style.top = `${Math.max(72, Math.min(window.innerHeight - 72, t.clientY))}px`;
        }, { passive: true });

        window.addEventListener("touchmove", (e: TouchEvent) => {
            if (!swipeActive || e.touches.length !== 1) return;
            const t = e.touches[0];
            const rawDx = t.clientX - startX;
            const dy = t.clientY - startY;
            const inward = swipeSide === "left" ? rawDx : -rawDx;
            if (Math.abs(dy) > Math.max(28, Math.abs(inward) * 1.15)) {
                resetPill();
                return;
            }
            if (inward <= 6) {
                pill.classList.remove("show", "ready");
                lastDx = 0;
                return;
            }
            lastDx = inward;
            const travel = Math.min(72, inward * 0.72);
            const sign = swipeSide === "left" ? 1 : -1;
            pill.classList.add("show");
            pill.classList.toggle("ready", inward >= THRESH);
            pill.style.transform = `translate3d(${sign * travel}px, -50%, 0) scale(${inward >= THRESH ? 1.08 : 0.94})`;
        }, { passive: true });

        window.addEventListener("touchend", () => {
            if (!swipeActive) return;
            const elapsed = Date.now() - startAt;
            const triggered = lastDx >= THRESH && elapsed < 800;
            resetPill();
            if (triggered) {
                stepBack();
                syncGuard();
            }
        }, { passive: true });

        window.addEventListener("touchcancel", resetPill, { passive: true });
    })();

    /* ---------- refresh: restore view ---------- */
    let restored = false;
    let lastSyncedViewJson = "";
    let lastViewPushAt = 0;
    const SCROLLERS = ["html", "#profile-body", "#popup-friends", "#pics", "#gift-grid", "#chat-list"];

    function currentViewKey() {
        return viewKeyFor(me?.name || user?.name || localStorage.getItem(LAST_NAME_KEY) || "player");
    }

    function forgetView() {
        restored = false;
        lastSyncedViewJson = "";
    }

    function pushViewToServer(view: any, useKeepalive = false) {
        if (!user || offlineMode) return;
        const syncPayload = { ...view, savedAt: undefined };
        const diffKey = JSON.stringify(syncPayload);
        if (diffKey === lastSyncedViewJson) return;
        const now = Date.now();
        if (!useKeepalive && now - lastViewPushAt < 2500) return;
        lastSyncedViewJson = diffKey;
        lastViewPushAt = now;
        const body = JSON.stringify(view);
        if (useKeepalive) {
            const headers: Record<string, string> = { "Content-Type": "application/json" };
            if (sessionToken) headers["Authorization"] = `Bearer ${sessionToken}`;
            fetch("/api/view", {
                method: "POST",
                keepalive: true,
                credentials: "include",
                headers,
                body
            }).catch(() => {});
            return;
        }
        apiFetch("/api/view", {
            method: "PUT",
            body
        }).catch(() => {});
    }

    let lastLocalViewJson = "";
    let saveViewTimer: any = null;
    function flushSaveView(useKeepalive = false) {
        if (!restored || !user) return;
        const open = (id: string) => { const el = $(id); return !!el && !el.classList.contains("hidden"); };
        const core = {
            uid: user.uid,
            tab: open("event-body") ? "event" : open("friends-body") ? "friends" : open("profile-body") ? "profile" : "home",
            popups: ["popup-friend", "popup-settings", "popup-updates", "popup-pass", "popup-invite", "popup-share", "popup-analytics", "popup-spin", "popup-friends", "popup-history"].filter(open),
            edit: open("edit-view") ? { draft, name: $("edit-name").value } : null,
            friendCode: $("soc-id").value,
            passPlayers,
            passTarget,
            won: open("spin-won") ? { amount: $("won-amount").textContent, type: $("won-label") && ($("won-label").textContent === "DIAMONDS" || $("won-label").textContent === "GEMS") ? "gems" : "coins" } : null,
            fr: Object.assign({}, fr, {
                step: Net.on || $("popup-friends").dataset.step === "room" ? "players" : $("popup-friends").dataset.step,
                tab: open("fr-join") ? "join" : "create",
                info: $("fr-info").textContent,
                joinCode: (open("popup-friends") && open("fr-join") && !Net.on) ? $("fr-code-in").value : ""
            }),
            square: GAMES.square.save(),
            five: GAMES.five.save(),
            scroll: SCROLLERS.map(q => { const el = document.querySelector(q); return el ? el.scrollTop : 0; })
        };
        const diffKey = JSON.stringify(core);
        if (!useKeepalive && diffKey === lastLocalViewJson) return;
        lastLocalViewJson = diffKey;
        const view = { ...core, savedAt: Date.now() };
        try { localStorage.setItem(currentViewKey(), JSON.stringify(view)); } catch (e) { console.warn("[view]", e); }
        pushViewToServer(view, useKeepalive);
    }
    function saveView(useKeepalive = false) {
        if (!restored || !user) return;
        if (useKeepalive) {
            if (saveViewTimer) { clearTimeout(saveViewTimer); saveViewTimer = null; }
            flushSaveView(true);
            return;
        }
        if (saveViewTimer) clearTimeout(saveViewTimer);
        saveViewTimer = setTimeout(() => {
            saveViewTimer = null;
            flushSaveView(false);
        }, 350);
    }

    function restoreRoom(d: any) {
        if (!d) return;
        Object.assign(fr, {
            mode: d.mode,
            rule: d.rule === "team" || d.rule === "kill" ? d.rule : "normal",
            entry: d.entry,
            color: typeof d.color === "number" ? d.color : savedPrefColor,
            code: d.code
        });
        if (d.voice !== fr.voice) $("fr-voice").click();
        frTab(d.tab);
        frPaint();
        $("fr-code-in").value = (d.tab === "join" && d.step === "players" && typeof d.joinCode === "string") ? d.joinCode : "";
        if (d.step) frStep(d.step);
    }

    function restoreView(serverActiveRoom?: any, serverSavedView?: any, allowAnyUid = false) {
        if (restored) return;
        restored = true;
        try {
            const roomRestorable = Boolean(
                serverActiveRoom &&
                !serverActiveRoom.closed &&
                (!Array.isArray(serverActiveRoom.gone) || !serverActiveRoom.gone.includes(user.uid))
            );
            if (roomRestorable) {
                Net.rejoin(serverActiveRoom);
            }
            let localView: any = null;
            try {
                const raw = localStorage.getItem(currentViewKey());
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (parsed && (allowAnyUid || parsed.uid === user.uid)) {
                        localView = { ...parsed, uid: user.uid };
                    }
                }
            } catch { /* ignore */ }
            const remoteView = serverSavedView && serverSavedView.uid === user.uid ? serverSavedView : null;
            const v = !localView ? remoteView
                : !remoteView ? localView
                : (Number(remoteView.savedAt) || 0) > (Number(localView.savedAt) || 0) ? remoteView : localView;
            if (!v) return;
            lastSyncedViewJson = JSON.stringify({ ...v, savedAt: undefined });
            if (roomRestorable) return;
            if (v.tab) showTab(v.tab);
            if (v.passTarget === "dev" || v.passTarget === "pass") passTarget = v.passTarget;
            if (typeof v.passPlayers === "number") {
                passPlayers = v.passPlayers;
                paintPass();
            }
            restoreRoom(v.fr);
            if (v.square) GAMES.square.load(v.square);
            if (v.five) GAMES.five.load(v.five);
            if (Array.isArray(v.popups)) {
                v.popups.forEach((id: string) => {
                    if (!$(id)) return;
                    if (id === "popup-spin") {
                        if (v.won) show("popup-spin", true);
                        else openSpin(true);
                        return;
                    }
                    if (id === "popup-analytics") paintAnalytics();
                    else if (id === "popup-history") paintHistory();
                    show(id, true);
                });
            }
            if (v.won) {
                if (typeof v.won === "object") showWonBanner(v.won.amount, v.won.type);
                else showWonBanner(v.won, "coins");
                show("popup-spin", true);
                show("spin-wheel-view", false);
                show("spin-won", true);
            }
            if (typeof v.friendCode === "string") $("soc-id").value = v.friendCode;
            if (v.edit) {
                showTab("profile");
                openEdit();
                draft = pictureUrl(v.edit.draft || "");
                $("edit-name").value = v.edit.name;
                paintPicker();
            }
            SCROLLERS.forEach((q, i) => { const el = document.querySelector(q); if (el && Array.isArray(v.scroll) && typeof v.scroll[i] === "number") el.scrollTop = v.scroll[i]; });
        } catch (e) { console.warn("[view]", e); }
    }

    window.addEventListener("pagehide", () => { writeLocalSave(true); saveView(true); });
    window.addEventListener("beforeunload", () => { writeLocalSave(true); saveView(true); });
    setInterval(() => { if (!document.hidden) { writeLocalSave(false); saveView(false); } }, 15000);
    document.addEventListener("visibilitychange", () => { if (document.hidden) { writeLocalSave(true); saveView(true); } });

    /* ---------- network meter ---------- */
    (() => {
        const root = document.documentElement, samples: number[] = [];
        const byPing = (ms: number) => ms < 150 ? 5 : ms < 300 ? 4 : ms < 500 ? 3 : ms < 900 ? 2 : 1;
        const bySpeed = (mbps: number) => mbps >= 5 ? 5 : mbps >= 2 ? 4 : mbps >= 1 ? 3 : mbps >= .4 ? 2 : 1;

        function paint() {
            let n = 5;
            if (!navigator.onLine) n = 1;
            else {
                if (samples.length) n = byPing(samples.reduce((a, b) => a + b, 0) / samples.length);
                const c = (navigator as any).connection;
                if (c) {
                    if (c.downlink) n = Math.min(n, bySpeed(c.downlink));
                    if (c.rtt) n = Math.min(n, byPing(c.rtt));
                }
            }
            root.dataset.net = String(n);
        }

        async function ping() {
            if (document.hidden || location.protocol === "file:" || !navigator.onLine) { paint(); return; }
            const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 4000), t0 = performance.now();
            let ms = 4000;
            try {
                await fetch(`/icon.svg?ping=${Date.now()}`, { method: "HEAD", cache: "no-store", signal: ctl.signal });
                ms = performance.now() - t0;
            } catch (e) { /* timed out or failed */ }
            clearTimeout(timer);
            samples.push(ms);
            if (samples.length > 3) samples.shift();
            paint();
        }

        window.addEventListener("online", ping);
        window.addEventListener("offline", paint);
        const conn = (navigator as any).connection;
        if (conn) conn.addEventListener("change", paint);
        ping();
        setInterval(ping, 8000);
    })();
}
