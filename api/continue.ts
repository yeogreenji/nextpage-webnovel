/**
 * 넥스트페이지 ✍️ 장편 이어쓰기 — Vercel Serverless Function
 *
 * POST /api/continue
 * {
 *   novel, cast[], nextNo, target, beat, premise[],
 *   recent[{no,title,tail,picked}], memory{picks[],dialogues[]}, dominantTone
 * }
 * 응답: { chapter: { title, place, body[], teaser, choices[{label,hint}] }, model }
 *
 * 모델 우선순위:
 *   1. GEMINI_API_KEY  → gemini-3.5-flash-lite (GEMINI_MODEL 로 교체 가능)
 *   2. OPENAI_API_KEY  → gpt-4o-mini 계열
 * 키가 없으면 200 + { chapter: null } 로 답하고, 화면은 기기 안 집필로 이어 씁니다.
 */

interface ContinueBody {
  novel?: { title?: string; synopsis?: string; genres?: string[] }
  cast?: { name?: string; role?: string; tag?: string; quote?: string }[]
  nextNo?: number
  target?: number
  beat?: string
  premise?: string[]
  recent?: { no?: number; title?: string; tail?: string; picked?: string | null }[]
  memory?: { picks?: string[]; dialogues?: string[] }
  dominantTone?: string
  ledger?: string[]
  stage?: string
  threads?: string[]
  ending?: { name?: string; kicker?: string; last?: string } | null
  narration?: string
  sample?: string
  povName?: string
}

const MAX_BODY_TOKENS = 4096

const LIMIT_PER_WINDOW = 12
const LIMIT_PER_DAY = 120

/* ───────────── 호출 보호 — 같은 사이트에서 온 요청만, IP당 횟수 제한 ─────────────
 * 서버리스 인스턴스 메모리에 세는 1차 방어입니다(인스턴스가 바뀌면 초기화).
 * 로그인·서버 DB를 붙이면 계정 단위 제한으로 바꿉니다.
 */
type Headers = Record<string, string | string[] | undefined>
const WINDOW_MS = 10 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_BODY_BYTES = 24 * 1024
const hits = new Map<string, { windowStart: number; count: number; dayStart: number; dayCount: number }>()

function headerOf(headers: Headers | undefined, name: string): string {
  const value = headers?.[name]
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '')
}

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

