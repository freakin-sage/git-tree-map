import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Dialog, LayoutIndex, Selection, View } from '../types'
import * as A from './actions'
import { type Git, type Repo, differingFromGitHub, fingerprint, findRoot, gitIn, readRepo } from './git'
import {
  type Graph,
  LAYOUTS,
  NO_BRANCH_COLOR,
  PALETTE,
  buildGraph,
  currentBranch,
  drawScene,
  laneOf,
  refsShown,
} from './layout'

const PANE = 'git-tree'
const TITLE = 'git-tree'
const POLL_MS = 2500
const FETCH_EVERY = 24 // polls, about a minute
const INK_ON_COLOR = '#1c1d21'
const ACCENT = '#c98a00'

const DEFAULT_VIEW: View = {
  mode: 'local',
  layout: 0,
  selected: null,
  note: 'Click a point to select a commit.',
  dialog: null,
  pages: 1,
  isBusy: false,
}
const view = atom({ plugin: 'git-tree', key: 'view' } as const, DEFAULT_VIEW, { shape: 'view-1' })
const rev = atom({ plugin: 'git-tree', key: 'rev' } as const, 0)
const isOpen = atom({ plugin: 'git-tree', key: 'isOpen' } as const, false)
const folder = atom({ plugin: 'git-tree', key: 'folder' } as const, '')

// What was last read from git. Kept here, not in $.state: it is read again on
// every load, and `rev` tells the drawing when it changed.
let cwd = ''
/** The folder the map is of: the session's, or one `/git-tree <folder>` named. */
let dir = ''
let root: string | null | undefined
let repo: Repo | null = null
let graph: Graph | null = null
let lastPrint = ''
let colors: Record<string, number> = {}
let polls = 0
let lastError = ''
/** Set when the panel draws, which a render hook may do without writing state. */
let isPaneSeen = false
const drafts: Record<string, string> = {}

// One git job at a time: the watcher and the buttons take turns.
let chain: Promise<unknown> = Promise.resolve()
const serial = <T,>(job: () => Promise<T>): Promise<T> => {
  const next = chain.then(job, job)
  chain = next.catch(() => undefined)
  return next
}

const colorOf = (name: string | null) => {
  if (name === null) return NO_BRANCH_COLOR
  const i = colors[name]
  return i === undefined ? NO_BRANCH_COLOR : PALETTE[i % PALETTE.length]!
}

