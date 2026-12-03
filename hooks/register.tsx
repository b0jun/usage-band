import { atom, read, update } from 'claude-code'
import type { CoreEngineInterface, Register, SessionRateLimit, UiPressArgument } from 'claude-code'

import type { Limit, Place, Snapshot } from '../types'

const snapshot = atom({ plugin: 'usage-band', key: 'snapshot' } as const, null)
const alerted = atom({ plugin: 'usage-band', key: 'alerted' } as const, [])
const place = atom({ plugin: 'usage-band', key: 'place' } as const, null)

const DEFAULT_EDITOR = 'Zed'
const PLACE_LABEL = { worktree: '워크트리', main: '메인', folder: '폴더' } as const
const COPY_FAIL = { 'no-surface': '그릴 화면이 없음', 'no-clipboard': '클립보드에 쓸 수 없음', refused: '다른 플러그인이 막음' } as const
// 띠에서 폴더명·브랜치명 하나가 차지할 최대 글자 수. 넘으면 가운데를 줄인다
const NAME_MAX = 24

const WARN = 70
const CRIT = 90
const BAR_WIDTH = 56
const BAR_HEIGHT = 6
const TERMINAL_CELLS = 8
// 페이스 눈금은 막대 위아래로 삐져나오게 긋고, 양옆의 막대를 배경이 비치게 잘라
// 채움이 눈금과 같은 회색이어도 구분되게 한다
const TICK_OVERHANG = 2
const TICK_WIDTH = 1.5
const TICK_GAP = 1
const SVG_HEIGHT = BAR_HEIGHT + TICK_OVERHANG * 2

// SVG는 이미지로 그려져 테마 색을 못 받으므로 라이트·다크 양쪽에서 읽히는 색만 쓴다
const BAR_TRACK = 'rgba(128,128,128,0.28)'
const BAR_FILL = { normal: 'rgba(128,128,128,0.85)', warn: '#d98a12', crit: '#e5484d' } as const
const TICK_COLOR = 'rgb(128,128,128)'

const HOUR_MS = 60 * 60 * 1000
// 길이가 정해진 한도 창만 페이스를 그린다. 지출 한도처럼 길이를 모르는 창은 빠진다
const WINDOW_MS: Record<string, number> = { five_hour: 5 * HOUR_MS, seven_day: 7 * 24 * HOUR_MS }

const LABELS: Record<string, string> = { five_hour: '5시간', seven_day: '주간', spend_limit: '지출 한도' }
const ORDER = ['five_hour', 'seven_day']
const DAYS = ['일', '월', '화', '수', '목', '금', '토']

type Level = 'normal' | 'warn' | 'crit'

type Meter = {
  key: string
  label: string
  percent: number | undefined
  reset: string | undefined
  elapsed: number | undefined
  note: string | undefined
}

const levelOf = (percent: number | undefined): Level =>
  percent === undefined ? 'normal' : percent >= CRIT ? 'crit' : percent >= WARN ? 'warn' : 'normal'

const textColor = (level: Level) => (level === 'crit' ? 'error' : level === 'warn' ? 'warning' : undefined)

const labelOf = (kind: string) => LABELS[kind] ?? kind

const rank = (kind: string) => {
  const i = ORDER.indexOf(kind)

  return i === -1 ? ORDER.length : i
}

const pad = (n: number) => String(n).padStart(2, '0')

const resetTime = (resetsAt: string | undefined): number | undefined => {
  if (!resetsAt) {
    return undefined
  }

  const at = new Date(resetsAt).getTime()

  return Number.isNaN(at) ? undefined : at
}

