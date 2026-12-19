/** A commit the user picked: by clicking its point, or a branch's chip. */
export type Selection = { commit: string; branch?: string }

export type ConfirmAction = 'merge' | 'remove' | 'promote' | 'delete'

/** The box shown over the panel: a choice, a confirmation or an input. */
export type Dialog =
  | { kind: 'move'; target: Selection }
  | { kind: 'newBranch' }
  | { kind: 'newCommit'; needsName: boolean; then?: Selection }
  | { kind: 'confirm'; action: ConfirmAction; title: string; text: string; branch: string }
  | { kind: 'conflict'; branch: string }

export type MapMode = 'local' | 'remote'

/** 0 Branch columns, 1 Commit list, 2 Metro map. */
export type LayoutIndex = 0 | 1 | 2

export type View = {
  mode: MapMode
  layout: LayoutIndex
  selected: Selection | null
  note: string
  dialog: Dialog | null
  /** How many pages of history are shown, newest first. */
  pages: number
  isBusy: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'git-tree': {
      view: Shaped<View>
      /** Bumped each time the repository is read again, so the map redraws. */
      rev: number
      /** Whether this session opened the panel, so it watches the repository. */
      isOpen: boolean
      /** The folder `/git-tree <folder>` named; empty for the session's own. */
      folder: string
    }
  }
}
