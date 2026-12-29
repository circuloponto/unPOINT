/** Library sounds sent to Clatter from another screen (kept phrases): they wait here until Clatter opens and takes them into a bank. */
import { create } from 'zustand';

export interface InboxItem { id: string; bank: 'P' | 'Q' }

export const useClatterInbox = create<{ items: InboxItem[]; push: (ids: string[], bank: 'P' | 'Q') => void; take: () => InboxItem[] }>((set, get) => ({
  items: [],
  push: (ids, bank) => set((s) => ({ items: [...s.items.filter((x) => !ids.includes(x.id)), ...ids.map((id) => ({ id, bank }))] })),
  take: () => { const items = get().items; set({ items: [] }); return items; },
}));
