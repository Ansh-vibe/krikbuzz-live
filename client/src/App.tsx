import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';

/* ------------------------------------------------------------------ types */

type Bucket = '0-5' | '6-10' | '11+';
type Tab = 'live' | 'feed' | 'predict' | 'chat' | 'ask';
type ConnState = 'connecting' | 'live' | 'reconnecting' | 'offline';

interface Ball {
  seq: number;
  cycle: number;
  innings: number;
  over: number;
  ballInOver: number;
  isLegal: boolean;
  batter: string;
  bowler: string;
  batterRuns: number;
  extraRuns: number;
  extraType: string | null;
  totalRuns: number;
  isWicket: boolean;
  wicketType: string | null;
  commentary: string | null;
  commentarySource: string | null;
  createdAt: string;
  scoreboard?: Scoreboard;
}

interface Scoreboard {
  cycle: number;
  innings: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  target: number | null;
  requiredRunRate: number | null;
  battingTeam: string;
  bowlingTeam: string;
  currentOver: number;
  thisOver: Ball[];
  predictionTarget: { innings: number; over: number } | null;
  innings1: { runs: number; wickets: number; overs: string } | null;
}

interface Snapshot {
  id: string;
  name: string;
  homeTeam: string;
  awayTeam: string;
  status: string;
  cycle: number;
  innings: number;
  target: number | null;
  lastSeq: number;
  scoreboard: Scoreboard;
  recentBalls: Ball[];
}

interface ChatMessage {
  id: string | number;
  text: string;
  createdAt: string;
  user: { name: string };
}

interface Prediction {
  id: string | number;
  cycle?: number;
  innings: number;
  over: number;
  bucket: Bucket;
  awardedPoints: number | null;
  status: string;
}

interface LeaderboardEntry {
  rank: number;
  userId: string | number;
  name: string;
  points: number;
  predictions: number;
  correct: number;
}

interface User {
  id: string | number;
  email: string;
  name: string;
  role: string;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}

/* ---------------------------------------------------------------- helpers */

const TOKEN_KEY = 'krikbuzz_token';
const USER_KEY = 'krikbuzz_user';
const SNAPSHOT_KEY = 'krikbuzz_last_snapshot';
const BUCKETS: { value: Bucket; label: string; hint: string }[] = [
  { value: '0-5', label: '0–5 runs', hint: 'Tight over' },
  { value: '6-10', label: '6–10 runs', hint: 'Steady over' },
  { value: '11+', label: '11+ runs', hint: 'Big over' },
];
const SAMPLE_QUESTIONS = [
  'Who is on top right now?',
  'What is the required run rate?',
  'Summarise the last over',
  'How many wickets have fallen?',
];

async function api<T>(path: string, init?: RequestInit, token?: string | null): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(path, { ...init, headers: { ...headers, ...(init?.headers ?? {}) } });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) {
    const msg =
      body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
        ? body.error
        : `Request failed (${res.status})`;
    const err = new Error(msg) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return body as T;
}

function fmtRate(n: number | null | undefined): string {
  return n === null || n === undefined || Number.isNaN(n) ? '—' : n.toFixed(2);
}

function ballLabel(b: Ball): string {
  if (b.isWicket) return 'W';
  if (b.extraType === 'wide') return b.totalRuns > 1 ? `${b.totalRuns}wd` : 'wd';
  if (b.extraType === 'no-ball') return b.batterRuns > 0 ? `${b.batterRuns}nb` : 'nb';
  if (b.extraType === 'bye' || b.extraType === 'leg-bye') return `${b.totalRuns}${b.extraType === 'bye' ? 'b' : 'lb'}`;
  if (b.totalRuns === 0) return '•';
  return String(b.totalRuns);
}

function ballClass(b: Ball): string {
  if (b.isWicket) return 'chip chip-wicket';
  if (b.batterRuns === 6) return 'chip chip-six';
  if (b.batterRuns === 4) return 'chip chip-four';
  if (b.extraType) return 'chip chip-extra';
  if (b.totalRuns === 0) return 'chip chip-dot';
  return 'chip';
}

function ballSummary(b: Ball): string {
  if (b.isWicket) return b.wicketType ? `WICKET — ${b.wicketType}` : 'WICKET';
  if (b.batterRuns === 6) return 'SIX';
  if (b.batterRuns === 4) return 'FOUR';
  if (b.extraType) return `${b.extraType} · ${b.totalRuns} run${b.totalRuns === 1 ? '' : 's'}`;
  if (b.totalRuns === 0) return 'Dot ball';
  return `${b.totalRuns} run${b.totalRuns === 1 ? '' : 's'}`;
}

