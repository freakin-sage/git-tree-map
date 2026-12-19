# git-tree: specification

Status: design confirmed on 2026-12-19. Nothing here is built.

## Problem

Git lets you create repos, branches and commits and move between them, but you only ever see parts of it. There is no whole picture of the tree and its history.

## Idea

A Claude Code plugin. Running `/git-tree` opens a page in the side panel with an interactive map of the repository's git tree, which also lets you control it.

## Audience and platform

- A shareable plugin, built for the author's own use first.
- For someone who knows basic git but cannot picture the whole tree.
- A native Claude Code panel (a mod), designed for the desktop app first. The terminal can come later.

## The map

- Shows the whole history.
- Two map modes: local branches only, or local plus remote (GitHub) branches when a remote exists.
- Branches are lines, each with its own color. Commits are points on them.
- Every branch line is labeled with its name, in the same color.
- The main branch is clearly marked as main, so it can be told apart from side branches at a glance. After a Promote, the mark moves with the new main branch.
- The branch the user is currently on is highlighted.
- Shows where HEAD is.
- Three layouts the user can switch between, in this order: Branch columns (the default), Commit list, Metro map.
- Updates by itself within a few seconds when the repository changes outside the panel.
- In a folder with no git repository, the panel shows a "Create repository" button.
- Shared history is drawn on the main branch's line. Moving to a shared commit there moves onto the main branch.

## Design prototype

[prototype/git-tree-look.html](prototype/git-tree-look.html) shows the intended look, except that it has the action bar at the bottom. Open it in a browser. It uses made-up history and never touches git. It is a web page, so it does not prove the Claude Code panel can draw the same thing.

Panel, top to bottom:

- Title, with the two map mode buttons: "Local" and "Local + GitHub".
- A "you are on" line: current branch, commit, and whether there are uncommitted changes.
- A legend with one labeled chip per branch.
- A bar above the map: the selected commit, the action buttons (Go here, New commit, New branch, Remove commit, Merge, Promote, Delete), and the layout arrows.
- A one-line message about the last action, then the map. Only the map scrolls.

Map marks:

- The main branch has a star and a thicker line. The current branch's label is filled with its color.
- HEAD has a yellow ring. The selected commit has a dashed white ring.
- Uncommitted changes are a hollow dashed yellow point.
- Remote branches (GitHub) have dashed label outlines. Lines that exist only on GitHub are dashed.
- Confirmations and name or message inputs appear in a box over the panel.

Layouts:

1. **Branch columns** (default): one column per branch with its name on top, newest commit on top, a short commit code beside each point. The message shows on hover or selection.
2. **Commit list**: newest commit on top, one row per commit with its message, branch lines on the left.
3. **Metro map**: time runs left to right, one track per branch. Opens at the newest end.

The "fake an edit" and "Reset" buttons exist only in the prototype.

## Moving

- Clicking a commit selects it. A "Go here" button moves to it.
- Moving to a commit on a branch also moves onto that branch.
- With uncommitted changes, the user first chooses: move without committing, commit and move, or cancel.
- Moving without committing leaves the changes with the commit where they were made. The map shows them there as a hollow point, and they are restored on return.

## Actions

- **New branch**: always available. Asks for a name, starts at the commit HEAD is on, and moves onto it.
- **New commit**: available only when there are uncommitted changes. Commits all of them with a message the user types. On an old commit, it also asks for a name and puts the new commit on a new side branch.
- **Merge**: merges the selected branch into the branch the user is on. Not available with uncommitted changes. Always creates a merge commit, so the lines visibly join. On a conflict, the user chooses "Ask Claude to resolve" or "Cancel merge".
- **Remove**: permanently delete the commit the user is on, then move to the latest commit of the current branch. Not available while on uncommitted changes; they must be committed first. Removing a commit in the middle keeps the later ones; if that causes a conflict, the removal is cancelled and nothing changes. A commit with a branch coming directly out of it cannot be removed. Any other shared commit can be removed: only the current branch changes, the other branches keep the original history, and the map then shows them as separate lines. The first commit cannot be removed. A merge commit can be removed only if it is the latest one, which undoes the merge.
- **Delete side branch**: warns if the branch has commits that exist nowhere else. The main branch cannot be deleted.
- **Promote**: make a side branch the main branch. The promoted branch is renamed to `main`. The old main branch becomes a side branch named `old-main`, then `old-main-2`, `old-main-3` on later promotes.

Remove, Promote and Merge ask for confirmation, saying in one line what will change. Moving and creating do not.

Buttons run git directly. Claude is asked only when something needs judgment, such as a merge conflict.

## GitHub

The plugin only reads from GitHub. It never pushes. After a change that makes GitHub differ, it warns the user, who pushes themselves.
