import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import { elapsedPercent, paceNote, parsePlace, parseStatus, shorten } from './register'

const NOW = new Date(2026, 10, 13, 10, 0).getTime()
const FIVE_HOUR_RESET = new Date(2026, 10, 13, 15, 20).toISOString()
const WEEK_RESET = new Date(2026, 10, 16, 9, 0).toISOString()
// 5시간 창이 3시간 지나 60%가 흐른 시점. 주간 창은 금 10:00 → 월 09:00 초기화라 97/168(약 58%)이 흘렀다
const IN_TWO_HOURS = new Date(NOW + 2 * 60 * 60 * 1000).toISOString()

const BAND = {
  plugin: 'usage-band',
  component: 'AbovePrompt',
  requestId: 'above-prompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 6,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 6 },
    view: {},
  },
} as const

const measure = (context: number | undefined, fiveHour: number, week: number) => ({
  context: { window: 200000, tokens: context === undefined ? undefined : context * 2000, percent: context },
  rateLimits: [
    { kind: 'seven_day', percentUsed: week, resetsAt: WEEK_RESET },
    { kind: 'five_hour', percentUsed: fiveHour, resetsAt: FIVE_HOUR_RESET },
  ],
  changed: ['context' as const, 'rateLimits' as const],
})

const paced = (context: number, fiveHour: number, week: number) => ({
  ...measure(context, fiveHour, week),
  rateLimits: [
    { kind: 'seven_day', percentUsed: week, resetsAt: WEEK_RESET },
    { kind: 'five_hour', percentUsed: fiveHour, resetsAt: IN_TWO_HOURS },
  ],
})

test('데스크톱 띠에 컨텍스트, 5시간, 주간 순서로 값과 초기화 시각이 나온다', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.measure', (_, e) => ({ changed: e.changed }))

  await $.session.measure(measure(42, 31, 12))

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)

  expect(texts).toEqual(['컨텍스트', '42%', '5시간', '31%', '· 15:20 초기화', '주간', '12%', '· 월 09:00 초기화'])
  expect((await ui.findAll({ type: 'Svg' })).length).toBe(3)
  await ui.unmount()
})

test('70% 이상은 warning, 90% 이상은 error 색으로 숫자를 칠한다', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('ui.toast', () => ({ value: undefined }))

  await $.session.measure(measure(74, 92, 12))

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  expect((await ui.find({ type: 'Text', text: '74%' }))?.props.color).toBe('warning')
  expect((await ui.find({ type: 'Text', text: '92%' }))?.props.color).toBe('error')
  expect((await ui.find({ type: 'Text', text: '12%' }))?.props.color).toBeUndefined()
  await ui.unmount()
})

test('한도가 90%를 넘는 순간 한 번만 토스트를 띄우고, 내려갔다 다시 넘으면 또 띄운다', async ($, on) => {
  const toasts: string[] = []
  on('clock.now', () => ({ value: NOW }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })

  await $.session.measure(measure(40, 91, 12))
  await $.session.measure(measure(45, 93, 12))
  expect(toasts).toEqual(['5시간 한도 90% 넘음 · 15:20 초기화'])

  await $.session.measure(measure(45, 10, 12))
  await $.session.measure(measure(45, 95, 12))
  expect(toasts.length).toBe(2)
})

test('컴팩션 직후처럼 컨텍스트 값이 없으면 그 칸은 – 로 둔다', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.measure', (_, e) => ({ changed: e.changed }))

  await $.session.measure(measure(undefined, 31, 12))

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  expect((await ui.find({ type: 'Text', text: '–' }))?.text).toBe('–')
  await ui.unmount()
})

test('첫 응답 전에는 아무것도 그리지 않는다', async $ => {
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  expect(await ui.keepsBeneath()).toBe(true)
  expect(await ui.find({ type: 'Text' })).toBeUndefined()
  await ui.unmount()
})

