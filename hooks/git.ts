import type { EngineInterface } from 'claude-code'

import type { MapMode } from '../types'

// Reads the repository through git. Nothing here changes it.

export type Commit = { id: string; parents: string[]; msg: string; time: number }

export type Ref = {
  name: string
  tip: string
  isRemote: boolean
  /** A local branch's upstream, as `origin/x`. */
  upstream?: string
}

export type Repo = {
  root: string
  commits: Record<string, Commit>
  /** Commit ids, newest first; parents always come after their children. */
  order: string[]
  branches: Ref[]
  remotes: Ref[]
  /** `branch` is null when HEAD is detached; `commit` is null before the first commit. */
  head: { branch: string | null; commit: string | null }
  isDirty: boolean
  /** Changes set aside by "Move without committing": commit id -> ref name. */
  parked: Record<string, string>
  hasRemote: boolean
  /** The branch shown as the main branch. */
  main: string | null
  inProgress: 'merge' | 'rebase' | null
}

export const PARKED = 'refs/git-tree/parked/'
const MAX_COMMITS = 20000

export class GitError extends Error {}

export type Git = (args: readonly string[], opts?: { allowFail?: boolean; timeoutMs?: number }) => Promise<{ code: number; out: string; err: string }>

export function gitIn($: EngineInterface, cwd: string): Git {
  return async (args, opts = {}) => {
    const r = await $.process.run(['git', ...args], {
      cwd,
      env: { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
      timeoutMs: opts.timeoutMs ?? 30000,
    })
    if (r.exitCode !== 0 && !opts.allowFail) {
      const why = (r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')
      throw new GitError(`git ${args[0]} failed: ${why}`)
    }
    return { code: r.exitCode, out: r.stdout, err: r.stderr }
  }
}

/** The repository's top folder, or null when the folder has no repository. */
export async function findRoot($: EngineInterface, cwd: string): Promise<string | null> {
  const r = await gitIn($, cwd)(['rev-parse', '--show-toplevel'], { allowFail: true })
  return r.code === 0 ? r.out.trim() : null
}

/** A cheap summary that changes whenever the map could change. */
export const fingerprint = async (git: Git): Promise<string> => {
  const [refs, status, head] = await Promise.all([
    git(['for-each-ref', '--format=%(refname) %(objectname)'], { allowFail: true }),
    git(['status', '--porcelain=v1', '-z', '--untracked-files=normal'], { allowFail: true }),
    git(['rev-parse', '--symbolic-full-name', 'HEAD', 'HEAD'], { allowFail: true }),
  ])
  return `${refs.out}\u0001${status.out}\u0001${head.out}`
}

const refsOf = (out: string, isRemote: boolean): Ref[] =>
  out
    .split('\n')
    .filter(Boolean)
    .map(line => {
      const [name = '', tip = '', upstream = ''] = line.split('\u001f')
      return { name, tip, isRemote, ...(upstream ? { upstream } : {}) }
    })
    .filter(r => r.tip !== '' && !(isRemote && r.name.endsWith('/HEAD')))

export const pickMain = (branches: Ref[], head: string | null): string | null => {
  const names = branches.map(b => b.name)
  for (const n of ['main', 'master', 'trunk', 'develop']) if (names.includes(n)) return n
  return head ?? names[0] ?? null
}

export const readRepo = async (git: Git, root: string, mode: MapMode): Promise<Repo> => {
  const fmt = '--format=%(refname:short)\u001f%(objectname)\u001f%(upstream:short)'
  const [heads, remotesOut, remoteList, symbolic, headId, status, parkedOut, mergeHead, rebaseHead] = await Promise.all([
    git(['for-each-ref', fmt, 'refs/heads']),
    git(['for-each-ref', fmt, 'refs/remotes']),
    git(['remote'], { allowFail: true }),
    git(['symbolic-ref', '-q', '--short', 'HEAD'], { allowFail: true }),
    git(['rev-parse', '-q', '--verify', 'HEAD^{commit}'], { allowFail: true }),
    git(['status', '--porcelain=v1', '--untracked-files=normal'], { allowFail: true }),
    git(['for-each-ref', '--format=%(refname)\u001f%(objectname)', PARKED]),
    git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { allowFail: true }),
    git(['rev-parse', '-q', '--verify', 'REBASE_HEAD'], { allowFail: true }),
  ])
  const branches = refsOf(heads.out, false)
  const remotes = refsOf(remotesOut.out, true)
  const head = {
    branch: symbolic.code === 0 ? symbolic.out.trim() : null,
    commit: headId.code === 0 ? headId.out.trim() : null,
  }

  const inProgress: Repo['inProgress'] =
    mergeHead.code === 0 ? 'merge' : rebaseHead.code === 0 ? 'rebase' : null

  const parked: Record<string, string> = {}
  for (const line of parkedOut.out.split('\n').filter(Boolean)) {
    const [ref = ''] = line.split('\u001f')
    parked[ref.slice(PARKED.length)] = ref
  }

  const tips = [...branches.map(b => b.tip), ...(mode === 'remote' ? remotes.map(r => r.tip) : [])]
  if (head.commit) tips.push(head.commit)
  const commits: Record<string, Commit> = {}
  const order: string[] = []
  if (tips.length > 0) {
    const log = await git([
      'log',
      '--date-order',
      `--max-count=${MAX_COMMITS}`,
      '--format=%H\u001f%P\u001f%ct\u001f%s\u001e',
      ...new Set(tips),
      '--',
    ])
    for (const rec of log.out.split('\u001e')) {
      const [id = '', parents = '', time = '0', msg = ''] = rec.replace(/^\n/, '').split('\u001f')
      if (!id) continue
      commits[id] = { id, parents: parents ? parents.split(' ') : [], msg, time: Number(time) }
      order.push(id)
    }
  }

  return {
    root,
    commits,
    order,
    branches,
    remotes,
    head,
    isDirty: status.out.trim() !== '',
    parked,
    hasRemote: remoteList.out.trim() !== '',
    main: pickMain(branches, head.branch),
    inProgress,
  }
}

/** Every commit reachable from `id` (within what was read). */
export const reach = (repo: Repo, id: string | undefined): Set<string> => {
  const seen = new Set<string>()
  const todo = id ? [id] : []
  while (todo.length) {
    const x = todo.pop()!
    if (seen.has(x)) continue
    seen.add(x)
    const c = repo.commits[x]
    if (c) todo.push(...c.parents)
  }
  return seen
}

/** Local branches whose tip differs from their upstream's tip. */
export const differingFromGitHub = (repo: Repo): Set<string> => {
  const remoteTip = new Map(repo.remotes.map(r => [r.name, r.tip]))
  const out = new Set<string>()
  for (const b of repo.branches) {
    if (!b.upstream) continue
    const t = remoteTip.get(b.upstream)
    if (t !== undefined && t !== b.tip) out.add(b.name)
  }
  return out
}
