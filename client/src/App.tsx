import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';

/* ------------------------------------------------------------------ types */

type Bucket = '0-5' | '6-10' | '11+';
type Page = 'home' | 'live' | 'scorecard' | 'commentary' | 'predictions' | 'fanzone' | 'ask' | 'teams' | 'stats' | 'fixtures' | 'points' | 'stories' | 'about';
const PAGES: { id: Page; label: string }[] = [
  { id: 'home', label: 'Home' }, { id: 'live', label: 'Live' }, { id: 'scorecard', label: 'Scorecard' },
  { id: 'commentary', label: 'Commentary' }, { id: 'predictions', label: 'Predictions' }, { id: 'fanzone', label: 'Fan zone' },
  { id: 'ask', label: 'Ask AI' }, { id: 'teams', label: 'Teams' }, { id: 'stats', label: 'Stats' },
  { id: 'fixtures', label: 'Fixtures' }, { id: 'points', label: 'Points' }, { id: 'stories', label: 'Stories' },
  { id: 'about', label: 'About' },
];
function pageFromHash(): Page {
  const h = window.location.hash.replace('#/', '').replace('#', '') as Page;
  return PAGES.some((p) => p.id === h) ? h : 'home';
}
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
  const preset = (b as Ball & { label?: string }).label;
  if (preset) return preset === '0' ? '•' : preset;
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
  const [page, setPage] = useState<Page>(() => pageFromHash());
  const [commentFilter, setCommentFilter] = useState<'all' | 'wickets' | 'boundaries'>('all');
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  useEffect(() => {
    const onHash = () => { setPage(pageFromHash()); window.scrollTo({ top: 0 }); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const go = useCallback((p: Page) => { window.location.hash = `/${p}`; }, []);
  useEffect(() => {
    const els = document.querySelectorAll('.reveal:not(.revealed)');
    if (!('IntersectionObserver' in window)) { els.forEach((e) => e.classList.add('revealed')); return; }
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('revealed'); io.unobserve(e.target); } });
    }, { threshold: 0.08 });
    els.forEach((e) => io.observe(e));
    const safety = window.setTimeout(() => document.querySelectorAll('.reveal:not(.revealed)').forEach((e) => e.classList.add('revealed')), 900);
    const retry = window.setInterval(() => document.querySelectorAll('.reveal:not(.revealed)').forEach((e) => io.observe(e)), 600);
    return () => { io.disconnect(); window.clearTimeout(safety); window.clearInterval(retry); };
  }, [page]);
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
  }, [chat, page]);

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
    conn === 'live' ? 'Live' : conn === 'connecting' ? 'Connecting' : conn === 'reconnecting' ? 'Reconnecting' : 'Offline';
  const runsNeeded = sb && sb.target !== null ? Math.max(0, sb.target - sb.runs) : null;

  /* Derived match data, all computed from stored balls. */
  const derived = useMemo(() => {
    const inn = sb?.innings ?? 1;
    const cur = balls.filter((b) => b.innings === inn);
    const batMap = new Map<string, { name: string; runs: number; balls: number; fours: number; sixes: number; out: boolean; dismissal: string }>();
    const bowlMap = new Map<string, { name: string; legal: number; runs: number; wickets: number; dots: number }>();
    const fow: { score: number; wicket: number; batter: string; over: string }[] = [];
    let running = 0;
    for (const b of cur) {
      running += b.totalRuns;
      const bat = batMap.get(b.batter) ?? { name: b.batter, runs: 0, balls: 0, fours: 0, sixes: 0, out: false, dismissal: '' };
      bat.runs += b.batterRuns;
      if (b.extraType !== 'wide') bat.balls += 1;
      if (b.batterRuns === 4) bat.fours += 1;
      if (b.batterRuns === 6) bat.sixes += 1;
      if (b.isWicket) { bat.out = true; bat.dismissal = b.wicketType ?? 'out'; fow.push({ score: running, wicket: fow.length + 1, batter: b.batter, over: `${b.over - 1}.${b.ballInOver}` }); }
      batMap.set(b.batter, bat);
      const bowl = bowlMap.get(b.bowler) ?? { name: b.bowler, legal: 0, runs: 0, wickets: 0, dots: 0 };
      if (b.isLegal) bowl.legal += 1;
      bowl.runs += b.totalRuns;
      if (b.isWicket) bowl.wickets += 1;
      if (b.totalRuns === 0 && b.isLegal) bowl.dots += 1;
      bowlMap.set(b.bowler, bowl);
    }
    const batting = [...batMap.values()].sort((a, b) => b.runs - a.runs);
    const bowling = [...bowlMap.values()].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs);
    const extras = cur.reduce((s, b) => s + b.extraRuns, 0);
    const wides = cur.filter((b) => b.extraType === 'wide').length;
    const noBalls = cur.filter((b) => b.extraType === 'no-ball').length;
    const overRuns = new Map<number, number>();
    for (const b of cur) overRuns.set(b.over, (overRuns.get(b.over) ?? 0) + b.totalRuns);
    const oversList = [...overRuns.entries()].sort((a, b) => a[0] - b[0]).map(([over, runs]) => ({ over, runs }));
    const phase = (from: number, to: number) => cur.filter((b) => b.over >= from && b.over <= to).reduce((s, b) => s + b.totalRuns, 0);
    const legal = cur.filter((b) => b.isLegal);
    const boundaries = cur.filter((b) => b.batterRuns === 4 || b.batterRuns === 6);
    const boundaryRuns = boundaries.reduce((s, b) => s + b.batterRuns, 0);
    const dots = legal.filter((b) => b.totalRuns === 0).length;
    let cum = 0;
    const worm = oversList.map((o) => { cum += o.runs; return { over: o.over, cum }; });
    const moments = [...balls].filter((b) => b.isWicket || b.batterRuns === 6).sort((a, b) => b.seq - a.seq).slice(0, 9);
    const aiLines = [...balls].filter((b) => b.commentarySource === 'llm' && b.commentary).sort((a, b) => b.seq - a.seq).slice(0, 6);
    return { cur, batting, bowling, fow, extras, wides, noBalls, oversList, worm, moments, aiLines,
      powerplay: phase(1, 6), middle: phase(7, 15), death: phase(16, 20),
      boundaryPct: sb && sb.runs > 0 ? Math.round((boundaryRuns / sb.runs) * 100) : 0,
      dotPct: legal.length ? Math.round((dots / legal.length) * 100) : 0,
      fours: cur.filter((b) => b.batterRuns === 4).length,
      sixes: cur.filter((b) => b.batterRuns === 6).length };
  }, [balls, sb]);

  const initials = (name: string) => name.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const maxOverRuns = Math.max(1, ...derived.oversList.map((o) => o.runs));
  const maxWorm = Math.max(1, ...derived.worm.map((w) => w.cum));

  /* ------------------------------------------------------------ shared panels */

  const scoreCard = snapshot && sb && (
    <section className="card score-card reveal" aria-label="Live scoreboard">
      <div className="score-head">
        <div>
          <p className="eyebrow">Innings {sb.innings} · {snapshot.name}</p>
          <h2 className="score-teams">{snapshot.homeTeam} vs {snapshot.awayTeam}</h2>
        </div>
        <span className="live-badge"><span className="conn-dot" aria-hidden="true" /> Live</span>
      </div>
      <p className="batting-label">{sb.battingTeam} batting</p>
      <p className="big-score">{sb.runs}<span className="big-score-wkts">/{sb.wickets}</span><span className="big-score-overs">({sb.overs} overs)</span></p>
      <p className="muted">vs {sb.bowlingTeam} bowling</p>
      <dl className="stat-grid">
        <div><dt>Run rate</dt><dd>{fmtRate(sb.runRate)}</dd></div>
        {sb.target !== null && (<>
          <div><dt>Target</dt><dd>{sb.target}</dd></div>
          <div><dt>Required rate</dt><dd>{fmtRate(sb.requiredRunRate)}</dd></div>
          <div><dt>Runs needed</dt><dd>{runsNeeded}</dd></div>
        </>)}
        <div><dt>Status</dt><dd className="stat-status">{snapshot.status}</dd></div>
      </dl>
      {sb.innings1 && <p className="innings1">First innings: <strong>{sb.innings1.runs}/{sb.innings1.wickets}</strong> ({sb.innings1.overs} overs)</p>}
      <div className="this-over">
        <h3>This over</h3>
        {(sb.thisOver ?? []).length > 0 ? (
          <ul className="chip-row" aria-label="Balls in the current over">
            {(sb.thisOver ?? []).map((b) => <li key={b.seq} className={ballClass(b)} title={ballSummary(b)}>{ballLabel(b)}</li>)}
          </ul>
        ) : <p className="muted">New over about to start</p>}
      </div>
    </section>
  );

  const predictionPanel = (
    <section className="card panel reveal" aria-label="Predict the over">
      <div className="panel-head"><h2>Predict the over</h2>{user && <span className="points-pill">{myPoints} pts</span>}</div>
      {predictionTarget ? (<>
        <p className="muted">How many runs in innings {predictionTarget.innings}, over {predictionTarget.over}? Exact bucket earns 10 points, the bucket next to it earns 3.</p>
        {existingPrediction ? (
          <div className="locked-box" role="status">
            <p><strong>{existingPrediction.awardedPoints !== null ? 'Settled' : 'Locked in'}:</strong> {existingPrediction.bucket} runs{existingPrediction.awardedPoints !== null && <> · +{existingPrediction.awardedPoints} points</>}</p>
            <p className="muted">Status: {existingPrediction.status}. Watch the over unfold live.</p>
          </div>
        ) : (<>
          <div className="bucket-row" role="group" aria-label="Choose a runs bucket">
            {BUCKETS.map((b) => (
              <button key={b.value} type="button" className={bucket === b.value ? 'bucket bucket-on' : 'bucket'} aria-pressed={bucket === b.value} onClick={() => setBucket(b.value)}>
                <strong>{b.label}</strong><span>{b.hint}</span>
              </button>
            ))}
          </div>
          {user ? (
            <button type="button" className="btn btn-primary btn-block" disabled={!bucket || predictBusy} onClick={() => void submitPrediction()}>
              {predictBusy ? 'Locking in' : bucket ? `Lock in ${bucket} runs` : 'Pick a bucket first'}
            </button>
          ) : (
            <button type="button" className="btn btn-primary btn-block" onClick={() => openAuth('login')}>Log in to predict</button>
          )}
        </>)}
        {predictMsg && <p className={predictMsg.kind === 'ok' ? 'msg msg-ok' : 'msg msg-err'} role="status">{predictMsg.text}</p>}
      </>) : <p className="empty">No prediction open right now. The next over to call will appear here.</p>}
    </section>
  );

  const myPredictionsPanel = user && (
    <section className="card panel reveal" aria-label="My predictions">
      <div className="panel-head"><h2>My predictions</h2><span className="points-pill">{myPoints} pts total</span></div>
      {myPredictions.length === 0 ? <p className="empty">No predictions yet. Call the next over and start climbing.</p> : (
        <ul className="pred-list">
          {[...myPredictions].reverse().slice(0, 12).map((p) => (
            <li key={String(p.id)}>
              <span>Innings {p.innings} · Over {p.over} · <strong>{p.bucket}</strong></span>
              <span className="muted">{p.status}{p.awardedPoints !== null && <> · +{p.awardedPoints} pts</>}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );

  const leaderboardPanel = (limit?: number) => (
    <section className="card panel reveal" aria-label="Leaderboard">
      <div className="panel-head"><h2>Leaderboard</h2><span className="chip-tag">Live</span></div>
      {leaderboard.length === 0 ? <p className="empty">No predictions scored yet. Be the first name on the board.</p> : (
        <ol className="board-list">
          {(limit ? leaderboard.slice(0, limit) : leaderboard).map((e) => (
            <li key={String(e.userId)} className={user && String(e.userId) === String(user.id) ? 'board-row board-me' : 'board-row'}>
              <span className="board-rank">{e.rank}</span>
              <span className="avatar" aria-hidden="true">{initials(e.name)}</span>
              <span className="board-name">{e.name}</span>
              <span className="muted board-correct">{e.correct}/{e.predictions} correct</span>
              <strong>{e.points} pts</strong>
            </li>
          ))}
        </ol>
      )}
    </section>
  );

  const chatPanel = (
    <section className="card panel reveal" aria-label="Fan chat">
      <div className="panel-head"><h2>Fan chat</h2><span className="muted">{chat.length} messages</span></div>
      <div className="chat-scroll" ref={chatScrollRef} tabIndex={0} aria-label="Chat messages">
        {chat.length === 0 ? <p className="empty">No messages yet. Start the conversation.</p> : (
          <ul className="chat-list">
            {chat.map((m) => (
              <li key={String(m.id)} className="chat-item">
                <span className="avatar" aria-hidden="true">{initials(m.user?.name ?? 'Fan')}</span>
                <div>
                  <p className="chat-meta"><strong>{m.user?.name ?? 'Fan'}</strong><span className="muted"> {timeLabel(m.createdAt)}</span></p>
                  <p className="chat-text">{m.text}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      {chatMsg && <p className={chatMsg.kind === 'ok' ? 'msg msg-ok' : 'msg msg-err'} role="alert">{chatMsg.text}</p>}
      {user ? (
        <form className="chat-form" onSubmit={(e) => void submitChat(e)}>
          <label className="visually-hidden" htmlFor="chat-input">Message</label>
          <input id="chat-input" type="text" value={chatText} onChange={(e) => setChatText(e.target.value)} placeholder="Cheer, debate, predict" maxLength={500} autoComplete="off" />
          <button type="submit" className="btn btn-primary" disabled={chatBusy || !chatText.trim()}>{chatBusy ? 'Sending' : 'Send'}</button>
        </form>
      ) : (
        <div className="login-prompt">
          <p className="muted">Log in to join the fan chat.</p>
          <button type="button" className="btn btn-primary" onClick={() => openAuth('login')}>Log in to chat</button>
        </div>
      )}
    </section>
  );

  const askPanel = (
    <section className="card panel reveal" aria-label="Ask the Match">
      <div className="panel-head"><h2>Ask the Match</h2><span className="chip-tag chip-tag-ai">AI</span></div>
      <p className="muted">Ask anything about the live game. Answers come only from stored match data, never invented. No login needed.</p>
      <div className="sample-row">
        {SAMPLE_QUESTIONS.map((q) => (
          <button key={q} type="button" className="sample-chip" disabled={askBusy} onClick={() => void askQuestion(q)}>{q}</button>
        ))}
      </div>
      <form className="ask-form" onSubmit={(e) => { e.preventDefault(); void askQuestion(question); }}>
        <label className="visually-hidden" htmlFor="ask-input">Your question about the match</label>
        <input id="ask-input" type="text" value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Who is winning right now?" maxLength={300} autoComplete="off" />
        {speechCtor && (
          <button type="button" className={listening ? 'btn btn-ghost btn-listening' : 'btn btn-ghost'} onClick={startListening} aria-label={listening ? 'Listening, speak your question' : 'Ask by voice'} aria-pressed={listening}>
            {listening ? 'Listening' : 'Voice'}
          </button>
        )}
        <button type="submit" className="btn btn-primary" disabled={askBusy || !question.trim()}>{askBusy ? 'Thinking' : 'Ask'}</button>
      </form>
      {askError && <p className="msg msg-err" role="alert">{askError}</p>}
      {answer && (
        <div className="answer-box" role="status">
          <p className="answer-label">Answer from match data</p>
          <p>{answer}</p>
        </div>
      )}
    </section>
  );

  const feedList = (items: Ball[]) => items.length === 0 ? (
    <p className="empty">No balls yet. The first delivery will appear here live.</p>
  ) : (
    <ol className="feed-list">
      {items.map((b) => (
        <li key={b.seq} className={b.isWicket ? 'feed-item feed-wicket' : 'feed-item'}>
          <span className={ballClass(b)} aria-hidden="true">{ballLabel(b)}</span>
          <div className="feed-body">
            <p className="feed-meta">
              <strong>Over {b.over} · ball {b.ballInOver}</strong> {b.bowler} to {b.batter} · {ballSummary(b)}
              {b.commentarySource && <span className={b.commentarySource === 'llm' ? 'src-badge src-ai' : 'src-badge'}>{b.commentarySource === 'llm' ? 'AI commentary' : 'Match desk'}</span>}
              {b.createdAt && <span className="muted"> · {timeLabel(b.createdAt)}</span>}
            </p>
            {b.commentary ? <p className="feed-commentary">{b.commentary}</p> : <p className="feed-pending">Commentary incoming</p>}
          </div>
        </li>
      ))}
    </ol>
  );

  const pageHead = (eyebrow: string, title: string, sub: string) => (
    <div className="page-head reveal">
      <p className="eyebrow">{eyebrow}</p>
      <h1>{title}</h1>
      <p className="page-sub">{sub}</p>
    </div>
  );

  const faqs = [
    { q: 'Is this a real match?', a: 'No. The demo match is simulated on the server, ball by ball, looping through T20 games forever. Every score, prediction and answer on this site comes from that real stored data.' },
    { q: 'How do predictions score?', a: 'Before an over starts you pick a runs bucket. Exact bucket earns 10 points, the bucket next to it earns 3, anything else earns 0. One prediction per fan per over, locked the moment the over begins.' },
    { q: 'Can the AI make up numbers?', a: 'Ask the Match calculates facts from stored balls first, then words the answer from those facts only. Every number in the reply is checked against the facts, and questions the data cannot answer get an honest refusal.' },
    { q: 'What happens if my connection drops?', a: 'The client remembers the last ball it saw. On reconnect it sends that sequence number and the server replays every missed ball in order before live balls continue, so nothing is lost or duplicated.' },
    { q: 'Is chat moderated?', a: 'Yes. Every message passes a moderation check before it is published, abuse is blocked, and a rate limit keeps the room readable for everyone.' },
  ];
  const faqBlock = (items: typeof faqs) => (
    <div className="faq-list">
      {items.map((f, i) => (
        <div key={f.q} className="faq-item">
          <button type="button" className="faq-q" aria-expanded={openFaq === i} onClick={() => setOpenFaq(openFaq === i ? null : i)}>
            {f.q}<span aria-hidden="true">{openFaq === i ? '−' : '+'}</span>
          </button>
          {openFaq === i && <p className="faq-a">{f.a}</p>}
        </div>
      ))}
    </div>
  );

  /* ------------------------------------------------------------------- pages */

  const featureCards: { page: Page; title: string; text: string; tag: string }[] = [
    { page: 'live', title: 'Live match centre', text: 'Ball by ball score, this over chips and run rate updating every few seconds.', tag: 'Real time' },
    { page: 'scorecard', title: 'Full scorecard', text: 'Batting card, bowling figures, fall of wickets and extras, derived live.', tag: 'Data' },
    { page: 'commentary', title: 'AI commentary', text: 'A line for every ball, written from the ball record and labelled honestly.', tag: 'AI' },
    { page: 'predictions', title: 'Predict the over', text: 'Call the next over runs bucket, earn points and climb the leaderboard.', tag: 'Game' },
    { page: 'fanzone', title: 'Fan zone', text: 'Realtime chat with moderation, so the room stays loud and clean.', tag: 'Community' },
    { page: 'ask', title: 'Ask the Match', text: 'Questions answered only from stored match data. Try it by voice too.', tag: 'AI' },
    { page: 'teams', title: 'Teams and players', text: 'Top scorers, wicket takers and player cards from the live innings.', tag: 'Squads' },
    { page: 'stats', title: 'Match stats', text: 'Runs per over, phase split, boundary share and the scoring worm.', tag: 'Charts' },
    { page: 'stories', title: 'Top moments', text: 'Wickets, sixes and the best AI lines, collected as they happen.', tag: 'Highlights' },
  ];

  const homePage = snapshot && sb && (
    <>
      <section className="hero reveal">
        <div className="hero-copy">
          <p className="eyebrow">Krikbuzz Live · Demo T20, always on</p>
          <h1>Every ball. Every fan. Every second.</h1>
          <p className="hero-sub">An AI powered cricket stadium in your pocket. Live scores, predictions, fan chat and answers grounded in real match data.</p>
          <div className="hero-cta">
            <button type="button" className="btn btn-primary btn-lg" onClick={() => go('live')}>Watch live</button>
            <button type="button" className="btn btn-ghost btn-lg" onClick={() => go('predictions')}>Predict the over</button>
          </div>
          <ul className="hero-points">
            <li>Ball every few seconds</li>
            <li>Replay safe reconnects</li>
            <li>No invented numbers</li>
          </ul>
        </div>
        {scoreCard}
      </section>

      <section className="section reveal" aria-label="Features">
        <div className="section-head"><h2>Everything a fan needs</h2><p className="muted">Thirteen pages, one live match, zero refresh buttons.</p></div>
        <div className="feature-grid">
          {featureCards.map((f) => (
            <button key={f.page} type="button" className="card feature-card" onClick={() => go(f.page)}>
              <span className="chip-tag">{f.tag}</span>
              <strong>{f.title}</strong>
              <span className="muted">{f.text}</span>
              <span className="feature-link">Open {f.title.toLowerCase()} →</span>
            </button>
          ))}
        </div>
      </section>

      <section className="section reveal" aria-label="How it works">
        <div className="section-head"><h2>How it works</h2></div>
        <ol className="steps-grid">
          <li className="card step-card"><span className="step-num">1</span><strong>The server bowls</strong><p className="muted">A simulator persists every delivery with a sequence number that never resets.</p></li>
          <li className="card step-card"><span className="step-num">2</span><strong>You stay in sync</strong><p className="muted">WebSockets fan each ball out instantly. Drop off and reconnect, missed balls replay in order.</p></li>
          <li className="card step-card"><span className="step-num">3</span><strong>AI stays honest</strong><p className="muted">Commentary and answers are built from stored facts, checked, and labelled when a fallback writes them.</p></li>
        </ol>
      </section>

      <section className="tagline-band reveal" aria-label="Tagline">
        <p>Every ball.</p><p>Every fan.</p><p className="tagline-accent">Every second.</p>
      </section>

      <section className="section two-col reveal" aria-label="Questions and answers">
        <div>
          <div className="section-head"><h2>Good questions</h2><p className="muted">The honest answers, up front.</p></div>
          {faqBlock(faqs.slice(0, 3))}
        </div>
        <div className="card cta-card">
          <h2>The match is live right now</h2>
          <p className="muted">{sb.battingTeam} are {sb.runs}/{sb.wickets} after {sb.overs} overs. Jump in, call the next over and join the chat.</p>
          <button type="button" className="btn btn-primary btn-lg" onClick={() => go('live')}>Go to the live match</button>
        </div>
      </section>
    </>
  );

  const livePage = snapshot && sb && (
    <>
      {pageHead('Live now', 'Live match centre', 'Score, predictions, chat and AI in one place. Everything below updates without a refresh.')}
      <div className="live-grid">
        <div className="stack">
          {scoreCard}
          <section className="card panel reveal" aria-label="Latest balls">
            <div className="panel-head"><h2>Latest balls</h2><button type="button" className="text-link" onClick={() => go('commentary')}>Full commentary →</button></div>
            {feedList(feed.slice(0, 8))}
          </section>
        </div>
        <div className="stack">
          {predictionPanel}
          {leaderboardPanel(5)}
          <section className="card panel reveal" aria-label="Fan chat preview">
            <div className="panel-head"><h2>Fan zone</h2><button type="button" className="text-link" onClick={() => go('fanzone')}>Join chat →</button></div>
            {chat.length === 0 ? <p className="empty">No messages yet. Be the first voice in the room.</p> : (
              <ul className="chat-list">
                {chat.slice(-3).map((m) => (
                  <li key={String(m.id)} className="chat-item">
                    <span className="avatar" aria-hidden="true">{initials(m.user?.name ?? 'Fan')}</span>
                    <div><p className="chat-meta"><strong>{m.user?.name ?? 'Fan'}</strong></p><p className="chat-text">{m.text}</p></div>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {askPanel}
        </div>
      </div>
    </>
  );

  const scorecardPage = snapshot && sb && (
    <>
      {pageHead('Scorecard', `${sb.battingTeam} innings ${sb.innings}`, 'Built live from every stored delivery of this innings.')}
      <div className="stack">
        {scoreCard}
        <section className="card panel reveal" aria-label="Batting card">
          <div className="panel-head"><h2>Batting</h2><span className="muted">Extras {derived.extras} ({derived.wides} wides, {derived.noBalls} no balls)</span></div>
          {derived.batting.length === 0 ? <p className="empty">No batters yet this innings.</p> : (
            <div className="table-wrap"><table className="data-table">
              <thead><tr><th>Batter</th><th>Runs</th><th>Balls</th><th>4s</th><th>6s</th><th>Strike rate</th></tr></thead>
              <tbody>
                {derived.batting.map((b) => (
                  <tr key={b.name}>
                    <td><strong>{b.name}</strong>{b.out ? <span className="muted"> · {b.dismissal}</span> : <span className="not-out"> · not out</span>}</td>
                    <td>{b.runs}</td><td>{b.balls}</td><td>{b.fours}</td><td>{b.sixes}</td>
                    <td>{b.balls ? ((b.runs / b.balls) * 100).toFixed(1) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
          <p className="total-line">Total <strong>{sb.runs}/{sb.wickets}</strong> in {sb.overs} overs · run rate {fmtRate(sb.runRate)}</p>
        </section>
        <div className="two-col">
          <section className="card panel reveal" aria-label="Bowling figures">
            <div className="panel-head"><h2>Bowling</h2></div>
            {derived.bowling.length === 0 ? <p className="empty">No bowling figures yet.</p> : (
              <div className="table-wrap"><table className="data-table">
                <thead><tr><th>Bowler</th><th>Overs</th><th>Runs</th><th>Wkts</th><th>Econ</th></tr></thead>
                <tbody>
                  {derived.bowling.map((b) => (
                    <tr key={b.name}><td><strong>{b.name}</strong></td><td>{Math.floor(b.legal / 6)}.{b.legal % 6}</td><td>{b.runs}</td><td>{b.wickets}</td><td>{b.legal ? (b.runs / (b.legal / 6)).toFixed(2) : '—'}</td></tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </section>
          <section className="card panel reveal" aria-label="Fall of wickets">
            <div className="panel-head"><h2>Fall of wickets</h2></div>
            {derived.fow.length === 0 ? <p className="empty">No wickets down yet. The batting side is cruising.</p> : (
              <ol className="fow-list">
                {derived.fow.map((f) => <li key={f.wicket}><strong>{f.score}/{f.wicket}</strong><span>{f.batter}</span><span className="muted">over {f.over}</span></li>)}
              </ol>
            )}
            {sb.innings1 && <p className="innings1">First innings finished {sb.innings1.runs}/{sb.innings1.wickets} in {sb.innings1.overs} overs. Target {sb.target ?? '—'}.</p>}
          </section>
        </div>
      </div>
    </>
  );

  const commentaryPage = snapshot && sb && (
    <>
      {pageHead('Commentary', 'Ball by ball, written live', 'AI lines are labelled. When the model is busy or rate limited, the match desk template writes the line instead. The feed never waits.')}
      <section className="card panel reveal" aria-label="Full commentary feed">
        <div className="panel-head">
          <h2>{feed.length} balls this match</h2>
          <div className="filter-row" role="group" aria-label="Filter commentary">
            {(['all', 'wickets', 'boundaries'] as const).map((f) => (
              <button key={f} type="button" className={commentFilter === f ? 'filter-chip filter-on' : 'filter-chip'} aria-pressed={commentFilter === f} onClick={() => setCommentFilter(f)}>
                {f === 'all' ? 'All balls' : f === 'wickets' ? 'Wickets' : 'Boundaries'}
              </button>
            ))}
          </div>
        </div>
        {feedList(feed.filter((b) => commentFilter === 'all' ? true : commentFilter === 'wickets' ? b.isWicket : b.batterRuns === 4 || b.batterRuns === 6))}
      </section>
    </>
  );

  const predictionsPage = snapshot && sb && (
    <>
      {pageHead('Predictions', 'Call the over, climb the board', 'One pick per over, locked when the over starts. Exact bucket 10 points, neighbouring bucket 3 points.')}
      <div className="two-col">
        <div className="stack">{predictionPanel}{myPredictionsPanel}</div>
        <div className="stack">
          {leaderboardPanel()}
          <section className="card panel reveal" aria-label="How scoring works">
            <div className="panel-head"><h2>How scoring works</h2></div>
            <ul className="rules-list">
              <li><strong>Pick before the over.</strong> Predictions close the moment the first ball is bowled.</li>
              <li><strong>Exact bucket, 10 points.</strong> Call 6 to 10 and land in it, full marks.</li>
              <li><strong>Next door, 3 points.</strong> One bucket away still pays.</li>
              <li><strong>One pick each.</strong> The server enforces one prediction per fan per over.</li>
            </ul>
          </section>
        </div>
      </div>
    </>
  );

  const fanzonePage = snapshot && sb && (
    <>
      {pageHead('Fan zone', 'The loudest room in cricket', 'Realtime chat for this match. Moderated before anything is published.')}
      <div className="two-col">
        {chatPanel}
        <div className="stack">
          <section className="card panel reveal" aria-label="Chat rules">
            <div className="panel-head"><h2>House rules</h2></div>
            <ul className="rules-list">
              <li><strong>Cheer loud, stay kind.</strong> Abuse and hate are blocked before publishing.</li>
              <li><strong>Five messages per ten seconds.</strong> The rate limit keeps the room readable.</li>
              <li><strong>One room, one match.</strong> Chat is scoped to this game and updates live for everyone.</li>
            </ul>
          </section>
          <section className="card panel reveal" aria-label="Match snapshot">
            <div className="panel-head"><h2>Right now</h2></div>
            <p className="mini-score">{sb.battingTeam} {sb.runs}/{sb.wickets} <span className="muted">({sb.overs} overs)</span></p>
            <button type="button" className="btn btn-primary" onClick={() => go('live')}>Open live centre</button>
          </section>
        </div>
      </div>
    </>
  );

  const askPage = snapshot && sb && (
    <>
      {pageHead('Ask AI', 'Ask the Match anything', 'Answers are calculated from stored balls first, then worded by AI. If the data cannot answer, it says so.')}
      <div className="two-col">
        {askPanel}
        <div className="stack">
          <section className="card panel reveal" aria-label="How grounding works">
            <div className="panel-head"><h2>How grounding works</h2></div>
            <ol className="rules-list">
              <li><strong>Facts first.</strong> Score, wickets, rates and top scorers are computed from the database.</li>
              <li><strong>AI only words it.</strong> The model receives the facts and phrases the reply.</li>
              <li><strong>Numbers are checked.</strong> Any number not in the facts sends the reply to a safe template.</li>
              <li><strong>Honest refusals.</strong> Future results and off match questions are declined.</li>
            </ol>
          </section>
          <section className="card panel reveal" aria-label="Try these">
            <div className="panel-head"><h2>Try asking</h2></div>
            <div className="sample-row">
              {['Who is the top scorer?', 'How many boundaries so far?', 'What happened in the last over?', 'Who will win the next World Cup?'].map((q) => (
                <button key={q} type="button" className="sample-chip" disabled={askBusy} onClick={() => void askQuestion(q)}>{q}</button>
              ))}
            </div>
            <p className="muted">The last one should be refused. That is the point.</p>
          </section>
        </div>
      </div>
    </>
  );

  const teamsPage = snapshot && sb && (
    <>
      {pageHead('Teams and players', `${snapshot.homeTeam} vs ${snapshot.awayTeam}`, 'Player cards below are earned in this innings, computed from live deliveries.')}
      <div className="two-col">
        <section className="card panel reveal" aria-label="Top scorers">
          <div className="panel-head"><h2>Top scorers · {sb.battingTeam}</h2></div>
          {derived.batting.length === 0 ? <p className="empty">No runs yet this innings.</p> : (
            <div className="player-grid">
              {derived.batting.slice(0, 6).map((b) => (
                <article key={b.name} className="player-card">
                  <span className="avatar avatar-lg" aria-hidden="true">{initials(b.name)}</span>
                  <strong>{b.name}</strong>
                  <span className="player-stat">{b.runs} runs</span>
                  <span className="muted">{b.balls} balls · {b.fours} fours · {b.sixes} sixes{b.out ? ' · out' : ' · not out'}</span>
                </article>
              ))}
            </div>
          )}
        </section>
        <section className="card panel reveal" aria-label="Wicket takers">
          <div className="panel-head"><h2>With the ball · {sb.bowlingTeam}</h2></div>
          {derived.bowling.length === 0 ? <p className="empty">No bowling figures yet.</p> : (
            <div className="player-grid">
              {derived.bowling.slice(0, 6).map((b) => (
                <article key={b.name} className="player-card">
                  <span className="avatar avatar-lg" aria-hidden="true">{initials(b.name)}</span>
                  <strong>{b.name}</strong>
                  <span className="player-stat">{b.wickets} wickets</span>
                  <span className="muted">{Math.floor(b.legal / 6)}.{b.legal % 6} overs · {b.runs} runs · {b.dots} dots</span>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
      <section className="card panel reveal" aria-label="Match up">
        <div className="panel-head"><h2>The match up</h2></div>
        <div className="matchup">
          <div><strong>{snapshot.homeTeam}</strong><span className="muted">{sb.innings === 1 ? 'Batting now' : 'Batted first'}</span></div>
          <span className="vs-badge">VS</span>
          <div><strong>{snapshot.awayTeam}</strong><span className="muted">{sb.innings === 1 ? 'Bowling now' : 'Chasing now'}</span></div>
        </div>
        <p className="muted">Both squads are fictional demo teams. The numbers beside every player are real, from this match.</p>
      </section>
    </>
  );

  const statsPage = snapshot && sb && (
    <>
      {pageHead('Stats', 'The innings in numbers', 'Every chart below is drawn from stored deliveries of the current innings.')}
      <div className="stack">
        <div className="stat-cards">
          <div className="card stat-card reveal"><span className="muted">Run rate</span><strong>{fmtRate(sb.runRate)}</strong></div>
          <div className="card stat-card reveal"><span className="muted">Boundaries</span><strong>{derived.fours} fours · {derived.sixes} sixes</strong></div>
          <div className="card stat-card reveal"><span className="muted">Runs from boundaries</span><strong>{derived.boundaryPct}%</strong></div>
          <div className="card stat-card reveal"><span className="muted">Dot balls</span><strong>{derived.dotPct}%</strong></div>
        </div>
        <section className="card panel reveal" aria-label="Runs per over">
          <div className="panel-head"><h2>Runs per over</h2></div>
          {derived.oversList.length === 0 ? <p className="empty">No overs bowled yet.</p> : (
            <div className="bar-chart" role="img" aria-label={`Runs per over: ${derived.oversList.map((o) => `over ${o.over} scored ${o.runs}`).join(', ')}`}>
              {derived.oversList.map((o) => (
                <div key={o.over} className="bar-col">
                  <span className="bar-value">{o.runs}</span>
                  <div className="bar-track"><div className="bar-fill" style={{ height: `${Math.max(6, (o.runs / maxOverRuns) * 100)}%` }} /></div>
                  <span className="bar-label">{o.over}</span>
                </div>
              ))}
            </div>
          )}
        </section>
        <div className="two-col">
          <section className="card panel reveal" aria-label="Phase split">
            <div className="panel-head"><h2>Phase split</h2></div>
            <ul className="phase-list">
              <li><span>Powerplay · overs 1 to 6</span><strong>{derived.powerplay} runs</strong></li>
              <li><span>Middle · overs 7 to 15</span><strong>{derived.middle} runs</strong></li>
              <li><span>Death · overs 16 to 20</span><strong>{derived.death} runs</strong></li>
            </ul>
          </section>
          <section className="card panel reveal" aria-label="Scoring worm">
            <div className="panel-head"><h2>Scoring worm</h2><span className="muted">Cumulative runs</span></div>
            {derived.worm.length < 2 ? <p className="empty">The worm appears after a couple of overs.</p> : (
              <svg className="worm" viewBox="0 0 320 140" role="img" aria-label={`Cumulative score reached ${derived.worm[derived.worm.length - 1].cum} runs`}>
                <polyline fill="none" stroke="#0E7A3D" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round"
                  points={derived.worm.map((w, i) => `${(i / Math.max(1, derived.worm.length - 1)) * 300 + 10},${130 - (w.cum / maxWorm) * 115}`).join(' ')} />
                {derived.worm.map((w, i) => (
                  <circle key={w.over} cx={(i / Math.max(1, derived.worm.length - 1)) * 300 + 10} cy={130 - (w.cum / maxWorm) * 115} r="3.5" fill="#B8E62E" stroke="#0E7A3D" strokeWidth="1.5" />
                ))}
              </svg>
            )}
          </section>
        </div>
      </div>
    </>
  );

  const fixturesPage = snapshot && sb && (
    <>
      {pageHead('Fixtures', 'Demo schedule', 'The live game is real and running. The rest of this list is an illustrative demo schedule.')}
      <div className="stack">
        <section className="card fixture-live reveal" aria-label="Live fixture">
          <span className="live-badge"><span className="conn-dot" aria-hidden="true" /> Live now</span>
          <h2>{snapshot.homeTeam} vs {snapshot.awayTeam}</h2>
          <p className="mini-score">{sb.battingTeam} {sb.runs}/{sb.wickets} <span className="muted">({sb.overs} overs, innings {sb.innings})</span></p>
          <button type="button" className="btn btn-primary" onClick={() => go('live')}>Watch this match</button>
        </section>
        <div className="fixture-grid">
          {[
            ['Kanpur Kings', 'Lucknow Lions', 'Demo fixture · Match 2', 'Tomorrow, 7:30 PM'],
            ['Lucknow Lions', 'Kanpur Kings', 'Demo fixture · Match 3', 'Friday, 7:30 PM'],
            ['Kanpur Kings', 'Lucknow Lions', 'Demo fixture · Final', 'Sunday, 7:00 PM'],
          ].map(([a, b, label, when]) => (
            <article key={label} className="card fixture-card reveal">
              <span className="chip-tag">{label}</span>
              <strong>{a} vs {b}</strong>
              <span className="muted">{when} · Simulated demo schedule, not a real fixture list.</span>
            </article>
          ))}
        </div>
      </div>
    </>
  );

  const pointsPage = snapshot && sb && (
    <>
      {pageHead('Points table', 'Demo league standings', 'Illustrative table for the two demo teams. The live match above it is the real thing.')}
      <div className="two-col">
        <section className="card panel reveal" aria-label="Points table">
          <div className="panel-head"><h2>Standings</h2><span className="chip-tag">Illustrative</span></div>
          <div className="table-wrap"><table className="data-table">
            <thead><tr><th>#</th><th>Team</th><th>Played</th><th>Won</th><th>Points</th><th>NRR</th></tr></thead>
            <tbody>
              <tr><td>1</td><td><strong>{snapshot.homeTeam}</strong></td><td>4</td><td>3</td><td>6</td><td>+0.842</td></tr>
              <tr><td>2</td><td><strong>{snapshot.awayTeam}</strong></td><td>4</td><td>1</td><td>2</td><td>−0.842</td></tr>
            </tbody>
          </table></div>
          <p className="muted">Demo numbers for layout only. Your prediction points, though, are very real.</p>
          <button type="button" className="btn btn-primary" onClick={() => go('predictions')}>Earn prediction points</button>
        </section>
        <section className="card panel reveal" aria-label="Net run rate explainer">
          <div className="panel-head"><h2>What is net run rate?</h2></div>
          <p className="muted">Net run rate compares how fast a team scores with how fast it concedes. Score quicker than your opponents across the season and the number stays positive. It breaks ties when teams finish level on points.</p>
          <p className="muted">In this live innings the run rate is <strong>{fmtRate(sb.runRate)}</strong> after {sb.overs} overs.</p>
        </section>
      </div>
    </>
  );

  const storiesPage = snapshot && sb && (
    <>
      {pageHead('Stories', 'Moments from this match', 'Wickets, sixes and the best AI lines, collected live from stored balls.')}
      <div className="stack">
        {sb.innings1 && (
          <section className="card panel reveal" aria-label="Innings summary">
            <div className="panel-head"><h2>First innings story</h2></div>
            <p className="mini-score">{sb.innings1.runs}/{sb.innings1.wickets} <span className="muted">in {sb.innings1.overs} overs · target {sb.target ?? '—'}</span></p>
          </section>
        )}
        <section className="section reveal" aria-label="Top moments">
          <div className="section-head"><h2>Top moments</h2></div>
          {derived.moments.length === 0 ? <p className="empty">No wickets or sixes yet. The story is still being written.</p> : (
            <div className="moment-grid">
              {derived.moments.map((b) => (
                <article key={b.seq} className={b.isWicket ? 'card moment-card moment-wicket' : 'card moment-card'}>
                  <span className={ballClass(b)}>{ballLabel(b)}</span>
                  <strong>{b.isWicket ? `${b.bowler} strikes` : `${b.batter} goes big`}</strong>
                  <span className="muted">Over {b.over}, ball {b.ballInOver} · {ballSummary(b)}</span>
                  {b.commentary && <p>{b.commentary}</p>}
                </article>
              ))}
            </div>
          )}
        </section>
        <section className="card panel reveal" aria-label="AI commentary highlights">
          <div className="panel-head"><h2>AI commentary highlights</h2><span className="chip-tag chip-tag-ai">AI</span></div>
          {derived.aiLines.length === 0 ? <p className="empty">No AI written lines in the current window yet. They appear here as the model writes them.</p> : (
            <ul className="quote-list">
              {derived.aiLines.map((b) => <li key={b.seq}><p>{b.commentary}</p><span className="muted">Over {b.over}, ball {b.ballInOver}</span></li>)}
            </ul>
          )}
        </section>
      </div>
    </>
  );

  const aboutPage = (
    <>
      {pageHead('About', 'Built like a real product', 'One service, real persistence, honest AI. Here is what runs under the hood.')}
      <div className="stack">
        <section className="section reveal" aria-label="How it works">
          <ol className="steps-grid">
            <li className="card step-card"><span className="step-num">1</span><strong>Sequenced balls</strong><p className="muted">Every delivery is persisted in PostgreSQL with a monotonic sequence number.</p></li>
            <li className="card step-card"><span className="step-num">2</span><strong>Replay safe realtime</strong><p className="muted">Reconnecting clients resume from their last ball and receive missed deliveries in order.</p></li>
            <li className="card step-card"><span className="step-num">3</span><strong>Grounded AI</strong><p className="muted">Commentary, moderation and answers use an LLM with deterministic fallbacks that never block the feed.</p></li>
          </ol>
        </section>
        <div className="two-col">
          <section className="card panel reveal" aria-label="Tech stack">
            <div className="panel-head"><h2>Tech stack</h2></div>
            <ul className="rules-list">
              <li><strong>Server.</strong> Node, Express and TypeScript with WebSockets on the same origin.</li>
              <li><strong>Data.</strong> PostgreSQL through Prisma, with versioned migrations.</li>
              <li><strong>Client.</strong> React and Vite, installable as a PWA with an offline scorecard shell.</li>
              <li><strong>AI.</strong> Gemini and Groq with a template fallback, budgeted so quotas survive match day.</li>
            </ul>
          </section>
          <section className="card panel reveal" aria-label="Honest limitations">
            <div className="panel-head"><h2>Honest limitations</h2></div>
            <ul className="rules-list">
              <li><strong>Simulated data.</strong> The demo match is generated, not a real feed.</li>
              <li><strong>Single instance.</strong> Scaling to many servers needs shared pub sub, designed but not built.</li>
              <li><strong>AI budget.</strong> Not every ball gets a model written line. Fallback lines are labelled.</li>
            </ul>
          </section>
        </div>
        <section className="section reveal" aria-label="Frequently asked questions">
          <div className="section-head"><h2>Frequently asked questions</h2></div>
          {faqBlock(faqs)}
        </section>
      </div>
    </>
  );

  const pageContent = !snapshot || !sb ? null :
    page === 'home' ? homePage :
    page === 'live' ? livePage :
    page === 'scorecard' ? scorecardPage :
    page === 'commentary' ? commentaryPage :
    page === 'predictions' ? predictionsPage :
    page === 'fanzone' ? fanzonePage :
    page === 'ask' ? askPage :
    page === 'teams' ? teamsPage :
    page === 'stats' ? statsPage :
    page === 'fixtures' ? fixturesPage :
    page === 'points' ? pointsPage :
    page === 'stories' ? storiesPage : aboutPage;

  return (
    <div className="app">
      <a className="skip-link" href="#main">Skip to content</a>
      <div className="visually-hidden" aria-live="polite" role="status">{announcement}</div>

      <header className="topbar">
        <div className="topbar-inner">
          <button type="button" className="brand" onClick={() => go('home')} aria-label="Krikbuzz Live home">
            <img src="/icon.svg" alt="" width="38" height="38" />
            <span>
              <span className="brand-name">Krikbuzz <span>Live</span></span>
              <span className="brand-sub">Live cricket match centre</span>
            </span>
          </button>
          <div className="topbar-actions">
            <span className={`conn conn-${conn}`} role="status" aria-label={`Connection: ${connLabel}`}>
              <span className="conn-dot" aria-hidden="true" />{connLabel}
            </span>
            {user ? (<>
              <span className="user-chip" title={user.email}>{user.name}</span>
              <button type="button" className="btn btn-ghost" onClick={logout}>Log out</button>
            </>) : (<>
              <button type="button" className="btn btn-ghost" onClick={() => openAuth('login')}>Log in</button>
              <button type="button" className="btn btn-primary" onClick={() => openAuth('signup')}>Sign up</button>
            </>)}
          </div>
        </div>
        <nav className="main-nav" aria-label="Site pages">
          {PAGES.map((p) => (
            <a key={p.id} href={`#/${p.id}`} className={page === p.id ? 'nav-link nav-on' : 'nav-link'} aria-current={page === p.id ? 'page' : undefined}>{p.label}</a>
          ))}
        </nav>
        {sb && (
          <button type="button" className="score-strip" onClick={() => go('live')} aria-label="Open live match">
            <span className="live-badge"><span className="conn-dot" aria-hidden="true" /> Live</span>
            <strong>{sb.battingTeam}</strong>
            <span className="strip-score">{sb.runs}/{sb.wickets}</span>
            <span className="strip-meta">({sb.overs} overs) · Run rate {fmtRate(sb.runRate)}{sb.target !== null && <> · Target {sb.target}</>}</span>
            <span className="strip-cta">Watch →</span>
          </button>
        )}
      </header>

      {offlineCached && (
        <p className="banner banner-warn" role="status">
          You appear to be offline. Showing the last saved scorecard, live updates resume automatically when you reconnect.
        </p>
      )}

      <main className="layout" id="main">
        {loading && !snapshot && (
          <section className="card state-card" aria-busy="true">
            <div className="skeleton skeleton-title" /><div className="skeleton skeleton-score" /><div className="skeleton skeleton-line" />
            <p className="muted">Loading the live match</p>
          </section>
        )}
        {!loading && loadError && !snapshot && (
          <section className="card state-card">
            <h1>Match unavailable</h1>
            <p className="muted">{loadError}</p>
            <button type="button" className="btn btn-primary" onClick={() => void loadAll()}>Retry</button>
          </section>
        )}
        {pageContent}
      </main>

      <footer className="footer">
        <div className="footer-inner">
          <div>
            <p className="brand-name">Krikbuzz <span>Live</span></p>
            <p className="muted">Every ball. Every fan. Every second. Simulated demo match, real engineering.</p>
          </div>
          <nav className="footer-links" aria-label="All pages">
            {PAGES.map((p) => <a key={p.id} href={`#/${p.id}`}>{p.label}</a>)}
          </nav>
        </div>
      </footer>

      <nav className="tabbar" aria-label="Quick navigation">
        {(['home', 'live', 'predictions', 'fanzone', 'ask'] as Page[]).map((id) => (
          <a key={id} href={`#/${id}`} className={page === id ? 'tab tab-on' : 'tab'} aria-current={page === id ? 'page' : undefined}>
            {PAGES.find((p) => p.id === id)?.label}
          </a>
        ))}
      </nav>

      {authOpen && (
        <div className="modal-overlay" role="presentation" onClick={() => setAuthOpen(false)} onKeyDown={(e) => { if (e.key === 'Escape') setAuthOpen(false); }}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="auth-title" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2 id="auth-title">{authMode === 'login' ? 'Welcome back' : 'Join Krikbuzz Live'}</h2>
              <button type="button" className="btn btn-ghost" aria-label="Close" onClick={() => setAuthOpen(false)}>✕</button>
            </div>
            <div className="auth-toggle" role="group" aria-label="Login or sign up">
              <button type="button" className={authMode === 'login' ? 'toggle-on' : ''} aria-pressed={authMode === 'login'} onClick={() => setAuthMode('login')}>Log in</button>
              <button type="button" className={authMode === 'signup' ? 'toggle-on' : ''} aria-pressed={authMode === 'signup'} onClick={() => setAuthMode('signup')}>Sign up</button>
            </div>
            <form className="auth-form" onSubmit={(e) => void submitAuth(e)}>
              {authMode === 'signup' && (<>
                <label htmlFor="auth-name">Name</label>
                <input id="auth-name" type="text" value={authName} onChange={(e) => setAuthName(e.target.value)} required autoComplete="name" placeholder="Your name" />
              </>)}
              <label htmlFor="auth-email">Email</label>
              <input id="auth-email" type="email" value={authEmail} onChange={(e) => setAuthEmail(e.target.value)} required autoComplete="email" placeholder="you@example.com" />
              <label htmlFor="auth-password">Password</label>
              <input id="auth-password" type="password" value={authPassword} onChange={(e) => setAuthPassword(e.target.value)} required autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'} placeholder="Your password" />
              {authError && <p className="msg msg-err" role="alert">{authError}</p>}
              <button type="submit" className="btn btn-primary btn-block" disabled={authBusy}>
                {authBusy ? 'Please wait' : authMode === 'login' ? 'Log in' : 'Create account'}
              </button>
            </form>
            <div className="demo-box">
              <p className="muted">Just exploring? Use the demo fan account <strong>fan@krikbuzz.live</strong> / <strong>Fan@12345</strong></p>
              <button type="button" className="btn btn-ghost btn-block" onClick={fillDemo}>Fill demo login</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
