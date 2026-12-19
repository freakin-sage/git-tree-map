# git-tree

A Claude Code plugin (mod) that adds a `/git-tree` command. It opens an interactive map of your repository's branches and commits in the side panel. It runs plain `git` on your computer and never pushes.

## Use

In a session whose folder is a git repository, type `/git-tree`. To show another repository, name it: `/git-tree ~/code/my-app`.

<img width="576" height="852" alt="image" src="https://github.com/user-attachments/assets/1132ba0a-23a9-4d43-abba-b254ec10f676" />

## What you can do

- Click a commit to select it, then **Go here** to move to it.
- **New commit**, **New branch**, **Merge**, **Remove commit**, **Delete** a side branch.
- **Promote** a side branch to be the new `main`; the old one is kept as `old-main`.
- Switch between three layouts: Branch columns, Commit list and Metro map.
- **Local + GitHub** also shows remote branches.

The map updates by itself. Uncommitted changes can stay with the commit where you made them, and come back when you return. A merge conflict can be handed to Claude or cancelled.

## Repositories from GitHub

No GitHub sign-in or connection to the plugin is needed: it uses the `git` already on your computer. It doesn't clone from a link, so clone the repository first, then point the plugin at the folder:

```bash
git clone https://github.com/OWNER/REPO.git
```

```
/git-tree REPO
```

Cloning sets up the remote, so **Local + GitHub** works right away. In that mode the plugin fetches from GitHub (about once a minute) and never pushes.

A private repository needs your computer to be signed in to an account with access (saved credentials, `gh auth login` or an SSH key). If a fetch fails, the panel doesn't say so and shows the remote branches as of the last successful fetch.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install git-tree --marketplace freakin-sage/git-tree-map
```

In the Claude desktop app: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `freakin-sage/git-tree-map`, then **Add plugin**.

The map is drawn in the desktop app.

## License

MIT
