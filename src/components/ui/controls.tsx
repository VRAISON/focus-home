import { cloneElement, isValidElement, type ReactElement, type ReactNode, useId } from 'react'

export function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  /** What the switch turns on, for a screen reader. */
  label?: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="switch"
      onClick={() => onChange(!checked)}
    />
  )
}

/** A short row of choices where exactly one is on. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T
  options: { value: T; label: ReactNode; title?: string }[]
  onChange: (v: T) => void
  /** What is being chosen, for a screen reader. */
  label?: string
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset cannot be laid out inline without changing how the row looks
    <div
      role="group"
      aria-label={label}
      className="inline-flex max-w-full flex-wrap rounded-[10px] border border-line bg-surface p-[2px]"
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`flex min-h-[26px] items-center gap-1.5 rounded-[8px] px-2.5 text-[12px] font-medium transition-colors [@media(max-width:639.98px),(pointer:coarse)]:min-h-[44px] [@media(max-width:639.98px),(pointer:coarse)]:px-3 ${value === o.value ? 'bg-surface-3 text-fg shadow-sm' : 'text-mute hover:text-fg-2'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** A setting: what it is on the left, its control on the right. */
export function Row({ title, help, children }: { title: string; help?: string; children: ReactNode }) {
  return (
    // On a narrow panel a wide control drops under its title instead of squeezing it or running off the edge.
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5">
      <div className="min-w-0 flex-1 basis-[150px]">
        <div className="text-[13px] font-medium text-fg">{title}</div>
        {help && <div className="mt-0.5 text-[11.5px] leading-snug text-mute">{help}</div>}
      </div>
      <div className="min-w-0 max-w-full">{children}</div>
    </div>
  )
}

/**
 * A labelled form control. Pass one input, select or textarea as the child: it is tied to the label,
 * and to the help text when there is some.
 */
export function Field({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
  const id = useId()
  const helpId = `${id}-help`
  const control = isValidElement(children) ? (children as ReactElement<Record<string, unknown>>) : null
  const controlId = (control?.props.id as string | undefined) ?? id
  return (
    <div className="block">
      <label className="label" htmlFor={controlId}>
        {label}
      </label>
      {control
        ? cloneElement(control, {
            id: controlId,
            'aria-describedby': help ? helpId : (control.props['aria-describedby'] as string | undefined),
          })
        : children}
      {help && (
        <span id={helpId} className="mt-1 block text-[11px] leading-snug text-mute">
          {help}
        </span>
      )}
    </div>
  )
}

/** Text that only a screen reader reads. */
export function VisuallyHidden({ children }: { children: ReactNode }) {
  return <span className="sr-only">{children}</span>
}