// 오늘이면 15:20, 다른 날이면 월 09:00처럼 요일을 붙인다
const formatWhen = (at: number, now: number) => {
  const date = new Date(at)
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`

  return date.toDateString() === new Date(now).toDateString() ? time : `${DAYS[date.getDay()]} ${time}`
}

export const formatReset = (resetsAt: string | undefined, now: number): string | undefined => {
  const at = resetTime(resetsAt)

  return at === undefined ? undefined : `${formatWhen(at, now)} 초기화`
}

const formatPercent = (percent: number | undefined) =>
  percent === undefined ? '–' : `${Math.round(percent)}%`

const clampPercent = (percent: number) => Math.max(0, Math.min(100, percent))

// 한도 창이 시작된 뒤 지난 시간의 비율(0~100). 사용량이 이 값을 넘으면 초기화 전에 한도에 닿는 속도다
export const elapsedPercent = (kind: string, resetsAt: string | undefined, now: number): number | undefined => {
  const length = WINDOW_MS[kind]
  const at = resetTime(resetsAt)

  if (!length || at === undefined) {
    return undefined
  }

  return clampPercent((1 - (at - now) / length) * 100)
}

const PACE_SAFE = '이 속도면 초기화까지 여유 있음'

// 창이 시작된 뒤 지금까지의 평균 속도가 이어진다고 보고 한도에 닿을 시각을 어림한다
export const paceNote = (kind: string, percentUsed: number, resetsAt: string | undefined, now: number): string | undefined => {
  const length = WINDOW_MS[kind]
  const at = resetTime(resetsAt)

  if (!length || at === undefined) {
    return undefined
  }

  if (percentUsed >= 100) {
    return '한도에 닿음'
  }

  const spent = now - (at - length)

  if (percentUsed <= 0 || spent <= 0) {
    return PACE_SAFE
  }

  const hit = now + ((100 - percentUsed) / percentUsed) * spent

  return hit < at ? `이 속도면 ${formatWhen(hit, now)}쯤 한도 도달` : PACE_SAFE
}

const escapeXml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const barSvg = (percent: number | undefined, level: Level, elapsed: number | undefined, title: string) => {
  const clamped = percent === undefined ? 0 : clampPercent(percent)
  const fill = (clamped / 100) * BAR_WIDTH
  const r = BAR_HEIGHT / 2
  const y = TICK_OVERHANG
  const fillRect =
    fill > 0 ? `<rect y="${y}" width="${fill.toFixed(1)}" height="${BAR_HEIGHT}" rx="${r}" fill="${BAR_FILL[level]}"/>` : ''
  const bar = `<rect y="${y}" width="${BAR_WIDTH}" height="${BAR_HEIGHT}" rx="${r}" fill="${BAR_TRACK}"/>${fillRect}`
  // <title>은 isInteractive로 그릴 때 데스크톱에서 마우스를 올리면 툴팁으로 뜬다
  const open =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${BAR_WIDTH}" height="${SVG_HEIGHT}" viewBox="0 0 ${BAR_WIDTH} ${SVG_HEIGHT}">` +
    `<title>${escapeXml(title)}</title>`

  if (elapsed === undefined) {
    return `${open}${bar}</svg>`
  }

  const tickX = Math.max(0, Math.min(BAR_WIDTH - TICK_WIDTH, (elapsed / 100) * BAR_WIDTH - TICK_WIDTH / 2)).toFixed(1)
  const gapX = (Number(tickX) - TICK_GAP).toFixed(1)
  // 한 화면에 막대가 여럿 그려져도 겹치지 않게, 같은 자리를 자르는 mask끼리만 id가 같다
  const maskId = `pace-gap-${tickX.replace('.', '-')}`

  return (
    `${open}<defs><mask id="${maskId}">` +
    `<rect width="${BAR_WIDTH}" height="${SVG_HEIGHT}" fill="#fff"/>` +
    `<rect x="${gapX}" width="${TICK_WIDTH + TICK_GAP * 2}" height="${SVG_HEIGHT}" fill="#000"/>` +
    `</mask></defs><g mask="url(#${maskId})">${bar}</g>` +
    `<rect x="${tickX}" y="0" width="${TICK_WIDTH}" height="${SVG_HEIGHT}" rx="${TICK_WIDTH / 2}" fill="${TICK_COLOR}"/></svg>`
  )
}

// 터미널은 칸 사이에 | 를 끼워 넣는다. 폭이 애매한 상자 그리기 문자 대신 ASCII를 써서 한국어 환경에서도 한 칸을 차지한다
const barText = (percent: number | undefined, elapsed: number | undefined) => {
  const clamped = percent === undefined ? 0 : clampPercent(percent)
  const filled = Math.round((clamped / 100) * TERMINAL_CELLS)
  const cells = '▰'.repeat(filled) + '▱'.repeat(TERMINAL_CELLS - filled)

  if (elapsed === undefined) {
    return cells
  }

  const at = Math.round((elapsed / 100) * TERMINAL_CELLS)

  return `${cells.slice(0, at)}|${cells.slice(at)}`
}

const barAlt = (m: Meter) =>
  `${m.label} ${formatPercent(m.percent)}${m.elapsed === undefined ? '' : ` · 기간 ${Math.round(m.elapsed)}% 지남`}`

