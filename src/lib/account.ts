/**
 * 계정과 기기 간 이어 읽기 — Supabase Auth(이메일 로그인 링크) + reader_state 테이블.
 * — 로그인하면 이 기기에 쌓인 읽기 기록(진행·선택·이어쓴 화·지갑·서재)을 계정에 보관하고,
 *   다른 기기에서 로그인하면 그대로 이어집니다.
 * — 작품 원고 캐시(np.novels·np.episodes)는 올리지 않습니다.
 * — 아래 주소와 키는 공개용(publishable)입니다. 행 단위 보안(RLS)으로 본인 행만 읽고 씁니다.
 */
const SUPABASE_URL = 'https://xeivpjabanvhvnkqlhal.supabase.co'
const SUPABASE_KEY = 'sb_publishable_hEAypo3DX0l3a_oLUjxCfQ_0I0-JW4E'

/**
 * 로그인 화면을 독자에게 보일지 여부.
 * Supabase 대시보드의 Authentication → URL Configuration → Site URL 을 서비스 주소로 맞춘 뒤 true 로 바꿉니다.
 * (그 전에는 로그인 메일의 링크가 서비스 주소로 돌아오지 못합니다.)
 */
export const ACCOUNT_READY = false

const SESSION_KEY = 'np.auth.v1'
const SYNC_AT_KEY = 'np.sync.at'
/** 계정에 올리지 않는 항목 */
const LOCAL_ONLY = new Set([SESSION_KEY, SYNC_AT_KEY, 'np.novels.v1', 'np.episodes.v1', 'np.seed.version.v1'])

export interface AccountSession {
  accessToken: string
  refreshToken: string
  /** 만료 시각(ms) */
  expiresAt: number
  userId: string
  email: string
}

export type AccountFailure = 'rate' | 'invalid-email' | 'network' | 'server'

function readSession(): AccountSession | null {
  try {
    const raw = window.localStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const value = JSON.parse(raw) as AccountSession
    return value && value.accessToken && value.userId ? value : null
  } catch {
    return null
  }
}

function writeSession(session: AccountSession | null) {
  try {
    if (session) window.localStorage.setItem(SESSION_KEY, JSON.stringify(session))
    else window.localStorage.removeItem(SESSION_KEY)
  } catch {
    // 저장소를 쓸 수 없으면 이번 화면에서만 로그인 상태가 유지됩니다.
  }
  listeners.forEach((listener) => listener(session))
}

const listeners = new Set<(session: AccountSession | null) => void>()

/** 로그인 상태가 바뀔 때 알립니다. */
export function onAccountChange(listener: (session: AccountSession | null) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function currentAccount(): AccountSession | null {
  return readSession()
}

function authHeaders(token?: string): Record<string, string> {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${token ?? SUPABASE_KEY}`,
    'Content-Type': 'application/json',
  }
}

/** 이메일로 로그인 링크를 보냅니다. 처음 쓰는 이메일이면 계정이 만들어집니다. */
export async function requestLoginLink(email: string): Promise<{ ok: true } | { ok: false; failure: AccountFailure }> {
  const address = email.trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) return { ok: false, failure: 'invalid-email' }
  try {
    const redirect = `${window.location.origin}${window.location.pathname}`
    const response = await fetch(`${SUPABASE_URL}/auth/v1/otp?redirect_to=${encodeURIComponent(redirect)}`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ email: address, create_user: true }),
    })
    if (response.ok) return { ok: true }
    return { ok: false, failure: response.status === 429 ? 'rate' : response.status === 422 ? 'invalid-email' : 'server' }
  } catch {
    return { ok: false, failure: 'network' }
  }
}

function sessionFrom(data: {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  user?: { id?: string; email?: string }
}): AccountSession | null {
  if (!data.access_token || !data.refresh_token || !data.user?.id) return null
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    userId: data.user.id,
    email: data.user.email ?? '',
  }
}

/**
 * 로그인 링크를 누르고 돌아왔을 때 주소의 #access_token=… 을 읽어 로그인합니다.
 * 화면 라우터(#/…)보다 먼저 불러야 합니다. 로그인했으면 true.
 */
export async function consumeLoginRedirect(): Promise<boolean> {
  const hash = window.location.hash
  if (!hash.startsWith('#access_token=') && !hash.includes('&access_token=') && !hash.startsWith('#error=')) return false
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/shelf`)
  const accessToken = params.get('access_token')
  const refreshToken = params.get('refresh_token')
  if (!accessToken || !refreshToken) return false
  try {
    const response = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: authHeaders(accessToken) })
    if (!response.ok) return false
    const user = (await response.json()) as { id?: string; email?: string }
    const session = sessionFrom({
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in: Number(params.get('expires_in')) || 3600,
      user,
    })
    if (!session) return false
    writeSession(session)
    return true
  } catch {
    return false
  }
}

