import { create } from 'zustand'
import { persist } from 'zustand/middleware'

interface AdminStore {
  selectedBrand:       string | null
  selectedModel:       string | null
  urlRegistryId:       number | null
  extractionOutputId:  number | null  // from Run A response — used by Normalizer
  normalizedId:        number | null  // from /extraction/normalise — used by validate-pre-ui
  finalId:             number | null  // from promote-normalized or resolve-conflicts
  enrichmentRunId:     number | null  // from /extraction/enrich — used by resolve-conflicts

  setPhone:              (brand: string, model: string, urlRegistryId: number) => void
  setExtractionOutputId: (id: number) => void
  setNormalizedId:       (id: number) => void
  setFinalId:            (id: number) => void
  setEnrichmentRunId:    (id: number) => void
  clear:                 () => void
}

export const useAdminStore = create<AdminStore>()(
  persist(
    (set) => ({
      selectedBrand:      null,
      selectedModel:      null,
      urlRegistryId:      null,
      extractionOutputId: null,
      normalizedId:       null,
      finalId:            null,
      enrichmentRunId:    null,

      setPhone: (brand, model, urlRegistryId) =>
        set({
          selectedBrand: brand,
          selectedModel: model,
          urlRegistryId,
          // Reset downstream IDs when phone changes
          extractionOutputId: null,
          normalizedId:       null,
          finalId:            null,
          enrichmentRunId:    null,
        }),

      setExtractionOutputId: (id) => set({ extractionOutputId: id }),
      setNormalizedId:       (id) => set({ normalizedId: id }),
      setFinalId:            (id) => set({ finalId: id }),
      setEnrichmentRunId:    (id) => set({ enrichmentRunId: id }),

      clear: () =>
        set({
          selectedBrand:      null,
          selectedModel:      null,
          urlRegistryId:      null,
          extractionOutputId: null,
          normalizedId:       null,
          finalId:            null,
          enrichmentRunId:    null,
        }),
    }),
    { name: 'admin-store' },
  ),
)
