// The shared building blocks of the interface. The parts live in src/components/ui/; import from here.

export { ConfirmButton, type ConfirmButtonProps } from './ui/ConfirmButton.tsx'
export { Meter, Sparkline } from './ui/charts.tsx'
export { Field, Row, Segmented, Switch, VisuallyHidden } from './ui/controls.tsx'
export { BottomSheet, Drawer, type DrawerProps, Modal, type ModalProps } from './ui/Dialog.tsx'
export { useIsNarrow, useMediaQuery, useOutside, useReducedMotion } from './ui/hooks.ts'
export { AUTOFOCUS_ATTR, dialogOpen, focusableIn, type LayerOptions, useLayer } from './ui/layers.ts'
export { StatusBadge, type StatusBadgeProps, StatusLabel } from './ui/StatusBadge.tsx'
export { type UnsavedChangesGuard, UnsavedChangesPrompt, useUnsavedChangesGuard } from './ui/unsaved.tsx'
export { evenColumns, useEvenColumns } from './ui/useEvenColumns.ts'