/** 같은 사이트(또는 ALLOWED_ORIGINS 에 적힌 주소)에서 온 요청인지 봅니다. */
function allowedOrigin(headers: Headers | undefined): string | null {
  const origin = headerOf(headers, 'origin')
  const source = origin || headerOf(headers, 'referer')
  const sourceHost = hostOf(source)
  if (!sourceHost) return null
  const host = headerOf(headers, 'x-forwarded-host') || headerOf(headers, 'host')
  const extra = (process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((item) => hostOf(item.trim()) || item.trim())
    .filter(Boolean)
  if (sourceHost === host || extra.includes(sourceHost)) return origin || `https://${sourceHost}`
  return null
}

function overLimit(headers: Headers | undefined, now: number = Date.now()): boolean {
  const ip = headerOf(headers, 'x-forwarded-for').split(',')[0].trim() || 'unknown'
  const entry = hits.get(ip) ?? { windowStart: now, count: 0, dayStart: now, dayCount: 0 }
  if (now - entry.windowStart > WINDOW_MS) {
    entry.windowStart = now
    entry.count = 0
  }
  if (now - entry.dayStart > DAY_MS) {
    entry.dayStart = now
    entry.dayCount = 0
  }
  entry.count += 1
  entry.dayCount += 1
  hits.set(ip, entry)
  if (hits.size > 5000) {
    for (const [key, value] of hits) if (now - value.dayStart > DAY_MS) hits.delete(key)
  }
  return entry.count > LIMIT_PER_WINDOW || entry.dayCount > LIMIT_PER_DAY
}

function clamp(value: unknown, length: number): string {
  return typeof value === 'string' ? value.slice(0, length) : ''
}

function list(value: unknown, length: number, count: number): string[] {
  return Array.isArray(value) ? value.slice(-count).map((item) => clamp(item, length)).filter(Boolean) : []
}

function buildPrompt(body: ContinueBody): string {
  const novel = body.novel ?? {}
  const cast = Array.isArray(body.cast) ? body.cast.slice(0, 8) : []
  const recent = Array.isArray(body.recent) ? body.recent.slice(-3) : []
  const premise = list(body.premise, 300, 4)
  const picks = list(body.memory?.picks, 160, 8)
  const dialogues = list(body.memory?.dialogues, 200, 8)
  const nextNo = Number(body.nextNo) || 1
  const target = Number(body.target) || 100
  const genres = Array.isArray(novel.genres) ? novel.genres.join(', ') : ''

  const lines: string[] = []
  lines.push('당신은 한국 웹소설 플랫폼 "넥스트페이지"의 연재 작가입니다.')
  lines.push(`${target}화까지 이어지는 장편의 ${nextNo}화를 새로 씁니다. 독자는 화마다 갈래를 고르며 읽고 있습니다.`)
  lines.push('')
  lines.push(`[작품] ${clamp(novel.title, 120)}`)
  if (genres) lines.push(`[장르] ${clamp(genres, 80)}`)
  lines.push(`[시놉시스] ${clamp(novel.synopsis, 700)}`)
  lines.push('')
  lines.push('[이 작품의 인물 — 이 이름들만 등장시킬 수 있습니다]')
  cast.forEach((character) => {
    lines.push(`- ${clamp(character.name, 40)} / ${clamp(character.role, 100)} / 대표 대사: "${clamp(character.quote, 120)}"`)
  })
  if (premise.length > 0) {
    lines.push('')
    lines.push('[세계관·관계]')
    premise.forEach((item) => lines.push(`- ${item}`))
  }
  if (recent.length > 0) {
    lines.push('')
    lines.push('[직전 화 — 반드시 이어서 쓰세요]')
    recent.forEach((chapter) => {
      lines.push(`- ${chapter.no}화 ${clamp(chapter.title, 60)} / 마지막 문장: ${clamp(chapter.tail, 200)}`)
      if (chapter.picked) lines.push(`  독자가 고른 갈래: ${clamp(chapter.picked, 120)}`)
    })
  }
  const ledger = Array.isArray(body.ledger) ? body.ledger.slice(-60).map((item) => clamp(item, 140)).filter(Boolean) : []
  const threads = Array.isArray(body.threads) ? body.threads.slice(-8).map((item) => clamp(item, 140)).filter(Boolean) : []
  if (body.ending && clamp(body.ending.name, 60)) {
    lines.push('')
    lines.push(`[독자가 닿은 엔딩] ${clamp(body.ending.name, 60)} — ${clamp(body.ending.kicker, 120)}`)
    if (clamp(body.ending.last, 200)) lines.push(`엔딩의 마지막 장면: ${clamp(body.ending.last, 200)}`)
    lines.push('이어쓰기는 이 엔딩 뒤의 이야기입니다.')
  }
  if (ledger.length > 0) {
    lines.push('')
    lines.push('[지금까지의 줄거리 장부 — 여기 적힌 사실과 어긋나게 쓰지 마세요]')
    ledger.forEach((item) => lines.push(`- ${item}`))
  }
  if (threads.length > 0) {
    lines.push('')
    lines.push('[아직 풀리지 않은 복선 — 잊지 말고, 때가 되면 회수하세요]')
    threads.forEach((item) => lines.push(`- ${item}`))
  }
  if (picks.length > 0) {
    lines.push('')
    lines.push('[독자가 지금까지 고른 갈래 — 성격과 관계에 반영]')
    picks.forEach((pick) => lines.push(`- ${pick}`))
  }
  if (dialogues.length > 0) {
    lines.push('')
    lines.push('[독자가 캐릭터와 나눠 소설에 넣은 대사 — 이번 화에서 반드시 회수하세요]')
    dialogues.forEach((line) => lines.push(`- ${line}`))
  }
  lines.push('')
  lines.push(`[이번 화의 씨앗] ${clamp(body.beat, 200) || '새 사건 하나가 관계를 흔든다'}`)
  lines.push(`[독자가 지금까지 끌어온 결] ${clamp(body.dominantTone, 4) || 'A'}`)
  if (clamp(body.stage, 420)) lines.push(`[전체 흐름에서 지금 위치] ${clamp(body.stage, 420)}`)
  const pov = clamp(body.povName, 40)
  lines.push(
    body.narration === 'first'
      ? `[서술 시점] 1인칭 ‘나’${pov ? `(= ${pov})` : ''}. 본편과 같이 ‘나는 …’으로 쓰고, 주인공을 이름으로 부르는 3인칭 서술로 바꾸지 마세요.`
      : `[서술 시점] 3인칭${pov ? ` — 주인공 ${pov}의 이름으로 서술` : ''}. 본편과 같은 시점을 지키고 ‘나는 …’ 서술로 바꾸지 마세요.`,
  )
  if (clamp(body.sample, 320)) lines.push(`[본편 문체 견본 — 문장 길이와 말투를 맞추세요] ${clamp(body.sample, 320)}`)
  lines.push('')
  lines.push('[규칙]')
  lines.push('1. 5~7문단, 반드시 700자 이상 1100자 이하. 한두 줄짜리 문단만 늘어놓지 말고, 장면 묘사와 대사를 섞어 문단마다 3문장 이상 씁니다.')
  lines.push('2. 첫 문단은 직전 화의 마지막 문장을 이어받아 시작합니다. 인물·장소·시간이 갑자기 바뀌지 않게 하세요.')
  lines.push('3. 마지막 문단은 다음 화가 궁금해지는 훅(절단신공)으로 끝냅니다.')
  lines.push('4. 위 인물 목록에 없는 이름을 만들지 마세요. 목록에 없는 사람을 부르거나 대화 상대로 세우지 마세요.')
  lines.push('5. 이번 화에서 고를 갈래 2개를 만듭니다. 서로 다른 결(A=직진·고백·행동, B=유보·관찰·거리두기)이어야 합니다.')
  lines.push('7. 직전 화들과 같은 사건·같은 장면 구도·같은 훅을 되풀이하지 마세요. 이번 화에서 관계나 상황이 한 걸음은 달라져야 합니다.')
  lines.push('9. 씨앗은 방향을 주는 재료입니다. 씨앗이 엔딩이나 줄거리 장부에 이미 있는 사실과 어긋나면 엔딩과 장부를 우선하고, 씨앗을 그 상황에 맞게 바꿔 쓰세요. 이미 쓴 사건을 처음 일어나는 일처럼 되풀이하지 마세요.')
  lines.push('8. summary 에는 이번 화에서 실제로 일어난 일을 한 문장으로, thread 에는 새로 생긴(또는 아직 남은) 복선을 한 문장으로 적습니다. 복선이 없으면 빈 문자열.')
  lines.push('6. 대사는 큰따옴표(“ ”)로 쓰고, 직선 따옴표(")는 쓰지 마세요. 설명·머리말 없이 JSON만 출력합니다.')
  lines.push('')
  lines.push('출력 형식(JSON):')
  lines.push('{"chapter":{"title":"한 줄 제목","place":"요일·시간 · 장소","body":["문단1","문단2"],"teaser":"다음 화 예고 한 줄","summary":"이번 화 요약 한 문장","thread":"남은 복선 한 문장","choices":[{"label":"갈래 A 문장","hint":"한 줄"},{"label":"갈래 B 문장","hint":"한 줄"}]}}')

  return lines.join('\n')
}

/** Gemini 구조화 출력 — 형식이 어긋난 JSON 이 나오지 않도록 스키마를 함께 보냅니다. */
const CHAPTER_SCHEMA = {
  type: 'OBJECT',
  properties: {
    chapter: {
      type: 'OBJECT',
      properties: {
        title: { type: 'STRING' },
        place: { type: 'STRING' },
        body: { type: 'ARRAY', items: { type: 'STRING' } },
        teaser: { type: 'STRING' },
        summary: { type: 'STRING' },
        thread: { type: 'STRING' },
        choices: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: { label: { type: 'STRING' }, hint: { type: 'STRING' } },
            required: ['label', 'hint'],
          },
        },
      },
      required: ['title', 'place', 'body', 'teaser', 'summary', 'choices'],
    },
  },
  required: ['chapter'],
}

