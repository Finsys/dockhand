# Upgrade notes

Behaviour changes to check before you update Dockhand. A release that is not listed here needs no action.

## 1.0.62

These changes affect **git stacks** that use an additional env file or a context directory, and stacks deployed through a **Hawser** agent. Nothing changes for stacks that use neither.

### The additional env file is applied even when it lies outside the context directory

**Before:** an additional env file kept outside the compose or context directory (for example `envs/prod.env` next to a stack in `stacks/app/`) was not copied with the stack, so its values never reached the deploy.

**Now:** Dockhand copies it into the stack directory as `.dockhand-additional.env` and applies it on every deploy, start and restart.

**Check before updating:** the variables in that file. Values that were silently missing until now will be set after the first deploy, which can change how the containers start.

More: [How env files work](https://dockhand.pro/manual/#how-env-files-work), issue [#1018](https://github.com/Finsys/dockhand/issues/1018)

### Hawser deploys also apply the `.env` beside the compose file

**Before:** a stack deployed through a Hawser agent, with an additional env file configured and the compose file in a subdirectory of its context directory, used only the additional env file and ignored the `.env` next to the compose file.

**Now:** a Hawser deploy reads the same files in the same order as a local one: the `.env` beside the compose file, then the additional env file, then the variables set in Dockhand.

**Check before updating:** stacks on Hawser environments whose repository has a `.env` next to the compose file. Its values now take part in the deploy.

### A change to only the env file redeploys

**Before:** a webhook or scheduled sync redeployed a git stack only when files inside its compose or context directory changed.

**Now:** a change to the additional env file alone also redeploys the stack.

**Check before updating:** if you commit env file changes that should not go live straight away, turn off the webhook or the scheduled sync for that stack first.

More: [Webhooks](https://dockhand.pro/manual/#stacks-webhooks)

### Changing the context directory removes the old files on the host

**Before:** after you narrowed a stack's context directory, the files the old, wider context had copied to the host stayed there.

**Now:** the next deploy removes the files the old context put on the host. Compose files, `.env` files and files changed on the host since the deploy are kept.

**Check before updating:** if a stack mounts files from its own directory, make sure the new context still contains everything the containers read.

More: [Context directory](https://dockhand.pro/manual/#context-directory)