const barTitle = (m: Meter) => {
  if (m.percent === undefined) {
    return `${m.label} 사용률 모름`
  }

  const parts = [`${m.label} ${formatPercent(m.percent)} 사용`]

  if (m.elapsed !== undefined) {
    parts.push(`기간 ${Math.round(m.elapsed)}% 지남`)
  }

  if (m.note) {
    parts.push(m.note)
  }

  return parts.join(' · ')
}

const toLimits = (limits: readonly SessionRateLimit[]): Limit[] =>
  limits
    .map(l => ({ kind: l.kind, percentUsed: l.percentUsed, resetsAt: l.resetsAt }))
    .sort((a, b) => rank(a.kind) - rank(b.kind))

type Dollar = Pick<CoreEngineInterface, 'state' | 'ui' | 'clock'>

type PlaceDollar = Pick<CoreEngineInterface, 'state' | 'session' | 'process'>

const baseName = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path

// 워크트리 이름 끝의 구분용 꼬리(-9a1229 등)가 남도록 앞뒤를 살리고 가운데를 줄인다
export const shorten = (text: string, max = NAME_MAX): string => {
  const chars = Array.from(text)

  if (chars.length <= max) {
    return text
  }

  const head = Math.ceil((max - 1) / 2)
  const tail = max - 1 - head

  return `${chars.slice(0, head).join('')}…${chars.slice(chars.length - tail).join('')}`
}

// git worktree면 --git-dir과 --git-common-dir이 서로 다르다
export const parsePlace = (cwd: string, exitCode: number, stdout: string): Place => {
  const [top, gitDir, commonDir, head] = stdout.trim().split('\n')

  if (exitCode !== 0 || !top || !gitDir || !commonDir) {
    return { path: cwd, name: baseName(cwd), kind: 'folder' }
  }

  const branch = head && head !== 'HEAD' ? head : undefined

  return { path: top, name: baseName(top), branch, kind: gitDir === commonDir ? 'main' : 'worktree' }
}

type GitStatus = { changes: number; ahead: number | undefined; isOnBranch: boolean }

