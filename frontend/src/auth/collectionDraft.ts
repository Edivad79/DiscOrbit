export interface CollectionDraftState<TItem> {
  items: TItem[];
  dirty: boolean;
}

export function createDraft<TItem>(initialItems: TItem[]): CollectionDraftState<TItem> {
  return { items: [...initialItems], dirty: false };
}

export function stageAddItem<TItem>(
  draft: CollectionDraftState<TItem>,
  item: TItem,
): CollectionDraftState<TItem> {
  return { items: [...draft.items, item], dirty: true };
}

export function discardDraft<TItem>(savedItems: TItem[]): CollectionDraftState<TItem> {
  return { items: [...savedItems], dirty: false };
}