/** Gives each branch a color of its own, kept per repository between sessions. */
const loadColors = async ($: EngineInterface, r: Repo) => {
  const key = `colors:${r.root}`
  const stored = ((await $.store.get(key)) ?? {}) as Record<string, number>
  colors = { ...stored }
  const names = [...r.branches.map(b => b.name), ...r.remotes.map(b => b.name.replace(/^[^/]+\//, ''))]
  if (r.main && colors[r.main] === undefined) colors[r.main] = 0
  let changed = false
  for (const n of names) {
    if (colors[n] !== undefined) continue
    const used = new Set(names.filter(x => colors[x] !== undefined).map(x => colors[x]! % PALETTE.length))
    let i = 0
    while (used.has(i) && i < PALETTE.length) i++
    colors[n] = i < PALETTE.length ? i : Object.keys(colors).length
    changed = true
  }
  if (changed || r.main && stored[r.main] === undefined) await $.store.set(key, colors)
}

const swapColorsForPromote = async ($: EngineInterface, r: Repo, side: string, old: string) => {
  const key = `colors:${r.root}`
  const main = r.main!
  const next = { ...colors, main: colors[side] ?? 0, [old]: colors[main] ?? 0 }
  delete next[side]
  colors = next
  await $.store.set(key, next)
}

const refresh = async ($: EngineInterface, force: boolean) => {
  if (!cwd) return
  const v = await read($, view)
  const named = (await read($, folder)) || cwd
  if (named !== dir) {
    dir = named
    lastPrint = ''
    repo = null
  }
  root = await findRoot($, dir)
  if (!root) {
    if (repo !== null || force) {
      repo = null
      graph = null
      lastPrint = ''
      await update($, rev, n => n + 1)
    }
    return
  }
  const git = gitIn($, root)
  if (v.mode === 'remote' && repo?.hasRemote && (force || ++polls % FETCH_EVERY === 0)) {
    await git(['fetch', '--all', '--prune', '--quiet'], { allowFail: true, timeoutMs: 20000 })
  }
  const print = `${v.mode}\u0002${await fingerprint(git)}`
  if (!force && print === lastPrint && repo) return
  lastPrint = print
  repo = await readRepo(git, root, v.mode)
  graph = buildGraph(repo, v.mode)
  await loadColors($, repo)
  if (v.selected && !repo.commits[v.selected.commit]) {
    await update($, view, x => ({ ...x, selected: null }))
  }
  await update($, rev, n => n + 1)
}

/** Reads the repository; a failure is kept and shown in the panel. */
const load = ($: EngineInterface, force: boolean) =>
  serial(async () => {
    try {
      await refresh($, force)
      if (lastError) {
        lastError = ''
        await update($, rev, n => n + 1)
      }
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err)
      if (why !== lastError) {
        lastError = why
        await update($, rev, n => n + 1)
      }
    }
  })

const startWatching = ($: EngineInterface) => {
  $.clock.every(POLL_MS, () => {
    void (async () => {
      // The panel drew while nothing was read (say it stayed open across a
      // reload): watch from now on, as if /git-tree had been run.
      if (isPaneSeen && !(await read($, isOpen))) await update($, isOpen, () => true)
      if (!(await read($, isOpen))) return
      await load($, root === undefined)
    })().catch(() => undefined)
  })
}

const openPane = async ($: EngineInterface) => {
  await update($, isOpen, () => true)
  await load($, true)
  await $.ui.open({ id: PANE, title: TITLE })
}

const setView = ($: EngineInterface, fn: (v: View) => Partial<View>) => update($, view, v => ({ ...v, ...fn(v) }))
const say = ($: EngineInterface, note: string) => setView($, () => ({ note }))

/** Runs a button's git work, then reads the repository again and reports. */
const act = ($: EngineInterface, job: (git: Git, r: Repo, g: Graph) => Promise<string>) =>
  serial(async () => {
    if (!repo || !graph || !root) return
    await setView($, () => ({ isBusy: true, dialog: null, note: 'Working…' }))
    const before = differingFromGitHub(repo)
    let note: string
    try {
      note = await job(gitIn($, root), repo, graph)
      await refresh($, true)
      const after = repo ? differingFromGitHub(repo) : new Set<string>()
      if ([...after].some(b => !before.has(b))) note += ' GitHub now differs; push it yourself when ready.'
    } catch (err) {
      note = err instanceof Error ? err.message : String(err)
      await refresh($, true).catch(() => undefined)
    }
    await setView($, () => ({ isBusy: false, note }))
  })

// ---------- what the buttons start ----------

const goHere = async ($: EngineInterface, sel: Selection) => {
  if (repo?.isDirty) return setView($, () => ({ dialog: { kind: 'move', target: sel } }))
  return act($, (git, r, g) => A.moveTo(git, r, g, sel))
}

const openNewCommit = ($: EngineInterface, then?: Selection) => {
  drafts.message = ''
  drafts.commitBranch = ''
  const needsName = !!repo && !!graph && A.needsNewBranch(repo, graph)
  return setView($, () => ({ dialog: { kind: 'newCommit', needsName, ...(then ? { then } : {}) } }))
}

const submitNewCommit = ($: EngineInterface, d: Extract<Dialog, { kind: 'newCommit' }>) =>
  act($, async (git, r, g) => {
    const msg = await A.newCommit(git, r, g, drafts.message ?? '', d.needsName ? drafts.commitBranch : undefined)
    if (!d.then) return msg
    const fresh = await readRepo(git, r.root, (await read($, view)).mode)
    return `${msg} ${await A.moveTo(git, fresh, buildGraph(fresh, (await read($, view)).mode), d.then)}`
  })

const confirmText = async ($: EngineInterface, action: 'merge' | 'remove' | 'promote' | 'delete', branch: string) => {
  if (!repo || !graph || !root) return
  const cur = currentBranch(repo, graph) ?? 'this branch'
  let d: Dialog
  if (action === 'merge') {
    d = { kind: 'confirm', action, branch, title: `Merge ${branch} into ${cur}?`, text: `${cur} gets a merge commit that joins the two lines.` }
  } else if (action === 'remove') {
    const c = repo.commits[repo.head.commit!]!
    d = { kind: 'confirm', action, branch: cur, title: `Remove "${c.msg}"?`, text: `It is permanently deleted from ${cur}; later commits are kept.` }
  } else if (action === 'promote') {
    d = { kind: 'confirm', action, branch, title: `Make ${branch} the main branch?`, text: `${branch} is renamed to main. The current main becomes ${A.oldMainName(repo)}.` }
  } else {
    const lost = await A.onlyOn(gitIn($, root), repo, branch)
    d = {
      kind: 'confirm', action, branch, title: `Delete branch ${branch}?`,
      text: lost ? `Warning: ${lost} commit${lost === 1 ? '' : 's'} exist nowhere else and will be lost.` : 'All its commits also exist elsewhere.',
    }
  }
  await setView($, () => ({ dialog: d }))
}

const runConfirmed = ($: EngineInterface, d: Extract<Dialog, { kind: 'confirm' }>) => {
  if (d.action === 'merge') {
    return serial(async () => {
      if (!repo || !root) return
      const r0 = repo
      await setView($, () => ({ isBusy: true, dialog: null, note: 'Merging…' }))
      const before = differingFromGitHub(r0)
      try {
        const res = await A.merge(gitIn($, root), r0, d.branch)
        await refresh($, true)
        if ('conflict' in res) {
          drafts.conflict = res.conflict.join('\n')
          await setView($, () => ({ isBusy: false, dialog: { kind: 'conflict', branch: d.branch }, note: `Merging ${d.branch} hit a conflict.` }))
          return
        }
        const after = repo ? differingFromGitHub(repo) : new Set<string>()
        const warn = [...after].some(b => !before.has(b)) ? ' GitHub now differs; push it yourself when ready.' : ''
        await setView($, () => ({ isBusy: false, note: res.message + warn }))
      } catch (err) {
        await refresh($, true).catch(() => undefined)
        await setView($, () => ({ isBusy: false, note: err instanceof Error ? err.message : String(err) }))
      }
    })
  }
  if (d.action === 'remove') {
    return act($, async (git, r, g) => {
      const msg = await A.remove(git, r, g)
      await setView($, () => ({ selected: null }))
      return msg
    })
  }
  if (d.action === 'promote') {
    return act($, async (git, r) => {
      const old = A.oldMainName(r)
      const msg = await A.promote(git, r, d.branch)
      await swapColorsForPromote($, r, d.branch, old)
      return msg
    })
  }
  return act($, (git) => A.deleteBranch(git, d.branch))
}

const askClaude = async ($: EngineInterface, branch: string) => {
  if (!repo) return
  const files = (drafts.conflict ?? '').split('\n').filter(Boolean)
  await setView($, () => ({ dialog: null, note: 'Claude is resolving the conflict. The map updates when the merge is done.' }))
  void $.prompt.submit({ text: A.conflictPrompt(repo.head.branch ?? 'the current branch', branch, files) }).catch(() => undefined)
}

// ---------- drawing ----------

const label = (name: string) => (repo && name === repo.main ? `★ ${name}` : name)
const short = (id: string) => id.slice(0, 7)

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    cwd = e.cwd
    await $.command.register({
      name: 'git-tree',
      description: 'Open an interactive map of this repository’s git tree',
      argumentHint: '[folder]',
    })
    startWatching($)
    if (await read($, isOpen)) void load($, true)
    return started
  })

  on('command.run', { command: 'git-tree' }, async ($, e) => {
    const arg = e.args.trim()
    if (arg) {
      const home = (await $.process.run(['sh', '-c', 'printf %s "$HOME"'])).stdout
      const path = arg.startsWith('~') ? home + arg.slice(1) : arg.startsWith('/') ? arg : `${cwd}/${arg}`
      const stat = await $.fs.stat(path).catch(() => undefined)
      if (stat?.kind !== 'dir') return { text: `git-tree: ${arg} is not a folder.` }
      await update($, folder, () => path)
    } else {
      await update($, folder, () => '')
    }
    await update($, view, v => ({ ...v, selected: null, dialog: null, pages: 1, note: 'Click a point to select a commit.' }))
    await openPane($)
    return { text: `Opened the git-tree panel for ${arg || 'this folder'}.` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const els = $.ui.resolve(e)
    const { Box, Text, Button, Input } = els
    const Svg = 'Svg' in els ? els.Svg : undefined
    const v = await read($, view)
    await read($, rev)
    isPaneSeen = true

    const btn =(key: string, text: string, why: string, onPress: () => unknown, isPrimary = false) => (
      <Button
        key={key}
        label={text}
        dimColor={why !== '' || v.isBusy}
        {...(isPrimary && !why ? { variant: 'primary' as const } : {})}
        onPress={async () => {
          if (v.isBusy) return
          if (why) return say($, `${text}: ${why}.`)
          await onPress()
        }}
      />
    )

    // ----- no repository -----
    if (!repo || !graph) {
      if (lastError) {
        return (
          <Box flexDirection="column" gap="sm">
            <Text weight="semibold">git-tree</Text>
            <Text color={ACCENT}>Could not read the repository: {lastError}</Text>
            <Box>{btn('retry', 'Try again', '', () => load($, true), true)}</Box>
          </Box>
        )
      }
      if (root !== null) return <Text dimColor>Reading the repository…</Text>
      return (
        <Box flexDirection="column" gap="sm">
          <Text weight="semibold">git-tree</Text>
          <Text>This folder has no git repository.</Text>
          <Text dimColor>{dir}</Text>
          <Box>
            {btn('init', 'Create repository', '', () =>
              serial(async () => {
                await gitIn($, dir)(['init', '--quiet', '-b', 'main'])
                await refresh($, true)
                await say($, 'Created a repository. Make some changes, then press New commit.')
              }), true)}
          </Box>
          <Text color={ACCENT}>{v.note}</Text>
        </Box>
      )
    }

    const r = repo
    const g = graph
    const cur = currentBranch(r, g)
    const headCommit = r.head.commit ? r.commits[r.head.commit] : undefined
    const curTip = cur ? r.branches.find(b => b.name === cur)?.tip : undefined
    const isOld = !!headCommit && curTip !== undefined && curTip !== headCommit.id

    // ----- header -----
    const header = (
      <Box flexDirection="row" justifyContent="space-between" alignItems="center">
        <Text weight="semibold" size="heading">git-tree</Text>
        <Box flexDirection="row" gap="xs">
          <Button
            key="mode-local"
            label="Local"
            {...(v.mode === 'local' ? { variant: 'primary' as const } : {})}
            onPress={async () => {
              await setView($, () => ({ mode: 'local' }))
              await load($, true)
            }}
          />
          <Button
            key="mode-remote"
            label="Local + GitHub"
            dimColor={!r.hasRemote}
            {...(v.mode === 'remote' ? { variant: 'primary' as const } : {})}
            onPress={async () => {
              if (!r.hasRemote) return say($, 'This repository has no GitHub remote.')
              await setView($, () => ({ mode: 'remote', note: 'Reading GitHub branches…' }))
              await load($, true)
              await say($, 'Showing GitHub branches too. Dashed lines exist only on GitHub.')
            }}
          />
        </Box>
      </Box>
    )

    // ----- "you are on" -----
    const curColor = colorOf(cur)
    const where = (
      <Box flexDirection="row" flexWrap="wrap" gap="xs" alignItems="center">
        <Text>On</Text>
        {cur ? (
          <Box backgroundColor={curColor} paddingX={1}>
            <Text color={INK_ON_COLOR} weight="semibold">{label(cur)}</Text>
          </Box>
        ) : (
          <Text dimColor>no branch</Text>
        )}
        {headCommit ? (
          <Text>
            at <Text weight="semibold">{headCommit.msg}</Text> <Text dimColor>{short(headCommit.id)}</Text>
            {isOld ? <Text dimColor> (older commit)</Text> : ''}
          </Text>
        ) : (
          <Text dimColor>with no commits yet</Text>
        )}
        {r.isDirty ? <Text color={ACCENT}>· uncommitted changes</Text> : ''}
      </Box>
    )

    // ----- legend: one chip per branch; a click selects its latest commit -----
    const refs = refsShown(r, v.mode)
    const legend = (
      <Box flexDirection="row" flexWrap="wrap" gap="xs">
        {refs.map(ref => {
          const base = ref.isRemote ? ref.name.replace(/^[^/]+\//, '') : ref.name
          const col = colorOf(base)
          const isCur = !ref.isRemote && ref.name === cur
          return (
            <Box
              key={`chip-${ref.name}`}
              borderStyle={ref.isRemote ? 'dashed' : 'round'}
              borderColor={col}
              {...(isCur ? { backgroundColor: col } : {})}
              paddingX={1}
            >
              <Button
                key={`chip-btn-${ref.name}`}
                plain
                label={label(ref.name)}
                onPress={() =>
                  setView($, () => ({
                    selected: { commit: ref.tip, ...(ref.isRemote ? {} : { branch: ref.name }) },
                    note: `Selected the latest commit of ${ref.name}.`,
                  }))
                }
              >
                <Text color={isCur ? INK_ON_COLOR : col} weight="semibold">{label(ref.name)}</Text>
              </Button>
            </Box>
          )
        })}
      </Box>
    )

    // ----- the box over the panel -----
    const dialog = v.dialog ? renderDialog($, v.dialog, { Box, Text, Button, Input }, btn) : null

    // ----- banner for work git left half done -----
    const banner = r.inProgress ? (
      <Box flexDirection="row" gap="sm" alignItems="center" flexWrap="wrap">
        <Text color={ACCENT}>A {r.inProgress} is in progress.</Text>
        {r.inProgress === 'merge'
          ? btn('cancel-merge-banner', 'Cancel merge', '', () => act($, git => A.cancelMerge(git)))
          : ''}
      </Box>
    ) : null

    // ----- the map -----
    let map
    if (!Svg) {
      map = <Text dimColor>The map is drawn in the Claude desktop app.</Text>
    } else if (r.order.length === 0) {
      map = <Text dimColor>No commits yet. Make some changes, then press New commit.</Text>
    } else {
      const scene = drawScene(v.layout, { repo: r, graph: g, selected: v.selected, pages: v.pages, color: colorOf })
      const older = scene.hasMore
        ? btn('older', 'Show older commits', '', () => setView($, x => ({ pages: x.pages + 1 })))
        : null
      const cells = scene.cells.map(c =>
        c.id === null ? (
          <Svg source={c.svg} alt={c.label} width={c.w} height={c.h} />
        ) : (
          <Button
            key={`c-${c.id}`}
            plain
            label={c.label}
            onPress={() => {
              const id = c.id!
              return setView($, () => ({ selected: { commit: id }, note: '' }))
            }}
          >
            <Svg source={c.svg} alt={c.label} width={c.w} height={c.h} />
          </Button>
        ),
      )
      map =
        scene.direction === 'row' ? (
          <Box flexDirection="column" gap="xs">
            <Box overflowX="scroll">
              <Box flexDirection="row">
                {older ? <Box alignItems="center" paddingX={1}>{older}</Box> : ''}
                {cells}
              </Box>
            </Box>
          </Box>
        ) : (
          <Box flexDirection="column" gap="xs">
            <Box overflowX="scroll">
              <Box flexDirection="column">
                {scene.header ? <Svg source={scene.header.svg} alt="branches" width={scene.header.w} height={scene.header.h} /> : ''}
                {cells}
              </Box>
            </Box>
            {older ? <Box>{older}</Box> : ''}
          </Box>
        )
    }

    // ----- the action bar, above the map -----
    const sel = v.selected && r.commits[v.selected.commit] ? v.selected : null
    const selCommit = sel ? r.commits[sel.commit]! : undefined
    const selBranch = A.selectedBranch(g, sel)
    const selLocal = A.isLocal(r, selBranch) ? selBranch : null
    const selLane = sel ? laneOf(g, g.owner[sel.commit]) : undefined
    const goWhy = !sel
      ? 'select a commit first'
      : r.inProgress
        ? `finish or cancel the ${r.inProgress} first`
        : sel.commit === r.head.commit && (selLocal ?? cur) === cur
          ? 'you are already here'
          : !selLocal && selLane?.isRemote
            ? 'this commit is only on GitHub'
            : ''
    const layoutStep = (d: number) =>
      setView($, x => ({ layout: (((x.layout + d) % 3) + 3) % 3 as LayoutIndex }))

    const bar = (
      <Box flexDirection="column" gap="xs" borderStyle="single" borderColor="promptBorder" padding={1}>
        <Text dimColor>
          {selCommit
            ? `Selected: ${selCommit.msg} (${short(selCommit.id)}${selBranch ? `, ${selBranch}` : ''})`
            : 'Nothing selected'}
        </Text>
        <Box flexDirection="row" flexWrap="wrap" gap="xs">
          {btn('go', 'Go here', goWhy, () => sel && goHere($, sel), true)}
          {btn('commit', 'New commit', r.isDirty ? (r.inProgress ? `finish or cancel the ${r.inProgress} first` : '') : 'there are no uncommitted changes', () => openNewCommit($))}
          {btn('branch', 'New branch', r.inProgress ? `finish or cancel the ${r.inProgress} first` : '', () => {
            drafts.branch = ''
            return setView($, () => ({ dialog: { kind: 'newBranch' } }))
          })}
          {btn('remove', 'Remove commit', A.removeBlock(r, g), () => confirmText($, 'remove', cur ?? ''))}
          {btn('merge', 'Merge', A.mergeBlock(r, g, selBranch), () => confirmText($, 'merge', selBranch!))}
          {btn('promote', 'Promote', A.promoteBlock(r, selLocal), () => confirmText($, 'promote', selLocal!))}
          {btn('delete', 'Delete', A.deleteBlock(r, g, selLocal), () => confirmText($, 'delete', selLocal!))}
        </Box>
        <Box flexDirection="row" gap="sm" alignItems="center" justifyContent="center">
          <Button key="layout-prev" label="←" onPress={() => layoutStep(-1)} />
          <Text dimColor>
            {LAYOUTS[v.layout]} ({v.layout + 1}/3)
          </Text>
          <Button key="layout-next" label="→" onPress={() => layoutStep(1)} />
        </Box>
      </Box>
    )

    return (
      <Box flexDirection="column" gap="sm" height="100%">
        <Box flexDirection="column" gap="sm" flexShrink={0}>
          {header}
          {where}
          {banner ?? ''}
          {legend}
          {bar}
          <Text color={ACCENT}>{v.note}</Text>
          {dialog ?? ''}
        </Box>
        <Box flexDirection="column" gap="sm" overflowY="scroll" flexGrow={1}>
          {map}
        </Box>
      </Box>
    )
  })
}

// ---------- the dialog box ----------

type Els = { Box: any; Text: any; Button: any; Input: any }

const renderDialog = (
  $: EngineInterface,
  d: Dialog,
  { Box, Text, Button, Input }: Els,
  btn: (key: string, text: string, why: string, onPress: () => unknown, isPrimary?: boolean) => unknown,
) => {
  const cancel = <Button key="dlg-cancel" label="Cancel" onPress={() => setView($, () => ({ dialog: null, note: 'Cancelled. Nothing changed.' }))} />
  const frame = (title: string, text: string, body: unknown, buttons: unknown) => (
    <Box flexDirection="column" gap="sm" borderStyle="round" borderColor={ACCENT} padding={1}>
      <Text weight="semibold">{title}</Text>
      {text ? <Text dimColor>{text}</Text> : ''}
      {body ?? ''}
      <Box flexDirection="row" gap="xs" flexWrap="wrap" justifyContent="flex-end">
        {buttons}
      </Box>
    </Box>
  )

  if (d.kind === 'move') {
    return frame('You have uncommitted changes', 'What should happen to them?', null, [
      btn('dlg-park', 'Move without committing', '', () =>
        act($, async (git, r, g) => {
          await A.park(git, r)
          return `${await A.moveTo(git, r, g, d.target)} Your changes wait at ${short(r.head.commit!)}.`
        }), true),
      btn('dlg-commit-move', 'Commit and move', '', () => openNewCommit($, d.target)),
      cancel,
    ])
  }

  if (d.kind === 'newBranch') {
    const at = repo?.head.commit
    const create = (name: string) => act($, (git, r) => A.newBranch(git, r, name))
    return frame(
      'New branch',
      at ? `Starts at ${short(at)}, where HEAD is, and moves onto it.` : 'The first commit will start it.',
      <Input
        key="dlg-branch-name"
        placeholder="branch name"
        autoFocus
        submitLabel="Create"
        onInput={(t: string) => { drafts.branch = t }}
        onSubmit={(t: string) => create(t)}
      />,
      [btn('dlg-create', 'Create', '', () => create(drafts.branch ?? ''), true), cancel],
    )
  }

  if (d.kind === 'newCommit') {
    const onto = repo && graph ? currentBranch(repo, graph) : null
    const submit = () => submitNewCommit($, d)
    return frame(
      'New commit',
      d.needsName
        ? 'You are on an older commit, so this starts a new side branch.'
        : `Commits all changes to ${onto ?? 'the branch'}.`,
      <Box flexDirection="column" gap="xs">
        <Input
          key="dlg-message"
          placeholder="commit message"
          autoFocus
          onInput={(t: string) => { drafts.message = t }}
          onSubmit={(t: string) => {
            drafts.message = t
            return d.needsName ? undefined : submit()
          }}
        />
        {d.needsName ? (
          <Input
            key="dlg-commit-branch"
            placeholder="new branch name"
            onInput={(t: string) => { drafts.commitBranch = t }}
            onSubmit={(t: string) => {
              drafts.commitBranch = t
              return submit()
            }}
          />
        ) : ''}
      </Box>,
      [btn('dlg-do-commit', 'Commit', '', submit, true), cancel],
    )
  }

  if (d.kind === 'confirm') {
    const word = { merge: 'Merge', remove: 'Remove', promote: 'Promote', delete: 'Delete' }[d.action]
    return frame(d.title, d.text, null, [btn('dlg-confirm', word, '', () => runConfirmed($, d), true), cancel])
  }

  const files = (drafts.conflict ?? '').split('\n').filter(Boolean)
  return frame(
    `Merging ${d.branch} hit a conflict`,
    `In ${files.length} file${files.length === 1 ? '' : 's'}: ${files.slice(0, 5).join(', ')}${files.length > 5 ? ', …' : ''}`,
    null,
    [
      btn('dlg-ask-claude', 'Ask Claude to resolve', '', () => askClaude($, d.branch), true),
      btn('dlg-cancel-merge', 'Cancel merge', '', () => act($, git => A.cancelMerge(git))),
    ],
  )
}
