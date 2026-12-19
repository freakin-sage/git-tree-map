# git-tree

A visual map of a repository's history that lets the user see and control its branches and commits.

## Language

**Map**:
The picture of the whole history, with branches as colored lines and commits as points on them.
_Avoid_: Graph, diagram

**Map mode**:
Which branches the Map shows: local only, or local and remote.

**Main branch**:
The branch that holds the current version of the project.
_Avoid_: Trunk, master

**Side branch**:
Any branch that is not the Main branch.
_Avoid_: Feature branch

**Promote**:
To make a Side branch the Main branch, so that the two swap roles.
_Avoid_: Appoint

**Move**:
To go to another commit, and onto its branch.
_Avoid_: Checkout, switch, go

**Shared commit**:
A commit that belongs to more than one branch.

**Uncommitted changes**:
Edits that are not yet part of any commit.
_Avoid_: Unsaved changes

**Remove**:
To permanently delete the commit the user is on.
_Avoid_: Revert, undo