test('설문이 띠를 쓰는 동안에는 양보한다', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.measure', (_, e) => ({ changed: e.changed }))

  await $.session.measure(measure(42, 31, 12))

  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, hasSurvey: true }, surface: 'desktop' })

  expect(await ui.keepsBeneath()).toBe(true)
  await ui.unmount()
})

test('터미널에서는 칸 막대로 그린다', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.measure', (_, e) => ({ changed: e.changed }))

  await $.session.measure(measure(50, 31, 12))

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  expect((await ui.find({ type: 'Text', text: '▰▰▰▰▱▱▱▱' }))?.text).toBe('▰▰▰▰▱▱▱▱')
  await ui.unmount()
})

test('세션이 시작되면 현재 사용량으로 띠를 채운다', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({
    value: { startedAt: NOW, context: { window: 200000, tokens: 40000, percent: 20 }, rateLimits: [] },
  }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  expect((await ui.find({ type: 'Text', text: '20%' }))?.text).toBe('20%')
  await ui.unmount()
})

test('git 출력으로 워크트리, 메인 체크아웃, 일반 폴더를 구분한다', async () => {
  const wt = parsePlace(
    '/repo/.claude/worktrees/feat',
    0,
    '/repo/.claude/worktrees/feat\n/repo/.git/worktrees/feat\n/repo/.git\nclaude/feat\n',
  )
  expect(wt).toEqual({ path: '/repo/.claude/worktrees/feat', name: 'feat', branch: 'claude/feat', kind: 'worktree' })

  const main = parsePlace('/repo/src', 0, '/repo\n/repo/.git\n/repo/.git\nmain\n')
  expect(main).toEqual({ path: '/repo', name: 'repo', branch: 'main', kind: 'main' })

  const detached = parsePlace('/repo', 0, '/repo\n/repo/.git\n/repo/.git\nHEAD\n')
  expect(detached.branch).toBeUndefined()

  const folder = parsePlace('/Users/me/code', 128, '')
  expect(folder).toEqual({ path: '/Users/me/code', name: 'code', kind: 'folder' })
})

