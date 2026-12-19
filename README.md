# git-tree

A Claude Code plugin (mod) that adds a `/git-tree` command. It opens an interactive map of your repository's branches and commits in the side panel. It runs plain `git` on your computer and never pushes.

## Use

In a session whose folder is a git repository, type `/git-tree`. To show another repository, name it: `/git-tree ~/code/my-app`.

<img width="579" height="852" alt="image" src="https://github.com/user-attachments/assets/2f171352-5e5c-4a9d-afb8-849503a42aa6" />

## What you can do

- Click a commit to select it, then **Go here** to move to it.
- **New commit**, **New branch**, **Merge**, **Remove commit**, **Delete** a side branch.
- **Promote** a side branch to be the new `main`; the old one is kept as `old-main`.
- Switch between three layouts: Branch columns, Commit list and Metro map.
- **Local + GitHub** also shows remote branches.

The map updates by itself. Uncommitted changes can stay with the commit where you made them, and come back when you return. A merge conflict can be handed to Claude or cancelled.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install git-tree --marketplace freakin-sage/git-tree-map
```

In the Claude desktop app: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `freakin-sage/git-tree-map`, then **Add plugin**.

The map is drawn in the desktop app.

## License

MIT
