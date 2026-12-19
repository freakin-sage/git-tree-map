import type { Selection } from '../types'
import { type Git, PARKED, type Repo, reach } from './git'
import { type Graph, branchOf, currentBranch, laneOf } from './layout'

// What the panel's buttons do. Each runs git directly and answers a one-line
// message for the panel, or throws a Refusal saying why nothing changed.

export class Refusal extends Error {}

const short = (id: string) => id.slice(0, 7)
const tipOf = (repo: Repo, name: string) =>
  [...repo.branches, ...repo.remotes].find(b => b.name === name)?.tip

/** The branch a selection stands for: the chip clicked, or the line of the point. */
export const selectedBranch = (graph: Graph, sel: Selection | null): string | null => {
  if (!sel) return null
  if (sel.branch) return sel.branch
  return laneOf(graph, graph.owner[sel.commit])?.name ?? null
}

export const isLocal = (repo: Repo, name: string | null) => !!name && repo.branches.some(b => b.name === name)

// ---------- moving ----------

/** Sets uncommitted changes aside with the commit they were made on. */
export const park = async (git: Git, repo: Repo) => {
  const at = repo.head.commit
  if (!at) throw new Refusal('There is no commit yet to keep the changes with. Commit them first.')
  const ref = PARKED + at
  if ((await git(['rev-parse', '-q', '--verify', ref], { allowFail: true })).code === 0)
    throw new Refusal('Changes are already set aside at this commit. Commit these first.')
  await git(['stash', 'push', '--include-untracked', '-m', `git-tree: set aside at ${short(at)}`])
  const id = (await git(['rev-parse', 'stash@{0}'])).out.trim()
  await git(['update-ref', ref, id])
  await git(['stash', 'drop', '--quiet', 'stash@{0}'])
}

/** Brings back changes set aside at the commit HEAD is now on. */
const unpark = async (git: Git, at: string): Promise<string> => {
  const ref = PARKED + at
  if ((await git(['rev-parse', '-q', '--verify', ref], { allowFail: true })).code !== 0) return ''
  const r = await git(['stash', 'apply', '--quiet', ref], { allowFail: true })
  if (r.code !== 0) return ' Your set-aside changes could not be brought back cleanly; they are still kept.'
  await git(['update-ref', '-d', ref])
  return ' Your set-aside changes are back.'
}

export const moveTo = async (git: Git, repo: Repo, graph: Graph, sel: Selection): Promise<string> => {
  const target = sel.commit
  const branch = sel.branch && isLocal(repo, sel.branch) ? sel.branch : branchOf(graph, target)
  const lane = laneOf(graph, graph.owner[target])
  if (!branch && lane?.isRemote) throw new Refusal('This commit is only on GitHub.')
  if (branch && tipOf(repo, branch) === target) {
    await git(['switch', '--quiet', branch])
  } else {
    await git(['switch', '--quiet', '--detach', target])
  }
  const back = await unpark(git, target)
  const where = branch ? ` on ${branch}` : ''
  return `Moved to ${short(target)}${where}.${back}`
}

// ---------- creating ----------

export const checkName = async (git: Git, repo: Repo, name: string) => {
  const n = name.trim()
  if (!n) throw new Refusal('Type a name first.')
  if ((await git(['check-ref-format', '--branch', n], { allowFail: true })).code !== 0)
    throw new Refusal(`"${n}" cannot be a branch name. Use letters, numbers, - and /.`)
  if (repo.branches.some(b => b.name === n)) throw new Refusal(`A branch called ${n} already exists. Nothing changed.`)
  return n
}

export const newBranch = async (git: Git, repo: Repo, name: string): Promise<string> => {
  const n = await checkName(git, repo, name)
  if (!repo.head.commit) {
    await git(['symbolic-ref', 'HEAD', `refs/heads/${n}`])
    return `The first commit will start ${n}.`
  }
  await git(['switch', '--quiet', '-c', n])
  return `Created ${n} at ${short(repo.head.commit)} and moved onto it.`
}

/** Whether a new commit here must start a new side branch (HEAD is on an older commit). */
export const needsNewBranch = (repo: Repo, graph: Graph) => {
  if (!repo.head.commit || repo.head.branch) return false
  const b = branchOf(graph, repo.head.commit)
  return !(b && tipOf(repo, b) === repo.head.commit)
}

export const newCommit = async (
  git: Git,
  repo: Repo,
  graph: Graph,
  message: string,
  name?: string,
): Promise<string> => {
  const msg = message.trim()
  if (!msg) throw new Refusal('Type a commit message first.')
  if (!repo.isDirty) throw new Refusal('There are no uncommitted changes.')
  let onto = repo.head.branch
  let isNew = false
  if (!onto && repo.head.commit) {
    if (needsNewBranch(repo, graph)) {
      onto = await checkName(git, repo, name ?? '')
      isNew = true
      await git(['switch', '--quiet', '-c', onto])
    } else {
      onto = branchOf(graph, repo.head.commit)!
      await git(['switch', '--quiet', onto])
    }
  }
  await git(['add', '-A'])
  await git(['commit', '--quiet', '-m', msg])
  return isNew ? `Committed to the new side branch ${onto}.` : `Committed to ${onto ?? 'the branch'}.`
}

// ---------- merging ----------