test('워크트리 이름과 브랜치를 보여주고, 버튼을 누르면 Zed로 그 경로를 연다', async ($, on) => {
  const runs: (readonly string[])[] = []
  on('clock.now', () => ({ value: NOW }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({
    value: { startedAt: NOW, context: { window: 200000 }, rateLimits: [] },
  }))
  on('session.cwd', () => ({ value: '/repo/.claude/worktrees/feat' }))
  on('process.run', (_, e) => {
    runs.push(e.argv)
    const stdout =
      e.argv[0] === 'git'
        ? '/repo/.claude/worktrees/feat\n/repo/.git/worktrees/feat\n/repo/.git\nclaude/feat\n'
        : ''

    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  await $.session.start({ cwd: '/repo/.claude/worktrees/feat', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)

  expect(texts).toEqual(['워크트리', 'feat', 'claude/feat'])
  expect((await ui.find({ type: 'Button', key: 'open-editor' }))?.props.label).toBe('Zed에서 열기')

  await ui.press({ key: 'open-editor' })
  expect(runs.at(-1)).toEqual(['open', '-a', 'Zed', '/repo/.claude/worktrees/feat'])
  await ui.unmount()
})

test('Zed를 열지 못하면 토스트로 알린다', async ($, on) => {
  const toasts: string[] = []
  on('clock.now', () => ({ value: NOW }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200000 }, rateLimits: [] } }))
  on('session.cwd', () => ({ value: '/Users/me/code' }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('process.run', (_, e) => ({
    value: {
      exitCode: e.argv[0] === 'git' ? 128 : 1,
      stdout: '',
      stderr: e.argv[0] === 'git' ? 'not a git repository' : 'Unable to find application named Zed',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }))

  await $.session.start({ cwd: '/Users/me/code', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  expect((await ui.findAll({ type: 'Text' })).map(t => t.text)).toEqual(['폴더', 'code'])
  await ui.press({ key: 'open-editor' })
  expect(toasts).toEqual(['Zed에서 열지 못했습니다: Unable to find application named Zed'])
  await ui.unmount()
})

const standInsForMainCheckout = (on: On, runs: (readonly string[])[]) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200000 }, rateLimits: [] } }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('process.run', (_, e) => {
    runs.push(e.argv)
    const stdout = e.argv[0] === 'git' ? '/repo\n/repo/.git\n/repo/.git\nmain\n' : ''

    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
}

test('설정한 에디터 이름으로 버튼 문구를 만들고 그 앱으로 연다', { options: { editor: 'Visual Studio Code' } }, async ($, on) => {
  const runs: (readonly string[])[] = []
  standInsForMainCheckout(on, runs)

  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  expect((await ui.find({ type: 'Button', key: 'open-editor' }))?.props.label).toBe('Visual Studio Code에서 열기')
  await ui.press({ key: 'open-editor' })
  expect(runs.at(-1)).toEqual(['open', '-a', 'Visual Studio Code', '/repo'])
  await ui.unmount()
})

test('에디터 설정을 비우면 열기 버튼만 숨기고 작업 위치는 그대로 보여준다', { options: { editor: '' } }, async ($, on) => {
  const runs: (readonly string[])[] = []
  standInsForMainCheckout(on, runs)

  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })

    expect(await ui.find({ type: 'Button', key: 'open-editor' })).toBeUndefined()
    expect((await ui.findAll({ type: 'Text' })).map(t => t.text)).toEqual(['메인', 'repo', 'main'])
    await ui.unmount()
  }
})

test('폴더명을 누르면 전체 경로를, 브랜치명을 누르면 브랜치를 복사하고 복사한 값을 알린다', async ($, on) => {
  const copies: { text: string; surface: string | undefined }[] = []
  const toasts: string[] = []
  standInsForMainCheckout(on, [])
  on('ui.copy', (_, e) => {
    copies.push({ text: e.text, surface: e.surface })

    return { value: { isCopied: true } }
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })

  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })

    await ui.press({ key: 'copy-path' })
    await ui.press({ key: 'copy-branch' })
    await ui.unmount()
  }

  expect(copies).toEqual([
    { text: '/repo', surface: 'desktop' },
    { text: 'main', surface: 'desktop' },
    { text: '/repo', surface: 'terminal' },
    { text: 'main', surface: 'terminal' },
  ])
  expect(toasts).toEqual(['경로 복사됨 · /repo', '브랜치 복사됨 · main', '경로 복사됨 · /repo', '브랜치 복사됨 · main'])
})

test('복사하지 못하면 이유를 토스트로 알린다', async ($, on) => {
  const toasts: string[] = []
  standInsForMainCheckout(on, [])
  on('ui.copy', () => ({ value: { isCopied: false, reason: 'no-clipboard' } }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })

  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'copy-branch' })
  expect(toasts).toEqual(['브랜치를 복사하지 못했습니다: 클립보드에 쓸 수 없음'])
  await ui.unmount()
})

test('폴더명·브랜치명 버튼에는 이름만 보이고 복사 문구를 붙이지 않는다', async ($, on) => {
  standInsForMainCheckout(on, [])

  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })

    expect((await ui.find({ type: 'Button', key: 'copy-path' }))?.props.label).toBe('repo')
    expect((await ui.find({ type: 'Button', key: 'copy-branch' }))?.props.label).toBe('main')
    expect((await ui.findAll({ type: 'Text' })).map(t => t.text)).toEqual(['메인', 'repo', 'main'])
    await ui.unmount()
  }
})

test('긴 이름은 앞뒤를 남기고 가운데를 … 로 줄인다', () => {
  expect(shorten('feat')).toBe('feat')
  expect(shorten('a'.repeat(24))).toBe('a'.repeat(24))
  expect(shorten('chemistry-pricing-plan-ja-review-mypage-plan-9a1229')).toBe('chemistry-pr…plan-9a1229')
  expect(Array.from(shorten('가'.repeat(40))).length).toBe(24)
})

