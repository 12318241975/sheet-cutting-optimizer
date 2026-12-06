/** The keyboard shortcuts dialog, opened with "?". */
import { useEffect, useRef } from 'react'
import './shortcuts.css'

const SHORTCUTS: [keys: string, what: string][] = [
  ['Ctrl + Enter', 'Solve'],
  ['Ctrl + S', 'Save project'],
  ['Ctrl + O', 'Load project'],
  ['Ctrl + P', 'Export PDF'],
  ['?', 'Show this list'],
  ['Drag', 'Move a piece (snaps to edges and neighbours, kerf applied)'],
  ['R / double-click', 'Rotate the selected piece 90°'],
  ['Shift / Ctrl + click', 'Add a piece to the selection'],
  ['Shift + drag', 'Select pieces in a box (also when starting on a piece)'],
  ['Arrows (Shift)', 'Nudge 1 mm (10 mm)'],
  ['Delete / Backspace', 'Send selected pieces to the Unplaced tray'],
  ['L', 'Lock or unlock the selected pieces'],
  ['Ctrl + Z / Ctrl + Shift + Z', 'Undo / redo'],
  ['Ctrl + wheel', 'Zoom'],
  ['Drag empty space / Space + drag', 'Pan'],
]

export function ShortcutsHelp({ open, onClose }: { open: boolean; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal?.()
    if (!open && d.open) d.close?.()
  }, [open])

  return (
    <dialog ref={ref} className="shortcuts" onClose={onClose} aria-label="Keyboard shortcuts">
      <h2>Keyboard shortcuts</h2>
      <table>
        <tbody>
          {SHORTCUTS.map(([k, w]) => (
            <tr key={k}>
              <th scope="row">
                <kbd>{k}</kbd>
              </th>
              <td>{w}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" onClick={onClose} autoFocus>
        Close
      </button>
    </dialog>
  )
}