function timeLabel(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function loadStoredUser(): User | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as User) : null;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------- app */

export default function App() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [balls, setBalls] = useState<Ball[]>([]);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [myPredictions, setMyPredictions] = useState<Prediction[]>([]);
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(TOKEN_KEY));
  const [user, setUser] = useState<User | null>(loadStoredUser);
  const [conn, setConn] = useState<ConnState>('connecting');
  const [tab, setTab] = useState<Tab>('live');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [offlineCached, setOfflineCached] = useState(false);
  const [announcement, setAnnouncement] = useState('');

  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [authName, setAuthName] = useState('');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [bucket, setBucket] = useState<Bucket | null>(null);
  const [predictBusy, setPredictBusy] = useState(false);
  const [predictMsg, setPredictMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [chatText, setChatText] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [chatMsg, setChatMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<string | null>(null);
  const [askBusy, setAskBusy] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);

  const tokenRef = useRef(token);
  tokenRef.current = token;
  const cycleRef = useRef<number | null>(null);
  const seenSeqRef = useRef<Set<number>>(new Set());
  const lastContiguousRef = useRef(0);
  const announceTimerRef = useRef<number | null>(null);
  const lastAnnounceRef = useRef(0);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  const speechCtor = useMemo(() => {
    const w = window as unknown as Record<string, unknown>;
    const ctor = (w.SpeechRecognition ?? w.webkitSpeechRecognition) as
      | (new () => SpeechRecognitionLike)
      | undefined;
    return ctor ?? null;
  }, []);

  /* ---------------------------------------------------------- announcements */

  const announce = useCallback((text: string) => {
    const now = Date.now();
    const wait = Math.max(0, 4000 - (now - lastAnnounceRef.current));
    if (announceTimerRef.current) window.clearTimeout(announceTimerRef.current);
    announceTimerRef.current = window.setTimeout(() => {
      lastAnnounceRef.current = Date.now();
      setAnnouncement(text);
    }, wait);
  }, []);

  /* -------------------------------------------------------------- data load */

  const fetchLeaderboard = useCallback(async () => {
    try {
      const data = await api<{ leaderboard: LeaderboardEntry[] }>('/api/matches/demo/leaderboard');
      setLeaderboard(data.leaderboard ?? []);
    } catch {
      /* keep last known leaderboard */
    }
  }, []);

  const fetchMyPredictions = useCallback(async () => {
    if (!tokenRef.current) {
      setMyPredictions([]);
      return;
    }
    try {
      const data = await api<{ predictions: Prediction[] }>(
        '/api/matches/demo/predictions/me',
        undefined,
        tokenRef.current,
      );
      setMyPredictions(data.predictions ?? []);
    } catch {
      /* keep last known predictions */
    }
  }, []);

  const applySnapshot = useCallback(
    (snap: Snapshot, opts?: { fromCache?: boolean }) => {
      const newCycle = snap.scoreboard?.cycle ?? snap.cycle;
      const cycleChanged = cycleRef.current !== null && newCycle !== cycleRef.current;
      cycleRef.current = newCycle;
      setSnapshot(snap);
      setBalls((prev) => {
        const base = cycleChanged ? prev.filter((b) => b.cycle === newCycle) : prev;
        const bySeq = new Map<number, Ball>();
        for (const b of base) bySeq.set(b.seq, b);
        for (const b of snap.recentBalls ?? []) {
          if (b.cycle === newCycle) bySeq.set(b.seq, { ...bySeq.get(b.seq), ...b });
        }
        return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
      });
      for (const b of snap.recentBalls ?? []) seenSeqRef.current.add(b.seq);
      if (snap.lastSeq > lastContiguousRef.current) {
        // The snapshot is authoritative up to lastSeq.
        lastContiguousRef.current = snap.lastSeq;
      }
      if (!opts?.fromCache) setOfflineCached(false);
    },
    [],
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const snap = await api<Snapshot>('/api/matches/demo');
      applySnapshot(snap);
    } catch {
      let restored = false;
      try {
        const raw = localStorage.getItem(SNAPSHOT_KEY);
        if (raw) {
          applySnapshot(JSON.parse(raw) as Snapshot, { fromCache: true });
          setOfflineCached(true);
          restored = true;
        }
      } catch {
        /* ignore corrupt cache */
      }
      if (!restored) setLoadError('Could not load the live match. Check your connection and retry.');
    }
    try {
      const data = await api<{ messages: ChatMessage[] }>('/api/matches/demo/chat');
      setChat(data.messages ?? []);
    } catch {
      /* chat history is best-effort on first load */
    }
    void fetchLeaderboard();
    void fetchMyPredictions();
    setLoading(false);
  }, [applySnapshot, fetchLeaderboard, fetchMyPredictions]);

  useEffect(() => {
    void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Persist last scorecard for offline viewing. */
  useEffect(() => {
    if (!snapshot || offlineCached) return;
    try {
      localStorage.setItem(
        SNAPSHOT_KEY,
        JSON.stringify({ ...snapshot, recentBalls: balls.slice(-30) }),
      );
    } catch {
      /* storage full / unavailable */
    }
  }, [snapshot, balls, offlineCached]);

  /* Validate stored session once. */
  useEffect(() => {
    if (!token) return;
    api<{ user: User }>('/api/auth/me', undefined, token)
      .then((data) => {
        if (data.user) {
          setUser(data.user);
          localStorage.setItem(USER_KEY, JSON.stringify(data.user));
        }
      })
      .catch((err: Error & { status?: number }) => {
        if (err.status === 401 || err.status === 403) {
          setToken(null);
          setUser(null);
          localStorage.removeItem(TOKEN_KEY);
          localStorage.removeItem(USER_KEY);
        }
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* --------------------------------------------------------------- websocket */

  useEffect(() => {
    let closed = false;
    let ws: WebSocket | null = null;
    let retryTimer: number | null = null;
    let attempt = 0;

    const handleBall = (ball: Ball) => {
      const sb = ball.scoreboard;
      const newCycle = sb?.cycle ?? ball.cycle;
      const cycleChanged = cycleRef.current !== null && newCycle !== cycleRef.current;
      if (cycleChanged) {
        cycleRef.current = newCycle;
        seenSeqRef.current = new Set([...seenSeqRef.current].filter((s) => s >= ball.seq));
        setPredictMsg(null);
        setBucket(null);
        void fetchMyPredictions();
        void fetchLeaderboard();
      } else if (cycleRef.current === null) {
        cycleRef.current = newCycle;
      }

      const isNew = !seenSeqRef.current.has(ball.seq);
      seenSeqRef.current.add(ball.seq);
      while (seenSeqRef.current.has(lastContiguousRef.current + 1)) {
        lastContiguousRef.current += 1;
      }

      setBalls((prev) => {
        const base = cycleChanged ? prev.filter((b) => b.cycle === newCycle) : prev;
        const bySeq = new Map<number, Ball>();
        for (const b of base) bySeq.set(b.seq, b);
        const { scoreboard: _sb, ...clean } = ball;
        bySeq.set(ball.seq, { ...bySeq.get(ball.seq), ...clean });
        return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
      });

      if (sb) {
        setSnapshot((prev) =>
          prev
            ? {
                ...prev,
                cycle: sb.cycle,
                innings: sb.innings,
                target: sb.target,
                lastSeq: Math.max(prev.lastSeq, ball.seq),
                scoreboard: { ...prev.scoreboard, ...sb },
              }
            : prev,
        );
        if (isNew) {
          announce(
            `${sb.battingTeam} ${sb.runs} for ${sb.wickets}, ${sb.overs} overs. ${ballSummary(ball)}.`,
          );
        }
      }
    };

    const connect = () => {
      if (closed) return;
      setConn(attempt === 0 ? 'connecting' : 'reconnecting');
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws?matchId=demo&since=${lastContiguousRef.current}`;
      ws = new WebSocket(url);

      ws.onopen = () => {
        attempt = 0;
        setConn('live');
        setOfflineCached(false);
      };

      ws.onmessage = (event) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        switch (msg.type) {
          case 'ball':
            handleBall(msg as unknown as Ball);
            break;
          case 'snapshot':
            if (msg.snapshot) applySnapshot(msg.snapshot as Snapshot);
            break;
          case 'commentary': {
            const seq = msg.seq as number;
            setBalls((prev) =>
              prev.map((b) =>
                b.seq === seq
                  ? {
                      ...b,
                      commentary: (msg.commentary as string | null) ?? b.commentary,
                      commentarySource:
                        (msg.commentarySource as string | null) ?? b.commentarySource,
                    }
                  : b,
              ),
            );
            break;
          }
          case 'chat': {
            const message = msg.message as ChatMessage | undefined;
            if (message) {
              setChat((prev) =>
                prev.some((m) => String(m.id) === String(message.id)) ? prev : [...prev, message],
              );
            }
            break;
          }
          case 'leaderboard':
            void fetchLeaderboard();
            void fetchMyPredictions();
            break;
          default:
            break;
        }
      };

      ws.onclose = () => {
        if (closed) return;
        setConn(navigator.onLine ? 'reconnecting' : 'offline');
        const delay = Math.min(1000 * 2 ** attempt, 15000) + Math.random() * 500;
        attempt += 1;
        retryTimer = window.setTimeout(connect, delay);
      };

      ws.onerror = () => {
        try {
          ws?.close();
        } catch {
          /* already closed */
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      try {
        ws?.close();
      } catch {
        /* already closed */
      }
    };
  }, [announce, applySnapshot, fetchLeaderboard, fetchMyPredictions]);

  /* Keep chat pinned to the latest message. */
  useEffect(() => {
    const el = chatScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chat, tab]);

  /* ------------------------------------------------------------------- auth */

  const openAuth = (mode: 'login' | 'signup') => {
    setAuthMode(mode);
    setAuthError(null);
    setAuthOpen(true);
  };

  const submitAuth = async (e: FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    try {
      const path = authMode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
      const payload =
        authMode === 'signup'
          ? { email: authEmail.trim(), password: authPassword, name: authName.trim() }
          : { email: authEmail.trim(), password: authPassword };
      const data = await api<{ token: string; user: User }>(path, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setToken(data.token);
      tokenRef.current = data.token;
      setUser(data.user);
      localStorage.setItem(TOKEN_KEY, data.token);
      localStorage.setItem(USER_KEY, JSON.stringify(data.user));
      setAuthOpen(false);
      setAuthPassword('');
      void fetchMyPredictions();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Something went wrong. Try again.');
    } finally {
      setAuthBusy(false);
    }
  };

  const logout = () => {
    setToken(null);
    tokenRef.current = null;
    setUser(null);
    setMyPredictions([]);
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  };

  const fillDemo = () => {
    setAuthMode('login');
    setAuthEmail('fan@krikbuzz.live');
    setAuthPassword('Fan@12345');
    setAuthError(null);
  };

  /* ------------------------------------------------------------- predictions */

  const sb = snapshot?.scoreboard ?? null;
  const predictionTarget = sb?.predictionTarget ?? null;
  const existingPrediction = useMemo(() => {
    if (!predictionTarget || !snapshot) return null;
    return (
      myPredictions.find(
        (p) =>
          p.innings === predictionTarget.innings &&
          p.over === predictionTarget.over &&
          (p.cycle === undefined || p.cycle === snapshot.cycle),
      ) ?? null
    );
  }, [myPredictions, predictionTarget, snapshot]);
  const myPoints = useMemo(
    () => myPredictions.reduce((sum, p) => sum + (p.awardedPoints ?? 0), 0),
    [myPredictions],
  );

  const submitPrediction = async () => {
    if (!predictionTarget || !bucket) return;
    if (!token) {
      openAuth('login');
      return;
    }
    setPredictBusy(true);
    setPredictMsg(null);
    try {
      await api(
        '/api/matches/demo/predictions',
        {
          method: 'POST',
          body: JSON.stringify({
            innings: predictionTarget.innings,
            over: predictionTarget.over,
            bucket,
          }),
        },
        token,
      );
      setPredictMsg({ kind: 'ok', text: 'Prediction locked in. Good luck!' });
      await fetchMyPredictions();
      void fetchLeaderboard();
    } catch (err) {
      const status = (err as Error & { status?: number }).status;
      if (status === 401 || status === 403) {
        logout();
        openAuth('login');
        setPredictMsg({ kind: 'err', text: 'Your session expired — log in again to predict.' });
      } else {
        setPredictMsg({
          kind: 'err',
          text: err instanceof Error ? err.message : 'Could not save your prediction.',
        });
        void fetchMyPredictions();
      }
    } finally {
      setPredictBusy(false);
    }
  };

  /* -------------------------------------------------------------------- chat */

  const submitChat = async (e: FormEvent) => {
    e.preventDefault();
    const text = chatText.trim();
    if (!text) return;
    if (!token) {
      openAuth('login');
      return;
    }
    setChatBusy(true);
    setChatMsg(null);
    try {
      const data = await api<{ message: ChatMessage }>(
        '/api/matches/demo/chat',
        { method: 'POST', body: JSON.stringify({ text }) },
        token,
      );
      if (data.message) {
        setChat((prev) =>
          prev.some((m) => String(m.id) === String(data.message.id))
            ? prev
            : [...prev, data.message],
        );
      }
      setChatText('');
    } catch (err) {
      const status = (err as Error & { status?: number }).status;
      const serverMsg = err instanceof Error ? err.message : '';
      if (status === 429) {
        setChatMsg({ kind: 'err', text: serverMsg || 'Slow down — you are sending messages too fast. Wait a few seconds.' });
      } else if (status === 422) {
        setChatMsg({ kind: 'err', text: serverMsg || 'That message was blocked by moderation. Please rephrase it.' });
      } else if (status === 401 || status === 403) {
        logout();
        openAuth('login');
        setChatMsg({ kind: 'err', text: 'Your session expired — log in again to chat.' });
      } else {
        setChatMsg({ kind: 'err', text: serverMsg || 'Message failed to send. Try again.' });
      }
    } finally {
      setChatBusy(false);
    }
  };

  /* --------------------------------------------------------------------- ask */

  const askQuestion = async (raw: string) => {
    const q = raw.trim();
    if (!q || askBusy) return;
    setQuestion(q);
    setAskBusy(true);
    setAskError(null);
    try {
      const data = await api<{ answer: string }>('/api/matches/demo/ask', {
        method: 'POST',
        body: JSON.stringify({ question: q }),
      });
      setAnswer(data.answer);
    } catch (err) {
      setAskError(err instanceof Error ? err.message : 'Could not get an answer. Try again.');
    } finally {
      setAskBusy(false);
    }
  };

  const startListening = () => {
    if (!speechCtor || listening) return;
    try {
      const rec = new speechCtor();
      rec.lang = 'en-IN';
      rec.interimResults = false;
      rec.onresult = (e) => {
        const transcript = e.results[0]?.[0]?.transcript ?? '';
        if (transcript) void askQuestion(transcript);
      };
      rec.onend = () => setListening(false);
      rec.onerror = () => setListening(false);
      setListening(true);
      rec.start();
    } catch {
      setListening(false);
    }
  };

  /* ------------------------------------------------------------------ render */

  const feed = useMemo(() => [...balls].sort((a, b) => b.seq - a.seq), [balls]);
  const connLabel =
    conn === 'live'
      ? 'Live'
      : conn === 'connecting'
        ? 'Connecting…'
        : conn === 'reconnecting'
          ? 'Reconnecting…'
          : 'Offline';
  const tabs: { id: Tab; label: string }[] = [
    { id: 'live', label: 'Live' },
    { id: 'feed', label: 'Feed' },
    { id: 'predict', label: 'Predict' },
    { id: 'chat', label: 'Chat' },
    { id: 'ask', label: 'Ask' },
  ];
  const runsNeeded =
    sb && sb.target !== null ? Math.max(0, sb.target - sb.runs) : null;

  return (
    <div className="app">
      <div className="visually-hidden" aria-live="polite" role="status">
        {announcement}
      </div>

      <header className="topbar">
        <div className="brand">
          <img src="/icon.svg" alt="" width="34" height="34" />
          <div>
            <p className="brand-name">
              KRIKBUZZ <span>LIVE</span>
            </p>
            <p className="brand-sub">Live cricket match centre</p>
          </div>
        </div>
        <div className="topbar-actions">
          <span className={`conn conn-${conn}`} role="status" aria-label={`Connection: ${connLabel}`}>
            <span className="conn-dot" aria-hidden="true" />
            {connLabel}
          </span>
          {user ? (
            <>
              <span className="user-chip" title={user.email}>{user.name}</span>
              <button type="button" className="btn btn-ghost" onClick={logout}>
                Log out
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-ghost" onClick={() => openAuth('login')}>
                Log in
              </button>
              <button type="button" className="btn btn-primary" onClick={() => openAuth('signup')}>
                Sign up
              </button>
            </>
          )}
        </div>
      </header>

      {sb && (
        <div className="score-strip" aria-label="Current score summary">
          <span className="live-badge">LIVE</span>
          <strong>{sb.battingTeam}</strong>
          <span className="strip-score">
            {sb.runs}/{sb.wickets}
          </span>
          <span className="strip-meta">
            ({sb.overs} ov) · CRR {fmtRate(sb.runRate)}
            {sb.target !== null && <> · Target {sb.target}</>}
          </span>
        </div>
      )}

      {offlineCached && (
        <p className="banner banner-warn" role="status">
          You appear to be offline — showing the last saved scorecard. Live updates will resume
          automatically when you reconnect.
        </p>
      )}

      <main className="layout" data-tab={tab}>
        {loading && !snapshot && (
          <section className="card state-card" aria-busy="true">
            <div className="skeleton skeleton-title" />
            <div className="skeleton skeleton-score" />
            <div className="skeleton skeleton-line" />
            <p className="muted">Loading the live match…</p>
          </section>
        )}

        {!loading && loadError && !snapshot && (
          <section className="card state-card">
            <h1>Match unavailable</h1>
            <p className="muted">{loadError}</p>
            <button type="button" className="btn btn-primary" onClick={() => void loadAll()}>
              Retry
            </button>
          </section>
        )}

        {snapshot && sb && (
          <>
            {/* ---------------------------------------------------- live / score */}
            <section className="card panel panel-live score-card" aria-label="Live scoreboard">
              <div className="score-head">
                <div>
                  <h1>{snapshot.name}</h1>
                  <p className="muted">
                    {snapshot.homeTeam} vs {snapshot.awayTeam} · Innings {sb.innings}
                  </p>
                </div>
                <span className="live-badge live-badge-lg">
                  <span className="conn-dot" aria-hidden="true" /> LIVE
                </span>
              </div>

              <p className="batting-label">{sb.battingTeam} batting</p>
              <p className="big-score">
                {sb.runs}
                <span className="big-score-wkts">/{sb.wickets}</span>
                <span className="big-score-overs">({sb.overs} overs)</span>
              </p>
              <p className="muted">vs {sb.bowlingTeam} bowling</p>

              <dl className="stat-grid">
                <div>
                  <dt>Current run rate</dt>
                  <dd>{fmtRate(sb.runRate)}</dd>
                </div>
                {sb.target !== null && (
                  <>
                    <div>
                      <dt>Target</dt>
                      <dd>{sb.target}</dd>
                    </div>
                    <div>
                      <dt>Required run rate</dt>
                      <dd>{fmtRate(sb.requiredRunRate)}</dd>
                    </div>
                    <div>
                      <dt>Runs needed</dt>
                      <dd>{runsNeeded}</dd>
                    </div>
                  </>
                )}
                <div>
                  <dt>Status</dt>
                  <dd className="stat-status">{snapshot.status}</dd>
                </div>
              </dl>

              {sb.innings1 && (
                <p className="innings1">
                  1st innings: <strong>
                    {sb.innings1.runs}/{sb.innings1.wickets}
                  </strong>{' '}
                  ({sb.innings1.overs} overs)
                </p>
              )}

              <div className="this-over">
                <h2>This over</h2>
                {(sb.thisOver ?? []).length > 0 ? (
                  <ul className="chip-row" aria-label="Balls in the current over">
                    {(sb.thisOver ?? []).map((b) => (
                      <li key={b.seq} className={ballClass(b)} title={ballSummary(b)}>
                        {ballLabel(b)}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">New over about to start…</p>
                )}
              </div>
            </section>

            {/* ------------------------------------------------------------ feed */}
            <section className="card panel panel-feed" aria-label="Ball by ball feed">
              <div className="panel-head">
                <h2>Ball by ball</h2>
                <span className="muted">{feed.length} balls</span>
              </div>
              {feed.length === 0 ? (
                <p className="empty">No balls yet — the first delivery will appear here live.</p>
              ) : (
                <ol className="feed-list">
                  {feed.map((b) => (
                    <li key={b.seq} className={b.isWicket ? 'feed-item feed-wicket' : 'feed-item'}>
                      <span className={ballClass(b)} aria-hidden="true">
                        {ballLabel(b)}
                      </span>
                      <div className="feed-body">
                        <p className="feed-meta">
                          <strong>
                            Over {b.over} · ball {b.ballInOver}
                          </strong>{' '}
                          {b.bowler} to {b.batter} · {ballSummary(b)}
                          {b.createdAt && <span className="muted"> · {timeLabel(b.createdAt)}</span>}
                        </p>
                        {b.commentary ? (
                          <p className="feed-commentary">{b.commentary}</p>
                        ) : (
                          <p className="feed-pending">Commentary incoming…</p>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </section>

            <div className="side-stack">
              {/* ------------------------------------------------------ predict */}
              <section className="card panel panel-predict" aria-label="Predict the over">
                <div className="panel-head">
                  <h2>Predict the over</h2>
                  {user && <span className="points-pill">{myPoints} pts</span>}
                </div>
                {predictionTarget ? (
                  <>
                    <p className="muted">
                      How many runs in innings {predictionTarget.innings}, over{' '}
                      {predictionTarget.over}?
                    </p>
                    {existingPrediction ? (
                      <div className="locked-box" role="status">
                        <p>
                          <strong>
                            {existingPrediction.status.toLowerCase().includes('settled') ||
                            existingPrediction.awardedPoints !== null
                              ? 'Settled'
                              : 'Locked in'}
                            :
                          </strong>{' '}
                          {existingPrediction.bucket} runs
                          {existingPrediction.awardedPoints !== null && (
                            <> · +{existingPrediction.awardedPoints} points</>
                          )}
                        </p>
                        <p className="muted">
                          Status: {existingPrediction.status}. Watch the over unfold live.
                        </p>
                      </div>
                    ) : (
                      <>
                        <div className="bucket-row" role="group" aria-label="Choose a runs bucket">
                          {BUCKETS.map((b) => (
                            <button
                              key={b.value}
                              type="button"
                              className={bucket === b.value ? 'bucket bucket-on' : 'bucket'}
                              aria-pressed={bucket === b.value}
                              onClick={() => setBucket(b.value)}
                            >
                              <strong>{b.label}</strong>
                              <span>{b.hint}</span>
                            </button>
                          ))}
                        </div>
                        {user ? (
                          <button
                            type="button"
                            className="btn btn-primary btn-block"
                            disabled={!bucket || predictBusy}
                            onClick={() => void submitPrediction()}
                          >
                            {predictBusy ? 'Locking in…' : bucket ? `Lock in ${bucket} runs` : 'Pick a bucket first'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-primary btn-block"
                            onClick={() => openAuth('login')}
                          >
                            Log in to predict
                          </button>
                        )}
                      </>
                    )}
                    {predictMsg && (
                      <p className={predictMsg.kind === 'ok' ? 'msg msg-ok' : 'msg msg-err'} role="status">
                        {predictMsg.text}
                      </p>
                    )}
                  </>
                ) : (
                  <p className="empty">
                    No prediction open right now — the next over to call will appear here.
                  </p>
                )}

                {user && (
                  <div className="my-predictions">
                    <h3>My predictions</h3>
                    {myPredictions.length === 0 ? (
                      <p className="muted">No predictions yet. Call the next over!</p>
                    ) : (
                      <ul className="pred-list">
                        {[...myPredictions].reverse().slice(0, 8).map((p) => (
                          <li key={String(p.id)}>
                            <span>
                              Inn {p.innings} · Over {p.over} · <strong>{p.bucket}</strong>
                            </span>
                            <span className="muted">
                              {p.status}
                              {p.awardedPoints !== null && <> · +{p.awardedPoints} pts</>}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </section>

              {/* -------------------------------------------------- leaderboard */}
              <section className="card panel panel-leaderboard" aria-label="Leaderboard">
                <div className="panel-head">
                  <h2>Leaderboard</h2>
                </div>
                {leaderboard.length === 0 ? (
                  <p className="empty">No predictions scored yet — be the first on the board.</p>
                ) : (
                  <ol className="board-list">
                    {leaderboard.map((e) => (
                      <li
                        key={String(e.userId)}
                        className={user && String(e.userId) === String(user.id) ? 'board-row board-me' : 'board-row'}
                      >
                        <span className="board-rank">{e.rank}</span>
                        <span className="board-name">{e.name}</span>
                        <span className="muted">
                          {e.correct}/{e.predictions} correct
                        </span>
                        <strong>{e.points} pts</strong>
                      </li>
                    ))}
                  </ol>
                )}
              </section>

              {/* --------------------------------------------------------- chat */}
              <section className="card panel panel-chat" aria-label="Fan chat">
                <div className="panel-head">
                  <h2>Fan chat</h2>
                  <span className="muted">{chat.length} messages</span>
                </div>
                <div className="chat-scroll" ref={chatScrollRef} tabIndex={0} aria-label="Chat messages">
                  {chat.length === 0 ? (
                    <p className="empty">No messages yet — start the conversation.</p>
                  ) : (
                    <ul className="chat-list">
                      {chat.map((m) => (
                        <li key={String(m.id)} className="chat-item">
                          <p className="chat-meta">
                            <strong>{m.user?.name ?? 'Fan'}</strong>
                            <span className="muted"> {timeLabel(m.createdAt)}</span>
                          </p>
                          <p className="chat-text">{m.text}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {chatMsg && (
                  <p className={chatMsg.kind === 'ok' ? 'msg msg-ok' : 'msg msg-err'} role="alert">
                    {chatMsg.text}
                  </p>
                )}
                {user ? (
                  <form className="chat-form" onSubmit={(e) => void submitChat(e)}>
                    <label className="visually-hidden" htmlFor="chat-input">
                      Message
                    </label>
                    <input
                      id="chat-input"
                      type="text"
                      value={chatText}
                      onChange={(e) => setChatText(e.target.value)}
                      placeholder="Cheer, debate, predict…"
                      maxLength={500}
                      autoComplete="off"
                    />
                    <button type="submit" className="btn btn-primary" disabled={chatBusy || !chatText.trim()}>
                      {chatBusy ? 'Sending…' : 'Send'}
                    </button>
                  </form>
                ) : (
                  <div className="login-prompt">
                    <p className="muted">Log in to join the fan chat.</p>
                    <button type="button" className="btn btn-primary" onClick={() => openAuth('login')}>
                      Log in to chat
                    </button>
                  </div>
                )}
              </section>

              {/* ---------------------------------------------------------- ask */}
              <section className="card panel panel-ask" aria-label="Ask the Match">
                <div className="panel-head">
                  <h2>Ask the Match</h2>
                </div>
                <p className="muted">Ask anything about the live game — no login needed.</p>
                <div className="sample-row">
                  {SAMPLE_QUESTIONS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      className="sample-chip"
                      disabled={askBusy}
                      onClick={() => void askQuestion(q)}
                    >
                      {q}
                    </button>
                  ))}
                </div>
                <form
                  className="ask-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void askQuestion(question);
                  }}
                >
                  <label className="visually-hidden" htmlFor="ask-input">
                    Your question about the match
                  </label>
                  <input
                    id="ask-input"
                    type="text"
                    value={question}
                    onChange={(e) => setQuestion(e.target.value)}
                    placeholder="e.g. Who is winning right now?"
                    maxLength={300}
                    autoComplete="off"
                  />
                  {speechCtor && (
                    <button
                      type="button"
                      className={listening ? 'btn btn-ghost btn-listening' : 'btn btn-ghost'}
                      onClick={startListening}
                      aria-label={listening ? 'Listening — speak your question' : 'Ask by voice'}
                      aria-pressed={listening}
                    >
                      {listening ? 'Listening…' : 'Voice'}
                    </button>
                  )}
                  <button type="submit" className="btn btn-primary" disabled={askBusy || !question.trim()}>
                    {askBusy ? 'Thinking…' : 'Ask'}
                  </button>
                </form>
                {askError && (
                  <p className="msg msg-err" role="alert">
                    {askError}
                  </p>
                )}
                {answer && (
                  <div className="answer-box" role="status">
                    <p className="answer-label">Answer</p>
                    <p>{answer}</p>
                  </div>
                )}
              </section>
            </div>
          </>
        )}
      </main>

      <nav className="tabbar" aria-label="Match sections">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            className={tab === t.id ? 'tab tab-on' : 'tab'}
            aria-current={tab === t.id ? 'page' : undefined}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </nav>

      {authOpen && (
        <div
          className="modal-overlay"
          role="presentation"
          onClick={() => setAuthOpen(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setAuthOpen(false);
          }}
        >
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="auth-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <h2 id="auth-title">{authMode === 'login' ? 'Welcome back' : 'Join Krikbuzz Live'}</h2>
              <button
                type="button"
                className="btn btn-ghost"
                aria-label="Close"
                onClick={() => setAuthOpen(false)}
              >
                ✕
              </button>
            </div>
            <div className="auth-toggle" role="group" aria-label="Login or sign up">
              <button
                type="button"
                className={authMode === 'login' ? 'toggle-on' : ''}
                aria-pressed={authMode === 'login'}
                onClick={() => setAuthMode('login')}
              >
                Log in
              </button>
              <button
                type="button"
                className={authMode === 'signup' ? 'toggle-on' : ''}
                aria-pressed={authMode === 'signup'}
                onClick={() => setAuthMode('signup')}
              >
                Sign up
              </button>
            </div>
            <form className="auth-form" onSubmit={(e) => void submitAuth(e)}>
              {authMode === 'signup' && (
                <>
                  <label htmlFor="auth-name">Name</label>
                  <input
                    id="auth-name"
                    type="text"
                    value={authName}
                    onChange={(e) => setAuthName(e.target.value)}
                    required
                    autoComplete="name"
                    placeholder="Your name"
                  />
                </>
              )}
              <label htmlFor="auth-email">Email</label>
              <input
                id="auth-email"
                type="email"
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                required
                autoComplete="email"
                placeholder="you@example.com"
              />
              <label htmlFor="auth-password">Password</label>
              <input
                id="auth-password"
                type="password"
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                required
                autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'}
                placeholder="Your password"
              />
              {authError && (
                <p className="msg msg-err" role="alert">
                  {authError}
                </p>
              )}
              <button type="submit" className="btn btn-primary btn-block" disabled={authBusy}>
                {authBusy ? 'Please wait…' : authMode === 'login' ? 'Log in' : 'Create account'}
              </button>
            </form>
            <div className="demo-box">
              <p className="muted">
                Just exploring? Use the demo fan account —{' '}
                <strong>fan@krikbuzz.live</strong> / <strong>Fan@12345</strong>
              </p>
              <button type="button" className="btn btn-ghost btn-block" onClick={fillDemo}>
                Fill demo login
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