/** 만료가 가까우면 토큰을 갱신하고, 쓸 수 있는 세션을 돌려줍니다. */
async function freshSession(): Promise<AccountSession | null> {
  const session = readSession()
  if (!session) return null
  if (session.expiresAt - Date.now() > 60_000) return session
  try {
    const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ refresh_token: session.refreshToken }),
    })
    if (!response.ok) {
      // 갱신 토큰이 더는 유효하지 않으면 로그아웃 상태로 돌립니다.
      if (response.status === 400 || response.status === 401) writeSession(null)
      return null
    }
    const next = sessionFrom((await response.json()) as Parameters<typeof sessionFrom>[0])
    if (!next) return null
    writeSession(next)
    return next
  } catch {
    return null
  }
}

export function signOut() {
  const session = readSession()
  if (session) {
    void fetch(`${SUPABASE_URL}/auth/v1/logout`, { method: 'POST', headers: authHeaders(session.accessToken) }).catch(
      () => undefined,
    )
  }
  writeSession(null)
}

/* ───────────────────────── 읽기 기록 보관 ───────────────────────── */

function collectLocal(): Record<string, string> {
  const data: Record<string, string> = {}
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index)
    if (!key || !key.startsWith('np.') || LOCAL_ONLY.has(key)) continue
    const value = window.localStorage.getItem(key)
    if (value !== null) data[key] = value
  }
  return data
}

/** 이 기기의 읽기 기록을 계정에 올립니다. */
export async function pushState(): Promise<boolean> {
  const session = await freshSession()
  if (!session) return false
  const updatedAt = new Date().toISOString()
  try {
    const response = await fetch(`${SUPABASE_URL}/rest/v1/reader_state?on_conflict=user_id`, {
      method: 'POST',
      headers: { ...authHeaders(session.accessToken), Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ user_id: session.userId, data: collectLocal(), updated_at: updatedAt }),
    })
    if (!response.ok) return false
    rawSet(SYNC_AT_KEY, updatedAt)
    return true
  } catch {
    return false
  }
}

/**
 * 계정에 보관된 읽기 기록을 가져옵니다.
 * — 계정 쪽이 더 최신이면 이 기기에 덮어쓰고 'applied' 를 돌려줍니다(화면을 새로 그려야 합니다).
 * — 계정에 기록이 없으면 이 기기의 기록을 올립니다.
 */
export async function pullState(): Promise<'applied' | 'pushed' | 'same' | 'failed'> {
  const session = await freshSession()
  if (!session) return 'failed'
  try {
    const response = await fetch(
      `${SUPABASE_URL}/rest/v1/reader_state?user_id=eq.${session.userId}&select=data,updated_at`,
      { headers: authHeaders(session.accessToken) },
    )
    if (!response.ok) return 'failed'
    const rows = (await response.json()) as { data?: Record<string, string>; updated_at?: string }[]
    const row = rows[0]
    if (!row || !row.data || Object.keys(row.data).length === 0) return (await pushState()) ? 'pushed' : 'failed'
    const localAt = window.localStorage.getItem(SYNC_AT_KEY)
    if (localAt && row.updated_at && new Date(localAt).getTime() >= new Date(row.updated_at).getTime()) return 'same'
    for (const [key, value] of Object.entries(row.data)) {
      if (key.startsWith('np.') && !LOCAL_ONLY.has(key) && typeof value === 'string') rawSet(key, value)
    }
    if (row.updated_at) rawSet(SYNC_AT_KEY, row.updated_at)
    return 'applied'
  } catch {
    return 'failed'
  }
}

/* ───────────────────────── 자동 보관 ───────────────────────── */

let originalSetItem: ((key: string, value: string) => void) | null = null
let pushTimer: ReturnType<typeof setTimeout> | null = null

/** 자동 보관 훅을 거치지 않고 저장합니다(가져온 기록을 쓸 때). */
function rawSet(key: string, value: string) {
  try {
    if (originalSetItem) originalSetItem.call(window.localStorage, key, value)
    else window.localStorage.setItem(key, value)
  } catch {
    // 무시
  }
}

function schedulePush() {
  if (!readSession()) return
  if (pushTimer) clearTimeout(pushTimer)
  pushTimer = setTimeout(() => {
    pushTimer = null
    void pushState()
  }, 4000)
}

/**
 * 로그인 중에는 읽기 기록이 바뀔 때마다 잠시 뒤 계정에 올립니다.
 * 앱을 시작할 때 한 번만 부릅니다.
 */
export function startAutoSync() {
  if (originalSetItem || typeof window === 'undefined') return
  const storage = window.localStorage
  originalSetItem = Storage.prototype.setItem
  const setItem = originalSetItem
  Storage.prototype.setItem = function patched(this: Storage, key: string, value: string) {
    setItem.call(this, key, value)
    if (this === storage && key.startsWith('np.') && !LOCAL_ONLY.has(key)) schedulePush()
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && pushTimer) {
      clearTimeout(pushTimer)
      pushTimer = null
      void pushState()
    }
  })
}
