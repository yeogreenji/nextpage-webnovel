import { SEASON_PLANS_A } from './season-plans-a'
import { SEASON_PLANS_B } from './season-plans-b'

/** 한 부 = [부 제목, 이 부의 목표, 씨앗 4개, 부 마지막 반전] */
export type SeasonPart = readonly [title: string, goal: string, beats: readonly string[], turn: string]

/** 모든 작품의 이어쓰기 목표 화수 */
export const SEASON_TARGET = 200

/** 작품별 200화 줄거리 설계 — 정적 아크(6화·22화) 다음 화부터 200화까지를 6부로 나눕니다. */
export const SEASON_PLANS: Record<string, readonly SeasonPart[]> = {
  ...SEASON_PLANS_A,
  ...SEASON_PLANS_B,
}

export interface SeasonPosition {
  /** 몇 번째 부인지 (1부터) — 정적 아크 뒤의 부 번호 */
  partNo: number
  partCount: number
  title: string
  goal: string
  from: number
  to: number
  /** 이번 화가 붙드는 씨앗(또는 부 마지막 반전) */
  beat: string
  /** 그 씨앗 안에서 몇 번째 화인지 / 그 씨앗에 배정된 화수 */
  step: number
  span: number
  isTurn: boolean
  isFinale: boolean
}

/** 화 번호로 지금 어느 부의 어느 씨앗을 쓰고 있는지 찾습니다. */
export function seasonPosition(novelId: string, base: number, no: number, target: number = SEASON_TARGET): SeasonPosition | null {
  const plan = SEASON_PLANS[novelId]
  if (!plan || plan.length === 0 || no <= base || target <= base) return null
  const total = target - base
  const clamped = Math.min(no, target)
  const offset = clamped - base - 1
  const partIndex = Math.min(plan.length - 1, Math.floor((offset * plan.length) / total))
  const partStart = Math.ceil((partIndex * total) / plan.length)
  const partEnd = Math.ceil(((partIndex + 1) * total) / plan.length) - 1
  const [title, goal, beats, turn] = plan[partIndex]
  const units = [...beats, turn]
  const length = partEnd - partStart + 1
  const inPart = offset - partStart
  const unitIndex = Math.min(units.length - 1, Math.floor((inPart * units.length) / length))
  const unitStart = Math.ceil((unitIndex * length) / units.length)
  const unitEnd = Math.ceil(((unitIndex + 1) * length) / units.length) - 1
  return {
    partNo: partIndex + 1,
    partCount: plan.length,
    title,
    goal,
    from: base + 1 + partStart,
    to: base + 1 + partEnd,
    beat: units[unitIndex],
    step: inPart - unitStart + 1,
    span: unitEnd - unitStart + 1,
    isTurn: unitIndex === units.length - 1,
    isFinale: clamped >= target,
  }
}

/** AI 프롬프트에 넣는 ‘지금 위치’ 한 줄 */
export function seasonStage(position: SeasonPosition, target: number = SEASON_TARGET): string {
  const where = `${position.partNo}부 ‘${position.title}’(${position.from}~${position.to}화, 전체 ${target}화) — 이 부의 목표: ${position.goal}.`
  if (position.isFinale) return `${where} 지금은 최종화다. 남은 복선을 모두 닫고 이야기를 끝맺는다.`
  let phase: string
  if (position.isTurn) {
    phase =
      position.step >= position.span
        ? '이번 화 마지막에 이 반전을 터뜨리고 부를 닫는다'
        : '부의 마지막 반전으로 가는 길이다. 반전의 징조를 깔되 아직 터뜨리지 않는다'
  } else if (position.step <= 1) phase = '이 씨앗을 처음 꺼내는 화다'
  else if (position.step >= position.span) phase = '이 씨앗을 한 번 매듭짓고, 다음 일로 넘어갈 문을 연다'
  else phase = '이 씨앗이 꼬이고 번지는 화다. 아직 풀지 않는다'
  return `${where} 이번 씨앗은 ${position.span}화에 걸쳐 쓰며 지금은 그 ${position.step}번째 화 — ${phase}.`
}
