import { useVirtualizer } from '@tanstack/react-virtual';
import { useRef, type ReactNode, type RefObject } from 'react';

interface VirtualListProps<T> {
  items: readonly T[];
  estimatedRowHeight: number;
  scrollRef?: RefObject<HTMLElement | null>;
  className?: string;
  getKey: (item: T, index: number) => string | number;
  children: (item: T, index: number) => ReactNode;
}

export function VirtualList<T>({
  items,
  estimatedRowHeight,
  scrollRef: externalScrollRef,
  className,
  getKey,
  children,
}: VirtualListProps<T>) {
  const internalScrollRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack's row methods are consumed in this render only.
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => externalScrollRef?.current ?? internalScrollRef.current,
    estimateSize: () => estimatedRowHeight,
    getItemKey: (index) => {
      const item = items[index];
      return item === undefined ? index : getKey(item, index);
    },
    overscan: 12,
  });

  return (
    <div ref={internalScrollRef} className={className}>
      <div className="relative w-full" style={{ height: `${String(virtualizer.getTotalSize())}px` }}>
        {virtualizer.getVirtualItems().map((row) => {
          const item = items[row.index];
          if (item === undefined) return null;
          return (
            <div
              key={row.key}
              ref={virtualizer.measureElement}
              data-index={row.index}
              className="absolute left-0 top-0 w-full"
              style={{ transform: `translateY(${String(row.start)}px)` }}
            >
              {children(item, row.index)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