export const mergeBlock = (repo: Repo, graph: Graph, other: string | null): string => {
  const cur = currentBranch(repo, graph)
  if (!other) return 'select a commit on the branch to merge'
  if (repo.inProgress) return `finish or cancel the ${repo.inProgress} first`
  if (repo.isDirty) return 'commit your changes first'
  if (!cur || !repo.head.branch || tipOf(repo, cur) !== repo.head.commit)
    return 'move to the latest commit of your branch first'
  if (other === cur) return 'select a commit on another branch'
  const tip = tipOf(repo, other)
  if (!tip) return `${other} is not a branch`
  if (reach(repo, repo.head.commit ?? undefined).has(tip)) return `${cur} already contains ${other}`
  return ''
}

export type MergeResult = { message: string } | { conflict: string[] }

export const merge = async (git: Git, repo: Repo, other: string): Promise<MergeResult> => {
  const cur = repo.head.branch!
  const r = await git(['merge', '--no-ff', '--no-edit', other], { allowFail: true })
  if (r.code === 0) return { message: `Merged ${other} into ${cur}.` }
  const files = (await git(['diff', '--name-only', '--diff-filter=U'], { allowFail: true })).out
    .split('\n')
    .filter(Boolean)
  if (files.length > 0) return { conflict: files }
  await git(['merge', '--abort'], { allowFail: true })
  throw new Refusal(`The merge failed, so nothing changed: ${(r.err || r.out).trim().split('\n')[0]}`)
}

export const cancelMerge = async (git: Git) => {
  await git(['merge', '--abort'])
  return 'Merge cancelled. Nothing changed.'
}

// ---------- removing ----------

export const removeBlock = (repo: Repo, graph: Graph): string => {
  const id = repo.head.commit
  if (!id) return 'there is no commit yet'
  if (repo.inProgress) return `finish or cancel the ${repo.inProgress} first`
  if (repo.isDirty) return 'commit your changes first'
  const c = repo.commits[id]
  if (!c) return 'this commit is not on the map'
  if (c.parents.length === 0) return 'the first commit cannot be removed'
  const cur = currentBranch(repo, graph)
  const tip = cur ? tipOf(repo, cur) : undefined
  if (!cur || !tip) return 'you are not on a branch'
  if (c.parents.length > 1 && id !== tip) return 'only the latest merge commit can be removed'
  const mine = reach(repo, tip)
  if (!mine.has(id)) return `this commit is not on ${cur}`
  for (const o of repo.branches) {
    if (o.name === cur) continue
    if (o.tip === id) return `${o.name} starts at this commit`
    for (const x of reach(repo, o.tip)) {
      if (!mine.has(x) && repo.commits[x]?.parents.includes(id)) return `${o.name} comes out of this commit`
    }
  }
  return ''
}

export const remove = async (git: Git, repo: Repo, graph: Graph): Promise<string> => {
  const id = repo.head.commit!
  const cur = currentBranch(repo, graph)!
  const r = await git(['rebase', '--quiet', '--rebase-merges', '--onto', `${id}^`, id, cur], { allowFail: true })
  if (r.code !== 0) {
    await git(['rebase', '--abort'], { allowFail: true })
    throw new Refusal('Removing it would cause a conflict with later commits, so nothing changed.')
  }
  return `Removed "${repo.commits[id]!.msg}". You are on the latest commit of ${cur}.`
}

// ---------- promoting and deleting ----------

export const oldMainName = (repo: Repo) => {
  const names = new Set(repo.branches.map(b => b.name))
  let n = 'old-main'
  for (let k = 2; names.has(n); k++) n = `old-main-${k}`
  return n
}

export const promoteBlock = (repo: Repo, side: string | null): string => {
  if (!side || !isLocal(repo, side)) return 'select a commit on a local side branch'
  if (side === repo.main) return 'it is already the main branch'
  if (repo.inProgress) return `finish or cancel the ${repo.inProgress} first`
  return ''
}

export const promote = async (git: Git, repo: Repo, side: string): Promise<string> => {
  const main = repo.main!
  const old = oldMainName(repo)
  await git(['branch', '-m', main, old])
  await git(['branch', '-m', side, 'main'])
  await git(['branch', '--unset-upstream', old], { allowFail: true })
  if (repo.remotes.some(r => r.name === 'origin/main'))
    await git(['branch', '--quiet', '--set-upstream-to=origin/main', 'main'], { allowFail: true })
  else await git(['branch', '--unset-upstream', 'main'], { allowFail: true })
  return `${side} is now main. The old main branch is ${old}.`
}

export const deleteBlock = (repo: Repo, graph: Graph, side: string | null): string => {
  if (!side || !isLocal(repo, side)) return 'select a commit on a local side branch'
  if (side === repo.main) return 'the main branch cannot be deleted'
  if (side === currentBranch(repo, graph)) return 'move off this branch first'
  return ''
}

/** How many of the branch's commits exist on no other branch, here or on GitHub. */
export const onlyOn = async (git: Git, repo: Repo, side: string): Promise<number> => {
  const others = repo.branches.filter(b => b.name !== side).map(b => b.name)
  const r = await git(['rev-list', '--count', side, '--not', ...others, '--remotes'], { allowFail: true })
  return Number(r.out.trim()) || 0
}

export const deleteBranch = async (git: Git, side: string): Promise<string> => {
  await git(['branch', '-D', side])
  return `Deleted ${side}.`
}

export const conflictPrompt = (into: string, other: string, files: string[]) =>
  `Merging the branch ${other} into ${into} hit a conflict in: ${files.join(', ')}. ` +
  'Please resolve the conflicts in those files, keeping the intent of both sides, then stage them and ' +
  'finish the merge with `git commit --no-edit`. Do not push.'
