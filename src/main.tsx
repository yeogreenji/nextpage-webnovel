import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'
import { consumeLoginRedirect, currentAccount, pullState, startAutoSync } from './lib/account'
import pretendardUrl from './assets/fonts/PretendardVariable.woff2?url'
import notoSerif400Url from './assets/fonts/NotoSerifKR-400.woff2?url'
import notoSerif700Url from './assets/fonts/NotoSerifKR-700.woff2?url'
import maruburiUrl from './assets/fonts/MaruBuri-Regular.woff2?url'
import maruburiBoldUrl from './assets/fonts/MaruBuri-Bold.woff2?url'

/**
 * 본문 폰트를 앱이 직접 불러옵니다.
 * — 배포 경로(base)가 달라져도 Vite가 만든 실제 파일 경로를 쓰므로 폰트가 깨지지 않습니다.
 * — Pretendard(고딕)가 기본, 명조는 Noto Serif KR, 마루부리는 MaruBuri 로 읽습니다.
 * — MaruBuri 는 네이버 한글한글아름답게 배포 서체(SIL Open Font License 1.1)입니다.
 */
const fontFace = `
@font-face{font-family:'Pretendard Variable';font-weight:45 920;font-style:normal;font-display:swap;src:url('${pretendardUrl}') format('woff2-variations')}
@font-face{font-family:'Noto Serif KR';font-weight:400;font-style:normal;font-display:swap;src:url('${notoSerif400Url}') format('woff2')}
@font-face{font-family:'Noto Serif KR';font-weight:700;font-style:normal;font-display:swap;src:url('${notoSerif700Url}') format('woff2')}
@font-face{font-family:'MaruBuri';font-weight:400;font-style:normal;font-display:swap;src:url('${maruburiUrl}') format('woff2')}
@font-face{font-family:'MaruBuri';font-weight:700;font-style:normal;font-display:swap;src:url('${maruburiBoldUrl}') format('woff2')}
`
const fontStyle = document.createElement('style')
fontStyle.textContent = fontFace
document.head.appendChild(fontStyle)

const container = document.getElementById('root')
if (!container) throw new Error('root element not found')

/**
 * 화면을 그리기 전에 계정 상태를 맞춥니다.
 * — 로그인 링크로 돌아왔으면 로그인하고, 계정에 보관된 읽기 기록을 가져옵니다.
 * — 계정 쪽 기록을 가져오는 데 2초 넘게 걸리면 먼저 그리고, 늦게 도착하면 한 번 새로 그립니다.
 */
async function bootstrap() {
  startAutoSync()
  try {
    await consumeLoginRedirect()
    if (currentAccount()) {
      const pulling = pullState()
      const first = await Promise.race([
        pulling,
        new Promise<'late'>((resolve) => setTimeout(() => resolve('late'), 2000)),
      ])
      if (first === 'late') {
        void pulling.then((result) => {
          if (result === 'applied') window.location.reload()
        })
      }
    }
  } catch {
    // 계정 연결에 실패해도 이 기기의 기록으로 그대로 읽을 수 있습니다.
  }
  createRoot(container as HTMLElement).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}

void bootstrap()