test('폴더명·브랜치명이 길면 줄여서 보여주고, 누르면 전체 값을 복사한다', async ($, on) => {
  const path = '/repo/.claude/worktrees/chemistry-pricing-plan-ja-review-mypage-plan-9a1229'
  const branch = 'feature/chemistry-pricing-plan-ja-review-mypage-plan'
  const copies: string[] = []
  on('clock.now', () => ({ value: NOW }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200000 }, rateLimits: [] } }))
  on('session.cwd', () => ({ value: path }))
  on('process.run', (_, e) => {
    const stdout = e.argv[0] === 'git' ? `${path}\n/repo/.git/worktrees/x\n/repo/.git\n${branch}\n` : ''

    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.copy', (_, e) => {
    copies.push(e.text)

    return { value: { isCopied: true } }
  })
  on('ui.toast', () => ({ value: undefined }))

  await $.session.start({ cwd: path, surface: 'desktop', isInteractive: true })

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })

    expect((await ui.findAll({ type: 'Text' })).map(t => t.text)).toEqual([
      '워크트리',
      'chemistry-pr…plan-9a1229',
      'feature/chem…mypage-plan',
    ])
    await ui.press({ key: 'copy-path' })
    await ui.press({ key: 'copy-branch' })
    await ui.unmount()
  }

  expect(copies).toEqual([path, branch, path, branch])
})

test('브랜치명은 흐리게, 폴더명은 진하게 그린다', async ($, on) => {
  standInsForMainCheckout(on, [])

  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })

    expect((await ui.find({ type: 'Button', key: 'copy-branch' }))?.props.dimColor).toBe(true)
    expect((await ui.find({ type: 'Button', key: 'copy-path' }))?.props.dimColor).toBeUndefined()
    await ui.unmount()
  }
})

test('복사 응답이 없으면 실패로 단정하지 않고 확인하지 못했다고 알린다', async ($, on) => {
  const toasts: string[] = []
  standInsForMainCheckout(on, [])
  on('ui.copy', () => ({ value: { isCopied: false, reason: 'unanswered' } }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })

  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await ui.press({ key: 'copy-branch' })
  expect(toasts).toEqual(['브랜치 복사 여부를 확인하지 못했습니다 · main'])
  await ui.unmount()
})

test('초기화 시각으로 한도 창이 지난 비율을 구한다', () => {
  expect(Math.round(elapsedPercent('five_hour', IN_TWO_HOURS, NOW) ?? -1)).toBe(60)
  expect(Math.round(elapsedPercent('seven_day', WEEK_RESET, NOW) ?? -1)).toBe(58)
  expect(elapsedPercent('five_hour', new Date(NOW - 1000).toISOString(), NOW)).toBe(100)
  expect(elapsedPercent('five_hour', new Date(NOW + 6 * 60 * 60 * 1000).toISOString(), NOW)).toBe(0)
  expect(elapsedPercent('spend_limit', IN_TWO_HOURS, NOW)).toBeUndefined()
  expect(elapsedPercent('five_hour', undefined, NOW)).toBeUndefined()
  expect(elapsedPercent('five_hour', 'not-a-date', NOW)).toBeUndefined()
})

