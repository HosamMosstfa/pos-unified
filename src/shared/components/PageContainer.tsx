import type { ReactNode } from 'react';

interface PageContainerProps {
  header?: ReactNode;
  children: ReactNode;
  scrollable?: boolean;
}

export function PageContainer({ header, children, scrollable = true }: PageContainerProps) {
  return (
    <div className="h-full w-full flex flex-col min-h-0 overflow-hidden gap-3">
      {header && <div className="shrink-0">{header}</div>}
      <div
        className={`flex-1 min-h-0 flex flex-col ${
          scrollable ? 'overflow-y-auto custom-scrollbar pr-0.5' : 'overflow-hidden'
        }`}
      >
        {children}
      </div>
    </div>
  );
}
