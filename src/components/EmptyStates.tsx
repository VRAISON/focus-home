// What the dashboard says when there is nothing of the owner's own to show yet: an empty layout, and
// the example layout, which is always named as an example and can be removed in one place.
import { FlaskConical, Plus } from 'lucide-react'
import { useState } from 'react'
import { api } from '../api.ts'
import { useStore } from '../store.ts'
import { ConfirmButton } from './ui.tsx'

/** Shown in place of the groups while a layout has no applications. */
export function EmptyLayout() {
  const admin = useStore((s) => s.session.admin)
  const { setUI, setGate } = useStore()
  return (
    <div className="roomy mx-auto mt-6 w-full max-w-md rounded-[18px] border border-dashed border-line-2 p-6 text-center sm:p-8">
      <h2 className="text-[15px] font-semibold">This layout is empty</h2>
      <p className="mt-1.5 text-[13px] leading-relaxed text-fg-2">
        {admin
          ? 'Add your first application: paste its link and give it a name. Adding one contacts nothing; it only keeps the link.'
          : 'The owner has not added any applications to this layout yet.'}
      </p>
      {admin && (
        <>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <button type="button" className="btn primary" onClick={() => setUI({ editor: {} })}>
              <Plus size={14} aria-hidden />
              Add an application
            </button>
            <button type="button" className="btn" onClick={() => setUI({ importer: true })}>
              Import services
            </button>
          </div>
          <p className="mt-3 text-[12px] leading-relaxed text-mute">
            Importing reads bookmarks, a list of addresses or a file from another dashboard, and shows you everything
            before it is added.{' '}
            <button type="button" className="linkish" onClick={() => setGate('welcome')}>
              Other ways to start
            </button>
          </p>
        </>
      )}
    </div>
  )
}

/** Shown above the example layout: what it is, and the way to get rid of it. */
export function ExampleBanner() {
  const profile = useStore((s) => s.profile)
  const profiles = useStore((s) => s.profiles)
  const admin = useStore((s) => s.session.admin)
  const offline = useStore((s) => s.offline)
  const { setProfiles, switchProfile, toast, setUI } = useStore()
  const [busy, setBusy] = useState(false)
  if (!profile?.settings.demo) return null
  const remove = async () => {
    setBusy(true)
    try {
      // There is always a layout to land on: one that exists, or a new empty one.
      let list = profiles
      let next = list.find((p) => p.id !== profile.id && p.isDefault) ?? list.find((p) => p.id !== profile.id)
      if (!next) {
        const made = await api.createProfile('Home')
        list = made.profiles
        next = list.find((p) => p.id === made.profile.id)!
      }
      if (list.find((p) => p.id === profile.id)?.isDefault) list = (await api.makeDefault(next.id)).profiles
      setUI({ edit: false })
      const after = await api.deleteProfile(profile.id)
      setProfiles(after.profiles)
      await switchProfile(next.id)
      toast('The example was removed.')
    } catch (e: any) {
      toast(e?.message ?? 'The example could not be removed.', 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="roomy access-note flex-wrap items-center" role="note" data-example-banner="">
      <FlaskConical size={15} className="flex-none text-[var(--warn)]" aria-hidden />
      <p className="min-w-0 flex-1 basis-[220px]">
        <b className="font-semibold text-fg">This is the example.</b> Every application, status and number here is made
        up, and nothing is contacted.
      </p>
      {admin && !offline && (
        <ConfirmButton
          className="btn"
          disabled={busy}
          onConfirm={() => void remove()}
          confirmLabel="Remove it for good"
          title="Deletes the example layout. Your own layouts are not touched."
        >
          Remove the example
        </ConfirmButton>
      )}
    </div>
  )
}
