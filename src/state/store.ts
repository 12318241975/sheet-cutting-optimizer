/**
 * App state (Zustand). Inputs and settings persist to localStorage so the last
 * session comes back on reload.
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { DEFAULT_SETTINGS, type Settings } from '../types'

export const EXAMPLE_PIECES = '600x400x4, side panel\n300x300x10\n150x75x24, spacer'
export const EXAMPLE_STOCK = '1220x2440x3\n1000x2000x*'

export interface InputsState {
  piecesText: string
  stockText: string
  settings: Settings
  rotationOverrides: Record<string, boolean>
  projectName: string
  setProjectName(n: string): void
  setPiecesText(t: string): void
  setStockText(t: string): void
  setSettings(s: Settings): void
  setRotationOverrides(o: Record<string, boolean>): void
}

export const useInputs = create<InputsState>()(
  persist(
    (set) => ({
      piecesText: '',
      stockText: '',
      settings: DEFAULT_SETTINGS,
      rotationOverrides: {},
      projectName: '',
      setProjectName: (projectName) => set({ projectName }),
      setPiecesText: (piecesText) => set({ piecesText }),
      setStockText: (stockText) => set({ stockText }),
      setSettings: (settings) => set({ settings }),
      setRotationOverrides: (rotationOverrides) => set({ rotationOverrides }),
    }),
    {
      name: 'sco-inputs',
      version: 2,
      // v2: inputs start empty, kerf 0, improvement 3000 ms. Drop the old
      // example text and untouched old defaults; keep anything the user changed.
      migrate: (persisted, version) => {
        const p = { ...((persisted ?? {}) as Partial<InputsState>) }
        if (version < 2) {
          if (p.piecesText === EXAMPLE_PIECES) p.piecesText = ''
          if (p.stockText === EXAMPLE_STOCK) p.stockText = ''
          if (p.settings) {
            const st = { ...p.settings }
            if (st.kerf === 30) st.kerf = 0
            if (st.improveMs === 2000) st.improveMs = 3000
            p.settings = st
          }
        }
        return p as InputsState
      },
      // New settings fields added later fall back to defaults.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<InputsState>
        return {
          ...current,
          ...p,
          settings: {
            ...DEFAULT_SETTINGS,
            ...p.settings,
            weights: { ...DEFAULT_SETTINGS.weights, ...p.settings?.weights },
          },
        }
      },
    },
  ),
)