// git status --porcelain=v2 --branch는 '# '로 시작하는 브랜치 머리줄과 1·2·u·? 로 시작하는 파일 줄로 이뤄진다.
// branch.ab는 업스트림이 있을 때만 나온다
export const parseStatus = (stdout: string): GitStatus => {
  const lines = stdout.split('\n')
  const ab = lines.find(l => l.startsWith('# branch.ab '))?.match(/^# branch\.ab \+(\d+) -\d+$/)
  const head = lines.find(l => l.startsWith('# branch.head '))?.slice('# branch.head '.length)

  return {
    changes: lines.filter(l => /^[12u?] /.test(l)).length,
    ahead: ab ? Number(ab[1]) : undefined,
    isOnBranch: !!head && head !== '(detached)',
  }
}

const readGit = async ($: PlaceDollar, top: string): Promise<Pick<Place, 'changes' | 'unpushed'>> => {
  const git = (args: string[]) => $.process.run(['git', ...args], { cwd: top, timeoutMs: 5000 }).catch(() => undefined)
  // 사용자가 터미널에서 돌리는 git과 index.lock을 다투지 않게 잠금 없이 읽는다
  const s = await git(['--no-optional-locks', 'status', '--porcelain=v2', '--branch'])

  if (!s || s.exitCode !== 0) {
    return {}
  }

  const status = parseStatus(s.stdout)

  if (status.ahead !== undefined || !status.isOnBranch) {
    return { changes: status.changes, unpushed: status.ahead }
  }

  // 업스트림이 없는 새 브랜치는 어느 원격 브랜치에도 없는 커밋을 센다. 원격이 없으면 견줄 곳이 없어 비운다
  const remotes = await git(['remote'])

  if (!remotes || remotes.exitCode !== 0 || !remotes.stdout.trim()) {
    return { changes: status.changes }
  }

  const r = await git(['rev-list', '--count', 'HEAD', '--not', '--remotes'])
  const count = Number(r?.stdout.trim())

  return { changes: status.changes, unpushed: r?.exitCode === 0 && Number.isInteger(count) ? count : undefined }
}

const locate = async ($: PlaceDollar) => {
  const cwd = await $.session.cwd().catch(() => undefined)

  if (!cwd) {
    return
  }

  const r = await $.process
    .run(['git', 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir', '--abbrev-ref', 'HEAD'], {
      cwd,
      timeoutMs: 5000,
    })
    .catch(() => undefined)
  const found = parsePlace(cwd, r?.exitCode ?? 1, r?.stdout ?? '')
  const here: Place = found.kind === 'folder' ? found : { ...found, ...(await readGit($, found.path)) }
  const before = await read($, place)
  const isSame =
    before?.path === here.path &&
    before.branch === here.branch &&
    before.kind === here.kind &&
    before.changes === here.changes &&
    before.unpushed === here.unpushed

  if (!isSame) {
    await update($, place, () => here)
  }
}

// 90%를 넘는 순간 한도별로 토스트 한 번, 90% 아래로 내려가면 다시 알릴 수 있게 풀어준다
const remember = async ($: Dollar, context: number | undefined, rateLimits: readonly SessionRateLimit[]) => {
  const limits = toLimits(rateLimits)
  const next: Snapshot = { context, limits }
  await update($, snapshot, () => next)

  const before = (await read($, alerted)) ?? []
  const over = limits.filter(l => l.percentUsed >= CRIT)
  const fresh = over.filter(l => !before.includes(l.kind))

  if (fresh.length > 0) {
    const now = await $.clock.now()

    for (const l of fresh) {
      const reset = formatReset(l.resetsAt, now)
      $.ui.toast(`${labelOf(l.kind)} 한도 ${CRIT}% 넘음${reset ? ` · ${reset}` : ''}`)
    }
  }

  const kept = over.map(l => l.kind)
  const isSame = kept.length === before.length && kept.every(k => before.includes(k))

  if (!isSame) {
    await update($, alerted, () => kept)
  }
}

export const register: Register = (on, options) => {
  // 설정의 editor 값(macOS 앱 이름). 비워 두면 열기 버튼을 숨긴다
  const editor = typeof options.editor === 'string' ? options.editor.trim() : DEFAULT_EDITOR

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    const usage = await $.session.usage().catch(() => undefined)

    if (usage) {
      await remember($, usage.context.percent, usage.rateLimits)
    }

    await locate($)

    return result
  })

  on('session.measure', async ($, e, next) => {
    await remember($, e.context.percent, e.rateLimits)

    return next(e)
  })

  // 턴 중에 브랜치를 바꾸거나 커밋·푸시했을 수 있으니 턴이 끝날 때마다 위치와 git 상태를 다시 읽는다
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    await locate($)

    return result
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }

    const snap = await read($, snapshot)
    const where = await read($, place)
    // 폴더명과 같은 브랜치는 한 번만 보여준다. 브랜치는 흐리게 두고, 좁아지면 열기 버튼과 함께 다음 줄로 넘어가도록 한 Box로 묶는다
    const branch = where?.branch && where.branch !== where.name ? where.branch : undefined
    // ●는 커밋 안 한 파일 수, ↑는 푸시 안 한 커밋 수. 0이면 붙이지 않는다
    const marks = [where?.changes ? `●${where.changes}` : '', where?.unpushed ? `↑${where.unpushed}` : '']
      .filter(Boolean)
      .join(' ')
    const hasUsage = !!snap && (snap.context !== undefined || snap.limits.length > 0)

    if (!hasUsage && !where) {
      return next(e)
    }

    const now = await $.clock.now()
    const meters: Meter[] =
      snap && hasUsage
        ? [
            { key: 'context', label: '컨텍스트', percent: snap.context, reset: undefined, elapsed: undefined, note: undefined },
            ...snap.limits.map(l => ({
              key: l.kind,
              label: labelOf(l.kind),
              percent: l.percentUsed,
              reset: formatReset(l.resetsAt, now),
              elapsed: elapsedPercent(l.kind, l.resetsAt, now),
              note: paceNote(l.kind, l.percentUsed, l.resetsAt, now),
            })),
          ]
        : []

    const openInEditor = async () => {
      if (!where || !editor) {
        return
      }

      const r = await $.process.run(['open', '-a', editor, where.path]).catch(() => undefined)

      if (!r || r.exitCode !== 0) {
        $.ui.toast(`${editor}에서 열지 못했습니다${r?.stderr ? `: ${r.stderr.trim()}` : ''}`)
      }
    }

    // 화면에는 폴더 이름만 보이므로 실제로 복사한 값을 토스트로 보여준다
    const copy = (what: string, text: string) => async (press: UiPressArgument) => {
      const r = await $.ui.copy({ text, surface: press.surface }).catch(() => undefined)

      if (r?.isCopied) {
        $.ui.toast(`${what} 복사됨 · ${text}`)

        return
      }

      // 원격 앱이 답하지 않으면 복사됐을 수도 있으므로 실패로 단정하지 않는다
      if (r?.reason === 'unanswered') {
        $.ui.toast(`${what} 복사 여부를 확인하지 못했습니다 · ${text}`)

        return
      }

      $.ui.toast(`${what}를 복사하지 못했습니다${r ? `: ${COPY_FAIL[r.reason]}` : ''}`)
    }

    if (e.surface === 'desktop') {
      const { Box, Text, Svg, Button } = $.ui.resolve(e)

      return (
        <Box flexDirection="row" flexWrap="wrap" alignItems="center" justifyContent="space-between" columnGap="lg" rowGap="xs">
          <Box flexDirection="row" flexWrap="wrap" alignItems="center" columnGap="lg" rowGap="xs">
          {meters.map(m => {
            const level = levelOf(m.percent)

            return (
              <Box key={m.key} flexDirection="row" alignItems="center" gap="xs">
                <Text size="footnote" dimColor>
                  {m.label}
                </Text>
                <Svg
                  source={barSvg(m.percent, level, m.elapsed, barTitle(m))}
                  alt={barAlt(m)}
                  width={BAR_WIDTH}
                  height={SVG_HEIGHT}
                  isInteractive
                />
                <Text size="footnote" tabular color={textColor(level)} weight={level === 'normal' ? 'regular' : 'semibold'}>
                  {formatPercent(m.percent)}
                </Text>
                {m.reset ? (
                  <Text size="caption" dimColor>
                    · {m.reset}
                  </Text>
                ) : null}
              </Box>
            )
          })}
          </Box>
          {where ? (
            <Box flexDirection="row" flexWrap="wrap" alignItems="center" gap="xs">
              <Text size="footnote" dimColor>
                {PLACE_LABEL[where.kind]}
              </Text>
              <Button key="copy-path" plain onPress={copy('경로', where.path)}>
                <Text size="footnote" weight="medium">
                  {shorten(where.name)}
                </Text>
              </Button>
              {branch || marks || editor ? (
                <Box flexDirection="row" alignItems="center" gap="xs">
                  {branch ? (
                    <Button key="copy-branch" plain dimColor onPress={copy('브랜치', branch)}>
                      <Text size="footnote" mono>
                        {shorten(branch)}
                      </Text>
                    </Button>
                  ) : null}
                  {marks ? (
                    <Text size="footnote" tabular>
                      {marks}
                    </Text>
                  ) : null}
                  {editor ? (
                    <Button key="open-editor" label={`${editor}에서 열기`} variant="secondary" onPress={openInEditor} />
                  ) : null}
                </Box>
              ) : null}
            </Box>
          ) : null}
        </Box>
      )
    }

    if (e.surface === 'terminal') {
      const { Box, Text, Button } = $.ui.resolve(e)

      return (
        <Box flexDirection="row" flexWrap="wrap" columnGap={3}>
          {where ? (
            <Box flexDirection="row" flexWrap="wrap" gap={1}>
              <Text dimColor>{PLACE_LABEL[where.kind]}</Text>
              <Button key="copy-path" plain onPress={copy('경로', where.path)}>
                <Text>{shorten(where.name)}</Text>
              </Button>
              {branch || marks || editor ? (
                <Box flexDirection="row" gap={1}>
                  {branch ? (
                    <Button key="copy-branch" plain dimColor onPress={copy('브랜치', branch)}>
                      <Text>{shorten(branch)}</Text>
                    </Button>
                  ) : null}
                  {marks ? <Text>{marks}</Text> : null}
                  {editor ? <Button key="open-editor" label={`${editor}에서 열기`} onPress={openInEditor} /> : null}
                </Box>
              ) : null}
            </Box>
          ) : null}
          {meters.map(m => {
            const level = levelOf(m.percent)

            return (
              <Box key={m.key} flexDirection="row" gap={1}>
                <Text dimColor>{m.label}</Text>
                <Text color={textColor(level)}>{barText(m.percent, m.elapsed)}</Text>
                <Text color={textColor(level)} bold={level !== 'normal'}>
                  {formatPercent(m.percent)}
                </Text>
                {m.reset ? <Text dimColor>· {m.reset}</Text> : null}
              </Box>
            )
          })}
        </Box>
      )
    }

    return next(e)
  })
}