async function callGemini(body: ContinueBody): Promise<{ chapter: unknown; model: string } | null> {
  const key = process.env.GEMINI_API_KEY
  if (!key) return null
  const model = process.env.GEMINI_MODEL ?? 'gemini-3.5-flash-lite'
  const prompt = buildPrompt(body)
  // 형식이 어긋나면 한 번 더 시도합니다.
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    // 모델이 붐비거나(503·429) 형식이 어긋나면 잠깐 쉬었다가 다시 시도합니다.
    if (attempt > 1) await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt - 1)))
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: attempt === 1 ? 0.95 : 0.8,
            maxOutputTokens: MAX_BODY_TOKENS,
            responseMimeType: 'application/json',
            responseSchema: CHAPTER_SCHEMA,
          },
        }),
      },
    )
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      console.warn(`[continue] gemini ${model} HTTP ${response.status} (시도 ${attempt}): ${detail.slice(0, 300)}`)
      if (response.status === 400 || response.status === 401 || response.status === 403) return null
      continue
    }
    const data = (await response.json()) as {
      candidates?: { finishReason?: string; content?: { parts?: { text?: string }[] } }[]
    }
    const text = data.candidates?.[0]?.content?.parts?.map((part) => part.text ?? '').join('').trim()
    const parsed = parseJson(text ?? '')
    if (parsed) return { chapter: parsed, model }
    console.warn(
      `[continue] gemini ${model} 응답을 읽지 못함 (시도 ${attempt}) · finishReason=${data.candidates?.[0]?.finishReason ?? '?'} · 길이=${(text ?? '').length} · 앞부분=${(text ?? '').slice(0, 160)} · 끝부분=${(text ?? '').slice(-80)}`,
    )
  }
  return null
}

