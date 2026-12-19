import type { LayoutIndex, MapMode, Selection } from '../types'
import type { Ref, Repo } from './git'

// Turns the repository into the Map: which line each commit is drawn on, and
// SVG drawings for the three layouts. The panel cannot click inside one SVG,
// so every layout is cut into slices, one per commit, each drawn in a button.

export const PAGE = 150
export const LAYOUTS = ['Branch columns', 'Commit list', 'Metro map'] as const

export type Lane = { key: string; name: string | null; isRemote: boolean }

export type Graph = {
  /** commit id -> the key of the lane (line) it is drawn on */
  owner: Record<string, string>
  lanes: Lane[]
  refs: Ref[]
}

export const refsShown = (repo: Repo, mode: MapMode): Ref[] => {
  const locals = [...repo.branches].sort((a, b) =>
    a.name === repo.main ? -1 : b.name === repo.main ? 1 : a.name.localeCompare(b.name),
  )
  return mode === 'remote' ? [...locals, ...repo.remotes] : locals
}

/** Each commit is drawn on one line: the main branch claims shared history first. */
export const buildGraph = (repo: Repo, mode: MapMode): Graph => {
  const owner: Record<string, string> = {}
  const lanes: Lane[] = []
  const claim = (key: string, name: string | null, isRemote: boolean, tip: string) => {
    let x: string | undefined = tip
    let isOwn = false
    while (x && repo.commits[x] && !owner[x]) {
      owner[x] = key
      isOwn = true
      x = repo.commits[x]!.parents[0]
    }
    if (isOwn) lanes.push({ key, name, isRemote })
  }
  const refs = refsShown(repo, mode)
  for (const r of refs) claim(r.name, r.name, r.isRemote, r.tip)
  if (repo.head.commit) claim('HEAD', null, false, repo.head.commit)
  let n = 0
  for (const id of repo.order) if (!owner[id]) claim(`~${n++}`, null, false, id)
  return { owner, lanes, refs }
}

export const laneOf = (graph: Graph, key: string | undefined) => graph.lanes.find(l => l.key === key)

/** The local branch a commit belongs to, or null (only on GitHub, or no branch). */
export const branchOf = (graph: Graph, id: string): string | null => {
  const lane = laneOf(graph, graph.owner[id])
  return lane && !lane.isRemote && lane.name ? lane.name : null
}

/** The branch the user is on: HEAD's branch, or the line of the commit HEAD is at. */
export const currentBranch = (repo: Repo, graph: Graph): string | null =>
  repo.head.branch ?? (repo.head.commit ? branchOf(graph, repo.head.commit) : null)

// ---------- drawing ----------

export type Cell = { id: string | null; svg: string; w: number; h: number; label: string }
export type Scene = {
  direction: 'column' | 'row'
  header?: { svg: string; w: number; h: number }
  cells: Cell[]
  hasMore: boolean
}

export type Paint = {
  repo: Repo
  graph: Graph
  selected: Selection | null
  pages: number
  color: (name: string | null) => string
}

type Shape = { x0: number; y0: number; x1: number; y1: number; s: string }

const FONT = '-apple-system,BlinkMacSystemFont,system-ui,sans-serif'
const STYLE =
  `<style>.t{fill:#4a4d55;font:12px ${FONT}}.b{font-weight:700}.d{fill:#80838c;font:10px ${FONT}}` +
  `.c{font:600 11px ${FONT}}.y{fill:#c98a00;font:700 11px ${FONT}}` +
  `@media (prefers-color-scheme:dark){.t{fill:#e9e9ec}.d{fill:#9a9da6}.y{fill:#f4c95d}}</style>`
const HEAD_RING = '#e0a400'
const SEL_RING = '#8a8d96'
const INK_ON_COLOR = '#1c1d21'

const esc = (s: string) =>
  s.replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[m]!)
const short = (id: string) => id.slice(0, 7)
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const textW = (s: string, px = 6.6) => s.length * px + (s.includes('★') ? 6 : 0)

