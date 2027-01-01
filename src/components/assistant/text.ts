// The words the assistant screens use: what each permission is called and reveals, what a connection
// last did, and a plain sentence for every refusal the server can give here.
import { ApiError } from '../../api.ts'
import { problemText } from '../access/parts.tsx'

export interface PermissionText {
  /** The short name on the tick box. */
  label: string
  /** One line: what the assistant learns or may do. */
  reveals: string
}

/** The permissions, in the order they are offered. The server calls them scopes. */
export const PERMISSIONS: Record<string, PermissionText> = {
  status: {
    label: 'Whether things are up',
    reveals:
      'Counts, and the state of each app under a meaningless ID. No names and no addresses. Every connection has this.',
  },
  catalog: {
    label: 'Names and groups',
    reveals: 'App names, tags, descriptions, group names and layout names. Reveals what you run.',
  },
  history: {
    label: 'What happened before',
    reveals: 'Recorded warnings, outages and recoveries, and past check results. Reveals when things were down.',
  },
  links: {
    label: 'Launch links',
    reveals:
      'The web address of each app you approve further down, without sign-in details. Reveals where your services are.',
  },
  propose: {
    label: 'Draft a layout',
    reveals: 'May create a draft layout for you to review. Nothing changes until you approve it here.',
  },
}

export const permissionLabel = (id: string): string => PERMISSIONS[id]?.label ?? id

/** What a connection last asked for, in plain words. */
export function lastAsked(route: string | null): string {
  switch (route) {
    case 'whoami':
      return 'a connection test'
    case 'summary':
      return 'the summary'
    case 'apps':
      return 'the list of apps'
    case 'app':
      return 'one app'
    case 'changes':
      return 'what changed'
    case 'history':
      return 'check history'
    case 'layouts':
      return 'the list of layouts'
    case 'propose':
      return 'drafted a layout'
    default:
      return route ?? ''
  }
}

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** What to tell the owner for each refusal on the assistant screens. */
export function assistantProblem(err: unknown): string {
  if (err instanceof ApiError && !err.unreachable)
    switch (err.code) {
      // Connections
      case 'name_required':
        return 'Give the connection a name, for example "Laptop".'
      case 'layouts_required':
        return 'Choose at least one layout this connection may see.'
      case 'no_such_layout':
        return 'One of the chosen layouts no longer exists. Close this, open it again and choose once more.'
      case 'bad_expiry':
        return err.message || 'Choose how long the connection lasts: between 1 and 366 days.'
      case 'too_many':
        return 'There are already as many connections as FOCUS Home allows. Remove one that is no longer used.'
      case 'no_such_credential':
        return 'This connection no longer exists.'
      case 'revoked':
        return 'This connection was revoked, so it cannot be changed or given a new credential. Connect the assistant again instead.'
      case 'still_active':
        return 'This connection still works. Revoke it first, then remove it.'
      // Launch links
      case 'no_such_app':
        return 'That app is no longer in this layout.'
      case 'no_link':
        return err.message || 'This app has no web address that can be shared.'
      // Drafts
      case 'no_such_proposal':
        return 'This draft no longer exists.'
      case 'expired':
        return 'This draft has expired. Ask the assistant for a new one.'
      case 'already_decided':
        return 'This draft was already approved or rejected, perhaps in another window. Nothing was changed just now.'
      case 'credential_invalid':
        return 'The connection that made this draft has been revoked, has expired or may no longer draft for this layout. The draft can be rejected, not approved.'
      case 'layout_gone':
        return 'The layout this draft was made from no longer exists, so there is nothing to apply it to.'
      case 'apps_changed':
        return 'Some apps in this draft were removed or hidden after it was made. Take them out of the draft, then approve it.'
      case 'conflict':
        return 'The layout was changed after this draft was made, so it cannot be rearranged from the draft. You can still create the draft as a new layout.'
      case 'not_applied':
        return 'There is nothing to undo: this draft is not applied.'
      case 'changed_since':
        return 'The layout was changed after the draft was applied. Undo would throw those changes away, so nothing was done.'
      case 'last_layout':
        return 'This is the only layout left, so it cannot be deleted. Create another layout first.'
      case 'no_snapshot':
        return 'The earlier version of the layout was not kept, so this cannot be undone.'
      case 'invalid':
        return err.message || 'That change is not valid.'
    }
  return problemText(err)
}