test('데스크톱 한도 막대에 창이 지난 지점을 눈금으로 긋는다', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.measure', (_, e) => ({ changed: e.changed }))

  await $.session.measure(paced(42, 31, 12))

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const bars = await ui.findAll({ type: 'Svg' })
  const sources = bars.map(b => String(b.props.source))

  expect(bars.map(b => b.props.alt)).toEqual(['컨텍스트 42%', '5시간 31% · 기간 60% 지남', '주간 12% · 기간 58% 지남'])
  // 컨텍스트에는 기간이 없어 눈금도, 눈금 양옆을 비우는 mask도 없다
  expect(sources.map(s => /<rect x="[\d.]+" y="0"/.test(s))).toEqual([false, true, true])
  expect(sources.map(s => /<g mask="url\(#pace-gap-[\d-]+\)">/.test(s))).toEqual([false, true, true])

  // 눈금 가운데가 56px 막대의 60% 지점(33.6)에 온다
  const tick = sources[1]?.match(/<rect x="([\d.]+)" y="0" width="([\d.]+)"/)
  const center = Number(tick?.[1]) + Number(tick?.[2]) / 2

  expect(Math.abs(center - 33.6)).toBeLessThan(0.1)
  await ui.unmount()
})

test('터미널 한도 막대에는 창이 지난 칸 사이에 | 를 넣는다', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.measure', (_, e) => ({ changed: e.changed }))

  await $.session.measure(paced(50, 31, 12))

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)

  // 컨텍스트는 그대로 8칸, 5시간은 60%(5번째 칸 뒤), 주간은 58%(5번째 칸 뒤)
  expect(texts).toContain('▰▰▰▰▱▱▱▱')
  expect(texts).toContain('▰▰▱▱▱|▱▱▱')
  expect(texts).toContain('▰▱▱▱▱|▱▱▱')
  await ui.unmount()
})

test('지금까지의 속도로 한도에 닿을 시각을 어림한다', () => {
  // 5시간 창이 3시간 지나 65%면 남은 35%에 약 1시간 37분이 걸려 초기화(12:00) 전에 닿는다
  expect(paceNote('five_hour', 65, IN_TWO_HOURS, NOW)).toBe('이 속도면 11:36쯤 한도 도달')
  expect(paceNote('five_hour', 31, IN_TWO_HOURS, NOW)).toBe('이 속도면 초기화까지 여유 있음')
  // 주간 창이 97시간 지나 80%면 24시간 15분 뒤인 토요일에 닿는다
  expect(paceNote('seven_day', 80, WEEK_RESET, NOW)).toBe('이 속도면 토 10:15쯤 한도 도달')
  expect(paceNote('seven_day', 100, WEEK_RESET, NOW)).toBe('한도에 닿음')
  expect(paceNote('five_hour', 0, IN_TWO_HOURS, NOW)).toBe('이 속도면 초기화까지 여유 있음')
  expect(paceNote('spend_limit', 50, IN_TWO_HOURS, NOW)).toBeUndefined()
  expect(paceNote('five_hour', 50, undefined, NOW)).toBeUndefined()
})

test('데스크톱 막대에 마우스를 올리면 사용률, 지난 기간, 도달 예상을 툴팁으로 보여준다', async ($, on) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.measure', (_, e) => ({ changed: e.changed }))

  const titles = async () => {
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
    const bars = await ui.findAll({ type: 'Svg' })

    // <title> 툴팁은 isInteractive로 그릴 때만 뜬다
    expect(bars.map(b => b.props.isInteractive)).toEqual([true, true, true])

    const found = bars.map(b => String(b.props.source).match(/<title>(.*?)<\/title>/)?.[1])
    await ui.unmount()

    return found
  }

  await $.session.measure(paced(42, 65, 12))
  expect(await titles()).toEqual([
    '컨텍스트 42% 사용',
    '5시간 65% 사용 · 기간 60% 지남 · 이 속도면 11:36쯤 한도 도달',
    '주간 12% 사용 · 기간 58% 지남 · 이 속도면 초기화까지 여유 있음',
  ])

  await $.session.measure(measure(undefined, 31, 12))
  expect((await titles())[0]).toBe('컨텍스트 사용률 모름')
})