const svgOf = (shapes: Shape[], x0: number, y0: number, w: number, h: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${x0} ${y0} ${w} ${h}">${STYLE}` +
  shapes
    .filter(s => s.x1 >= x0 && s.x0 <= x0 + w && s.y1 >= y0 && s.y0 <= y0 + h)
    .map(s => s.s)
    .join('') +
  '</svg>'

const box = (x0: number, y0: number, x1: number, y1: number, s: string): Shape => ({
  x0: Math.min(x0, x1),
  y0: Math.min(y0, y1),
  x1: Math.max(x0, x1),
  y1: Math.max(y0, y1),
  s,
})

const label = (p: Paint, name: string) => (name === p.repo.main ? `★ ${name}` : name)
const remoteBase = (name: string) => name.replace(/^[^/]+\//, '')

const laneColor = (p: Paint, key: string | undefined) => {
  const lane = laneOf(p.graph, key)
  if (!lane?.name) return p.color(null)
  return p.color(lane.isRemote ? remoteBase(lane.name) : lane.name)
}
const refColor = (p: Paint, r: Ref) => p.color(r.isRemote ? remoteBase(r.name) : r.name)

const chip = (p: Paint, x: number, y: number, r: Ref): { w: number; shape: Shape } => {
  const text = label(p, r.name)
  const w = textW(text) + 14
  const col = refColor(p, r)
  const isCur = !r.isRemote && r.name === currentBranch(p.repo, p.graph)
  const s =
    `<rect x="${x}" y="${y - 9}" width="${w}" height="18" rx="9" fill="${isCur ? col : 'none'}" stroke="${col}" stroke-width="1.5"${r.isRemote ? ' stroke-dasharray="3 2"' : ''}/>` +
    `<text class="c" x="${x + 7}" y="${y + 4}" style="fill:${isCur ? INK_ON_COLOR : col}">${esc(text)}</text>`
  return { w, shape: box(x, y - 10, x + w, y + 10, s) }
}

const node = (p: Paint, id: string, x: number, y: number): Shape => {
  const key = p.graph.owner[id]
  const isMain = laneOf(p.graph, key)?.name === p.repo.main
  let s = ''
  if (p.selected?.commit === id)
    s += `<circle cx="${x}" cy="${y}" r="12" fill="none" stroke="${SEL_RING}" stroke-width="1.5" stroke-dasharray="3 3"/>`
  if (p.repo.head.commit === id)
    s += `<circle cx="${x}" cy="${y}" r="10" fill="none" stroke="${HEAD_RING}" stroke-width="2.5"/>`
  s += `<circle cx="${x}" cy="${y}" r="${isMain ? 6.5 : 5.5}" fill="${laneColor(p, key)}"/>`
  return box(x - 13, y - 13, x + 13, y + 13, s)
}

const hollow = (x: number, y: number): Shape =>
  box(x - 8, y - 8, x + 8, y + 8, `<circle cx="${x}" cy="${y}" r="6" fill="none" stroke="${HEAD_RING}" stroke-width="2" stroke-dasharray="3 2"/>`)

const dashTo = (x0: number, y0: number, x1: number, y1: number): Shape =>
  box(x0, y0, x1, y1, `<path d="M${x0} ${y0}L${x1} ${y1}" stroke="${HEAD_RING}" stroke-dasharray="3 3"/>`)

const edgeStyle = (p: Paint, key: string | undefined) => {
  const lane = laneOf(p.graph, key)
  const isMain = lane?.name === p.repo.main
  return `fill="none" stroke="${laneColor(p, key)}" stroke-width="${isMain ? 4 : 2.5}"${lane?.isRemote ? ' stroke-dasharray="5 4"' : ''}`
}

/** Commits that have uncommitted changes waiting with them. */
const pendingAt = (repo: Repo) => {
  const s = new Set(Object.keys(repo.parked))
  if (repo.isDirty && repo.head.commit) s.add(repo.head.commit)
  return s
}

const visibleOf = (p: Paint) => {
  const ids = p.repo.order.slice(0, p.pages * PAGE)
  return { ids, hasMore: p.repo.order.length > ids.length }
}

const lanesFor = (p: Paint, ids: string[]) => {
  const used = new Set(ids.map(id => p.graph.owner[id]))
  return p.graph.lanes.filter(l => used.has(l.key))
}

const refsAt = (p: Paint) => {
  const m = new Map<string, Ref[]>()
  for (const r of p.graph.refs) m.set(r.tip, [...(m.get(r.tip) ?? []), r])
  return m
}

// Vertical edges: parent `a` is below child `b`.
const vEdge = (a: [number, number], b: [number, number], isMerge: boolean) => {
  if (a[0] === b[0]) return `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`
  if (isMerge) return `M${a[0]} ${a[1]}L${a[0]} ${b[1] + 30}C${a[0]} ${b[1] + 8} ${b[0]} ${b[1] + 22} ${b[0]} ${b[1]}`
  return `M${a[0]} ${a[1]}C${a[0]} ${a[1] - 22} ${b[0]} ${a[1] - 8} ${b[0]} ${a[1] - 30}L${b[0]} ${b[1]}`
}

// Horizontal edges: parent `a` is left of child `b`.
const hEdge = (a: [number, number], b: [number, number], isMerge: boolean) => {
  if (a[1] === b[1]) return `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`
  if (isMerge) return `M${a[0]} ${a[1]}L${b[0] - 36} ${a[1]}C${b[0] - 10} ${a[1]} ${b[0] - 26} ${b[1]} ${b[0]} ${b[1]}`
  return `M${a[0]} ${a[1]}C${a[0] + 26} ${a[1]} ${a[0] + 10} ${b[1]} ${a[0] + 36} ${b[1]}L${b[0]} ${b[1]}`
}

const edges = (
  p: Paint,
  ids: string[],
  pos: Record<string, [number, number]>,
  off: (child: string, parent: string) => [number, number],
  draw: typeof vEdge,
): Shape[] => {
  const out: Shape[] = []
  for (const id of ids) {
    const c = p.repo.commits[id]!
    c.parents.forEach((par, k) => {
      if (!p.repo.commits[par]) return
      const a = pos[par] ?? off(id, par)
      const b = pos[id]!
      const key = k === 0 ? p.graph.owner[id] : p.graph.owner[par]
      out.push(box(a[0], a[1], b[0], b[1], `<path d="${draw(a, b, k > 0)}" ${edgeStyle(p, key)}/>`))
    })
  }
  return out
}

/** Rows newest on top; a pending row sits above the commit it belongs to. */
const stackRows = (p: Paint, ids: string[], rowH: number, top: number, x: (id: string) => number) => {
  const pend = pendingAt(p.repo)
  const pos: Record<string, [number, number]> = {}
  const rows: { id: string | null; y0: number; h: number; label: string }[] = []
  const deco: Shape[] = []
  let y = top
  for (const id of ids) {
    if (pend.has(id)) {
      const h = Math.round(rowH * 0.8)
      rows.push({ id: null, y0: y, h, label: 'uncommitted changes' })
      deco.push(dashTo(x(id), y + h / 2, x(id), y + h + rowH / 2), hollow(x(id), y + h / 2))
      y += h
    }
    rows.push({ id, y0: y, h: rowH, label: p.repo.commits[id]!.msg })
    pos[id] = [x(id), y + rowH / 2]
    y += rowH
  }
  return { pos, rows, deco, bottom: y }
}

const branchColumns = (p: Paint): Scene => {
  const { ids, hasMore } = visibleOf(p)
  const lanes = lanesFor(p, ids)
  const col = Math.max(112, ...lanes.map(l => textW(label(p, l.name ?? 'no branch')) + 30))
  const idx = new Map(lanes.map((l, i) => [l.key, i]))
  const cx = (id: string) => col * (idx.get(p.graph.owner[id]!) ?? 0) + col / 2
  const ROW = 40
  const { pos, rows, deco, bottom } = stackRows(p, ids, ROW, 0, cx)
  const W = Math.max(col * lanes.length, 300)
  const cur = currentBranch(p.repo, p.graph)

  const shapes: Shape[] = []
  lanes.forEach((l, i) => {
    const isCur = l.name !== null && l.name === cur
    shapes.push(box(col * i, 0, col * (i + 1), bottom,
      `<rect x="${col * i + 3}" y="-20" width="${col - 6}" height="${bottom + 40}" fill="${laneColor(p, l.key)}" opacity="${isCur ? 0.14 : 0.05}"/>`))
  })
  shapes.push(...edges(p, ids, pos, (child, par) => {
    const i = idx.get(p.graph.owner[par]!)
    return [i === undefined ? pos[child]![0] : col * i + col / 2, bottom + ROW]
  }, vEdge))
  shapes.push(...deco)
  const at = refsAt(p)
  for (const id of ids) {
    const [x, y] = pos[id]!
    shapes.push(node(p, id, x, y))
    let tx = x + 14
    for (const r of at.get(id) ?? []) {
      if (lanes.some(l => l.name === r.name)) continue
      const k = chip(p, tx, y, r)
      shapes.push(k.shape)
      tx += k.w + 4
    }
    const isHead = p.repo.head.commit === id
    const code = isHead ? 'HEAD' : short(id)
    const msg = p.selected?.commit === id ? ` · ${cut(p.repo.commits[id]!.msg, 60)}` : ''
    shapes.push(box(tx, y - 8, tx + textW(code + msg, 6) + 4, y + 8,
      `<text class="${isHead ? 'y' : 'd'}" x="${tx}" y="${y + 4}">${esc(code)}${msg ? `<tspan class="t">${esc(msg)}</tspan>` : ''}</text>`))
  }

  // The header: one chip per column, and "you are here" over the current one.
  const HH = 52
  let head = ''
  lanes.forEach((l, i) => {
    const isCur = l.name !== null && l.name === cur
    head += `<rect x="${col * i + 3}" y="4" width="${col - 6}" height="${HH}" rx="10" fill="${laneColor(p, l.key)}" opacity="${isCur ? 0.14 : 0.05}"/>`
    if (l.name) {
      const r = p.graph.refs.find(x => x.name === l.name)!
      const w = textW(label(p, l.name)) + 14
      head += chip(p, col * i + (col - w) / 2, 22, r).shape.s
    } else {
      head += `<text class="d" x="${col * i + col / 2}" y="26" text-anchor="middle">${l.key === 'HEAD' ? 'no branch' : 'deleted branch'}</text>`
    }
    if (isCur) head += `<text class="d" x="${col * i + col / 2}" y="46" text-anchor="middle">you are here</text>`
  })

  return {
    direction: 'column',
    header: { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${HH}" viewBox="0 0 ${W} ${HH}">${STYLE}${head}</svg>`, w: W, h: HH },
    cells: rows.map(r => ({ id: r.id, svg: svgOf(shapes, 0, r.y0, W, r.h), w: W, h: r.h, label: r.label })),
    hasMore,
  }
}

const commitList = (p: Paint): Scene => {
  const { ids, hasMore } = visibleOf(p)
  const lanes = lanesFor(p, ids)
  const idx = new Map(lanes.map((l, i) => [l.key, i]))
  const LW = 20
  const left = 16
  const x = (id: string) => left + (idx.get(p.graph.owner[id]!) ?? 0) * LW
  const ROW = 34
  const { pos, rows, deco, bottom } = stackRows(p, ids, ROW, 0, x)
  const tx = left + lanes.length * LW + 4
  const W = Math.max(520, tx + 440)

  const shapes: Shape[] = []
  if (p.selected && pos[p.selected.commit]) {
    const y = pos[p.selected.commit]![1]
    shapes.push(box(0, y - ROW / 2, W, y + ROW / 2,
      `<rect x="0" y="${y - ROW / 2}" width="${W}" height="${ROW}" fill="${SEL_RING}" opacity="0.14"/>`))
  }
  shapes.push(...edges(p, ids, pos, (child, par) => {
    const i = idx.get(p.graph.owner[par]!)
    return [i === undefined ? pos[child]![0] : left + i * LW, bottom + ROW]
  }, vEdge))
  shapes.push(...deco)
  for (const r of rows) {
    if (r.id === null) {
      shapes.push(box(tx, r.y0, W, r.y0 + r.h, `<text class="y" x="${tx}" y="${r.y0 + r.h / 2 + 4}">uncommitted changes</text>`))
    }
  }
  const at = refsAt(p)
  for (const id of ids) {
    const [nx, y] = pos[id]!
    shapes.push(node(p, id, nx, y))
    let cx = tx
    for (const r of at.get(id) ?? []) {
      const k = chip(p, cx, y, r)
      shapes.push(k.shape)
      cx += k.w + 5
    }
    const isHead = p.repo.head.commit === id
    shapes.push(box(cx, y - 9, W, y + 9,
      `<text class="t${isHead ? ' b' : ''}" x="${cx}" y="${y + 4}">${esc(cut(p.repo.commits[id]!.msg, 80))}</text>` +
      `<text class="d" x="${W - 8}" y="${y + 4}" text-anchor="end">${isHead ? '◀ HEAD  ' : ''}${short(id)}</text>`))
  }

  return {
    direction: 'column',
    cells: rows.map(r => ({ id: r.id, svg: svgOf(shapes, 0, r.y0, W, r.h), w: W, h: r.h, label: r.label })),
    hasMore,
  }
}

const metroMap = (p: Paint): Scene => {
  const { ids: newest, hasMore } = visibleOf(p)
  const ids = [...newest].reverse()
  const lanes = lanesFor(p, ids)
  const idx = new Map(lanes.map((l, i) => [l.key, i]))
  const STEP = 56
  const TRACK = 58
  const TOP = 64
  const at = refsAt(p)
  const maxChips = Math.max(1, ...ids.map(id => (at.get(id) ?? []).length))
  const top = TOP + (maxChips - 1) * 20
  const pos: Record<string, [number, number]> = {}
  ids.forEach((id, i) => {
    pos[id] = [STEP / 2 + i * STEP, top + (idx.get(p.graph.owner[id]!) ?? 0) * TRACK]
  })
  const H = top + lanes.length * TRACK
  const pend = pendingAt(p.repo)

  const shapes: Shape[] = []
  shapes.push(...edges(p, ids, pos, (child, par) => {
    const i = idx.get(p.graph.owner[par]!)
    return [-STEP, i === undefined ? pos[child]![1] : top + i * TRACK]
  }, hEdge))
  for (const id of ids) {
    const [x, y] = pos[id]!
    if (pend.has(id)) shapes.push(dashTo(x, y, x + 20, y + 22), hollow(x + 20, y + 22))
    shapes.push(node(p, id, x, y))
    let ty = y - 24
    for (const r of at.get(id) ?? []) {
      const w = textW(label(p, r.name)) + 14
      shapes.push(chip(p, Math.max(2, x - w / 2), ty, r).shape)
      ty -= 20
    }
    if (p.repo.head.commit === id) shapes.push(box(x - 16, y + 14, x + 16, y + 30, `<text class="y" x="${x}" y="${y + 27}" text-anchor="middle">HEAD</text>`))
    else shapes.push(box(x - 22, y + 14, x + 22, y + 30, `<text class="d" x="${x}" y="${y + 27}" text-anchor="middle">${short(id)}</text>`))
    if (p.selected?.commit === id) {
      const msg = cut(p.repo.commits[id]!.msg, 40)
      shapes.push(box(x - 4, y + 32, x + textW(msg, 6.4), y + 46, `<text class="t" x="${x - 4}" y="${y + 44}">${esc(msg)}</text>`))
    }
  }

  // A last, empty slice so the newest chips are not cut at the right edge.
  const END = 72
  return {
    direction: 'row',
    cells: [
      ...ids.map((id, i) => ({
        id,
        svg: svgOf(shapes, i * STEP, 0, STEP, H + 8),
        w: STEP,
        h: H + 8,
        label: p.repo.commits[id]!.msg,
      })),
      { id: null, svg: svgOf(shapes, ids.length * STEP, 0, END, H + 8), w: END, h: H + 8, label: 'newest end' },
    ],
    hasMore,
  }
}

export const drawScene = (layout: LayoutIndex, p: Paint): Scene =>
  layout === 1 ? commitList(p) : layout === 2 ? metroMap(p) : branchColumns(p)

export const PALETTE = ['#3b8eea', '#e0569b', '#2fae6a', '#9b6bdf', '#e8832f', '#1fa8a8', '#c2a81a', '#d64545']
export const NO_BRANCH_COLOR = '#8a8d96'
