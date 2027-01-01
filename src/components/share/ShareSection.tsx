// The two entry points in Settings, Layouts: hand a layout to someone else as a file, and make a
// new layout from such a file or from a recipe that ships with FOCUS Home.
import { FilePlus2, Share2 } from 'lucide-react'
import { useState } from 'react'
import { Row } from '../ui.tsx'
import { AddLayoutDialog } from './AddLayoutDialog.tsx'
import { ShareLayoutDialog } from './ShareLayoutDialog.tsx'
import { NOT_A_BACKUP } from './text.ts'

export function ShareSection() {
  const [open, setOpen] = useState<'share' | 'add' | null>(null)
  return (
    <div className="roomy mb-5" data-share-section="">
      <h3 className="eyebrow mb-2">Share and recipes</h3>
      <div className="rounded-[12px] border border-line px-3">
        <Row
          title="Share this layout"
          help="A file with the groups, the names and the look, for someone else to start from. No addresses unless you add them."
        >
          <button type="button" className="btn" onClick={() => setOpen('share')}>
            <Share2 size={13} aria-hidden />
            Share
          </button>
        </Row>
        <div className="h-px bg-line" />
        <Row
          title="Add from a file or recipe"
          help="Makes a new layout from a share file or a built-in recipe. Nothing you have is overwritten."
        >
          <button type="button" className="btn" onClick={() => setOpen('add')}>
            <FilePlus2 size={13} aria-hidden />
            Add
          </button>
        </Row>
      </div>
      <p className="mt-2 text-[11.5px] leading-snug text-mute">{NOT_A_BACKUP}</p>
      <ShareLayoutDialog open={open === 'share'} onClose={() => setOpen(null)} />
      <AddLayoutDialog open={open === 'add'} onClose={() => setOpen(null)} />
    </div>
  )
}
