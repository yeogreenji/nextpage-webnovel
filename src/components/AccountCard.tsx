import { useEffect, useState } from 'react'
import { currentAccount, onAccountChange, pushState, requestLoginLink, signOut } from '../lib/account'
import type { AccountSession } from '../lib/account'

const FAILURE_TEXT = {
  rate: '지금은 로그인 메일을 더 보낼 수 없어요. 잠시 뒤 다시 시도해 주세요.',
  'invalid-email': '이메일 주소를 다시 확인해 주세요.',
  network: '연결이 끊겼어요. 잠시 뒤 다시 시도해 주세요.',
  server: '로그인 메일을 보내지 못했어요. 잠시 뒤 다시 시도해 주세요.',
} as const

/**
 * 계정 카드 — 이메일로 로그인 링크를 받아 로그인하고, 읽기 기록을 계정에 보관합니다.
 * 비밀번호가 없습니다. 메일의 링크를 누르면 이 사이트로 돌아와 로그인됩니다.
 */
export function AccountCard() {
  const [account, setAccount] = useState<AccountSession | null>(() => currentAccount())
  const [email, setEmail] = useState('')
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle')
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => onAccountChange(setAccount), [])

  if (account) {
    return (
      <section className="card p-5 mt-4" data-testid="account-card">
        <h2 className="text-[15px] font-extrabold">내 계정</h2>
        <p className="mt-2 text-[13px] leading-relaxed" style={{ color: 'var(--ink-soft)' }}>
          <b>{account.email}</b> 계정으로 로그인했습니다. 읽던 자리, 고른 갈래, 이어 쓴 화, 지갑이 계정에
          보관되어 다른 기기에서도 이어집니다.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={async () => {
              const ok = await pushState()
              setMessage(ok ? '지금 기록을 계정에 보관했어요.' : '보관하지 못했어요. 잠시 뒤 다시 시도해 주세요.')
            }}
          >
            지금 보관하기
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              signOut()
              setMessage('로그아웃했어요. 이 기기의 기록은 그대로 남아 있습니다.')
            }}
          >
            로그아웃
          </button>
        </div>
        {message && (
          <p className="mt-2 text-[12px]" role="status" style={{ color: 'var(--ink-mute)' }}>
            {message}
          </p>
        )}
      </section>
    )
  }

  return (
    <section className="card p-5 mt-4" data-testid="account-card">
      <h2 className="text-[15px] font-extrabold">로그인하고 이어 읽기</h2>
      <p className="mt-2 text-[13px] leading-relaxed" style={{ color: 'var(--ink-soft)' }}>
        로그인하면 읽던 자리와 고른 갈래, 이어 쓴 화가 계정에 보관되어 기기를 바꿔도 이어집니다.
        비밀번호 없이, 이메일로 받은 링크를 누르면 로그인됩니다.
      </p>
      {state === 'sent' ? (
        <p className="mt-3 text-[13px] font-bold" role="status">
          {email} 로 로그인 링크를 보냈어요. 메일의 링크를 이 기기에서 눌러 주세요.
        </p>
      ) : (
        <form
          className="mt-3 flex flex-wrap gap-2"
          onSubmit={async (event) => {
            event.preventDefault()
            if (state === 'sending') return
            setState('sending')
            setMessage(null)
            const result = await requestLoginLink(email)
            if (result.ok) {
              setState('sent')
            } else {
              setState('idle')
              setMessage(FAILURE_TEXT[result.failure])
            }
          }}
        >
          <input
            type="email"
            inputMode="email"
            autoComplete="email"
            required
            className="input flex-1 min-w-[200px]"
            placeholder="이메일 주소"
            aria-label="이메일 주소"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <button type="submit" className="btn btn-primary btn-sm" disabled={state === 'sending'}>
            {state === 'sending' ? '보내는 중…' : '로그인 링크 받기'}
          </button>
        </form>
      )}
      {message && (
        <p className="mt-2 text-[12px]" role="alert" style={{ color: 'var(--ink-mute)' }}>
          {message}
        </p>
      )}
    </section>
  )
}
