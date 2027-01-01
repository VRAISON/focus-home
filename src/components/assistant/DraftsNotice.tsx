// The line under the header that says an assistant's draft is waiting, and the link an assistant
// hands out (`/?proposal=<id>`), which opens the review once the owner is signed in.
import { Bot } from 'lucide-react'
import { useEffect } from 'react'
import { api } from '../../api.ts'
import { useStore } from '../../store.ts'
import { useAssistant } from './state.ts'

const PARAM = 'proposal'
/** Ids look like `prop_` and a few letters; anything else in the address is ignored. */
const ID = /^[A-Za-z0-9_-]{4,80}$/

/** The draft named in the address this page was opened with. Read once, before anything can change the address. */
let linked: string | null = (() => {
  try {
    const value = new URLSearchParams(window.location.search).get(PARAM)
    return value && ID.test(value) ? value : null
  } catch {
    return null
  }
})()

function dropFromAddress() {
  const url = new URL(window.location.href)
  if (!url.searchParams.has(PARAM)) return
  url.searchParams.delete(PARAM)
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
}

/**
 * Opens the review for a link such as `/?proposal=prop_abc`. If nobody is signed in, the sign-in
 * screen comes first and the review opens right after it. Only the owner can review a draft.
 */
export function useProposalLink() {
  const gate = useStore((s) => s.gate)
  const role = useStore((s) => s.session.role)
  const owner = useStore((s) => s.session.admin)
  const offline = useStore((s) => s.offline)
  useEffect(() => {
    if (!linked || gate !== 'app' || !role || offline) return
    const id = linked
    linked = null
    dropFromAddress()
    const { setUI, toast } = useStore.getState()
    if (owner) setUI({ proposal: id })
    else toast('Only the owner can review a draft layout.', 'error')
  }, [gate, role, owner, offline])
}

/** Keeps the number of waiting drafts fresh while the owner has the dashboard open. */
function useWaitingDrafts() {
  const owner = useStore((s) => s.session.admin)
  const gate = useStore((s) => s.gate)
  const offline = useStore((s) => s.offline)
  const active = owner && gate === 'app' && !offline
  useEffect(() => {
    const { refresh, clear } = useAssistant.getState()
    if (!active) {
      clear()
      return
    }
    void refresh()
    // Asked again only while assistant access is on: with it off there can be no new draft.
    const again = () => {
      if (!document.hidden && useAssistant.getState().enabled) void refresh()
    }
    const t = setInterval(again, 60_000)
    document.addEventListener('visibilitychange', again)
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', again)
    }
  }, [active])
}

/** "An assistant drafted a layout for you to review", shown to the owner while a draft is waiting. */
export function DraftsNotice() {
  useProposalLink()
  useWaitingDrafts()
  const waiting = useAssistant((s) => s.waiting)
  const owner = useStore((s) => s.session.admin)
  const setUI = useStore((s) => s.setUI)
  if (!owner || waiting === 0) return null
  return (
    <div
      className="roomy flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[12px] border border-line-2 bg-surface px-3 py-2 text-[12.5px] text-fg-2"
      data-drafts-waiting={waiting}
    >
      <Bot size={15} className="flex-none text-mute" aria-hidden />
      <p className="min-w-0 flex-1 basis-[200px]">
        <span className="font-medium text-fg">
          {waiting === 1 ? 'An assistant drafted a layout' : `Assistants drafted ${waiting} layouts`}
        </span>{' '}
        for you to review. Nothing has been changed.
      </p>
      <button
        type="button"
        className="btn"
        onClick={async () => {
          // One draft opens straight away; several are chosen from the list in Settings.
          const drafts = await api
            .proposals()
            .then((r) => r.proposals.filter((p) => p.status === 'draft'))
            .catch(() => [])
          if (drafts.length === 1) setUI({ proposal: drafts[0].id })
          else setUI({ settings: 'assistant' })
        }}
      >
        {waiting === 1 ? 'Review the draft' : 'Review the drafts'}
      </button>
    </div>
  )
}