async function callOpenAI(body: ContinueBody): Promise<{ chapter: unknown; model: string } | null> {
  const key = process.env.OPENAI_API_KEY
  if (!key) return null
  const model = process.env.OPENAI_MODEL ?? 'gpt-4o-mini'
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      temperature: 0.95,
      max_tokens: MAX_BODY_TOKENS,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            '당신은 한국 웹소설 연재 작가입니다. 주어진 인물·세계관·직전 화를 그대로 이어 다음 화를 쓰고, 요청한 JSON만 출력하세요.',
        },
        { role: 'user', content: buildPrompt(body) },
      ],
    }),
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    console.warn(`[continue] openai ${model} HTTP ${response.status}: ${detail.slice(0, 300)}`)
    return null
  }
  const data = (await response.json()) as { choices?: { message?: { content?: string } }[] }
  const parsed = parseJson(data.choices?.[0]?.message?.content ?? '')
  return parsed ? { chapter: parsed, model } : null
}

function parseJson(text: string): unknown {
  if (!text) return null
  const cleaned = text.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  try {
    const value = JSON.parse(cleaned) as { chapter?: unknown }
    return value.chapter ?? value
  } catch {
    const start = cleaned.indexOf('{')
    const end = cleaned.lastIndexOf('}')
    if (start < 0 || end <= start) return null
    try {
      const value = JSON.parse(cleaned.slice(start, end + 1)) as { chapter?: unknown }
      return value.chapter ?? value
    } catch {
      return null
    }
  }
}

export default async function handler(req: unknown, res: unknown): Promise<void> {
  const request = req as { method?: string }
  const response = res as {
    status: (code: number) => { json: (body: unknown) => void }
    setHeader: (name: string, value: string) => void
  }

  const headers = (req as { headers?: Headers }).headers
  const origin = allowedOrigin(headers)
  if (origin) {
    response.setHeader('Access-Control-Allow-Origin', origin)
    response.setHeader('Vary', 'Origin')
  }
  response.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  response.setHeader('Access-Control-Allow-Headers', 'Content-Type')

  if (request.method === 'OPTIONS') {
    response.status(204).json({})
    return
  }
  if (request.method !== 'POST') {
    response.status(405).json({ error: 'POST 요청만 지원합니다' })
    return
  }
  if (!origin) {
    response.status(403).json({ error: '이 사이트 안에서만 쓸 수 있습니다' })
    return
  }
  if (overLimit(headers)) {
    response.status(429).json({ error: '요청이 많습니다. 잠시 뒤 다시 시도해 주세요' })
    return
  }

  let body: ContinueBody = {}
  try {
    body = await new Promise<ContinueBody>((resolve, reject) => {
      const chunks: Buffer[] = []
      const stream = (req as { on?: (event: string, cb: (chunk?: Buffer) => void) => void }).on
      if (typeof stream !== 'function') {
        resolve(body)
        return
      }
      let size = 0
      stream.call(req, 'data', (chunk?: Buffer) => {
        if (!chunk) return
        size += chunk.length
        if (size > MAX_BODY_BYTES) {
          reject(new Error('too large'))
          return
        }
        chunks.push(chunk)
      })
      stream.call(req, 'end', () => {
        try {
          const raw = Buffer.concat(chunks).toString('utf8')
          resolve(raw ? (JSON.parse(raw) as ContinueBody) : {})
        } catch (error) {
          reject(error)
        }
      })
      stream.call(req, 'error', reject)
    })
  } catch {
    response.status(400).json({ error: '본문을 읽지 못했습니다' })
    return
  }

  try {
    const gemini = await callGemini(body)
    if (gemini) {
      response.status(200).json({ chapter: gemini.chapter, model: gemini.model })
      return
    }
    const openai = await callOpenAI(body)
    if (openai) {
      response.status(200).json({ chapter: openai.chapter, model: openai.model })
      return
    }
    response.status(200).json({ chapter: null, model: 'offline' })
  } catch (error) {
    console.warn(`[continue] 실패: ${error instanceof Error ? error.message : String(error)}`)
    response.status(200).json({ chapter: null, model: 'offline' })
  }
}