test('git status 출력에서 커밋 안 한 파일 수와 업스트림보다 앞선 커밋 수를 읽는다', () => {
  const tracked = parseStatus(
    '# branch.oid abc\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +2 -1\n' +
      '1 .M N... 100644 100644 100644 a b src/a.ts\n' +
      '2 R. N... 100644 100644 100644 a b R100 src/new.ts\tsrc/old.ts\n' +
      'u UU N... 100644 100644 100644 100644 a b c src/c.ts\n' +
      '? notes.md\n',
  )
  expect(tracked).toEqual({ changes: 4, ahead: 2, isOnBranch: true })

  // 업스트림이 없으면(아직 푸시 안 한 새 브랜치) 앞선 수를 모른다
  expect(parseStatus('# branch.oid abc\n# branch.head feature/x\n')).toEqual({ changes: 0, ahead: undefined, isOnBranch: true })
  expect(parseStatus('# branch.oid abc\n# branch.head (detached)\n? a\n')).toEqual({ changes: 1, ahead: undefined, isOnBranch: false })
})

type GitAnswers = { status: string; remote: string; unpushed: string }

const standInsForGit = (on: On, answers: GitAnswers, runs: (readonly string[])[] = []) => {
  on('clock.now', () => ({ value: NOW }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200000 }, rateLimits: [] } }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('process.run', (_, e) => {
    runs.push(e.argv)
    const a = e.argv
    const stdout = a.includes('rev-parse')
      ? '/repo\n/repo/.git\n/repo/.git\nmain\n'
      : a.includes('status')
        ? answers.status
        : a.includes('remote')
          ? answers.remote
          : a.includes('rev-list')
            ? answers.unpushed
            : ''

    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
}

const TRACKED_DIRTY = '# branch.oid abc\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +2 -0\n1 .M x a\n1 M. x b\n? c\n'
const TRACKED_CLEAN = '# branch.oid abc\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +0 -0\n'

test('브랜치 옆에 커밋 안 한 파일 수(●)와 푸시 안 한 커밋 수(↑)를 표시한다', async ($, on) => {
  const runs: (readonly string[])[] = []
  standInsForGit(on, { status: TRACKED_DIRTY, remote: 'origin\n', unpushed: '' }, runs)

  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })

    expect((await ui.findAll({ type: 'Text' })).map(t => t.text)).toEqual(['메인', 'repo', 'main', '●3 ↑2'])
    await ui.unmount()
  }

  // 사용자가 터미널에서 돌리는 git과 index.lock을 다투지 않게 잠금 없이 읽는다
  expect(runs).toContainEqual(['git', '--no-optional-locks', 'status', '--porcelain=v2', '--branch'])
})

test('업스트림이 없는 새 브랜치는 어느 원격에도 없는 커밋 수를 푸시 안 한 수로 센다', async ($, on) => {
  standInsForGit(on, { status: '# branch.oid abc\n# branch.head main\n', remote: 'origin\n', unpushed: '1\n' })

  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  expect((await ui.findAll({ type: 'Text' })).map(t => t.text)).toEqual(['메인', 'repo', 'main', '↑1'])
  await ui.unmount()
})

test('원격이 없는 저장소와 깨끗한 작업 트리에는 아무 표시도 붙이지 않는다', async ($, on) => {
  standInsForGit(on, { status: '# branch.oid abc\n# branch.head main\n', remote: '', unpushed: '7\n' })

  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  expect((await ui.findAll({ type: 'Text' })).map(t => t.text)).toEqual(['메인', 'repo', 'main'])
  await ui.unmount()
})

test('턴이 끝나면 git 상태를 다시 읽어, 커밋하고 푸시한 뒤에는 표시를 지운다', async ($, on) => {
  const answers: GitAnswers = { status: TRACKED_DIRTY, remote: 'origin\n', unpushed: '' }
  standInsForGit(on, answers)

  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })
  answers.status = TRACKED_CLEAN
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })

  expect((await ui.findAll({ type: 'Text' })).map(t => t.text)).toEqual(['메인', 'repo', 'main'])
  await ui.unmount()
})
