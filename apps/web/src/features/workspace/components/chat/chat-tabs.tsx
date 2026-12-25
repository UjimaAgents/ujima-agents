import { memo, useCallback } from "react";

export interface ChatTab {
  id: string;
  label: string;
  count?: number;
  countVariant?: "default" | "warning";
}

export const ChatTabs = memo(function ChatTabs({
  tabs,
  activeTab,
  onTabChange,
}: {
  tabs: ChatTab[];
  activeTab: string;
  onTabChange: (id: string) => void;
}) {
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const currentIndex = tabs.findIndex((t) => t.id === activeTab);
      let nextIndex: number | null = null;

      switch (e.key) {
        case "ArrowRight":
          nextIndex = (currentIndex + 1) % tabs.length;
          break;
        case "ArrowLeft":
          nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
          break;
        case "Home":
          nextIndex = 0;
          break;
        case "End":
          nextIndex = tabs.length - 1;
          break;
        default:
          return;
      }

      e.preventDefault();
      if (nextIndex !== null && tabs[nextIndex]) {
        onTabChange(tabs[nextIndex].id);
      }
    },
    [tabs, activeTab, onTabChange],
  );

  return (
    <div
      role="tablist"
      className="flex shrink-0 overflow-x-auto border-b [scrollbar-width:none] border-zinc-200/50 bg-white/80 px-4 backdrop-blur-sm dark:border-zinc-800/50 dark:bg-[#09090b]/80"
      onKeyDown={handleKeyDown}
    >
      {tabs.map((tab) => (
        <button
          key={tab.id}
          role="tab"
          aria-selected={activeTab === tab.id}
          onClick={() => onTabChange(tab.id)}
          className={`relative shrink-0 px-3 py-2 text-xs font-medium transition ${
            activeTab === tab.id
              ? "text-violet-600 dark:text-violet-400"
              : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-300"
          }`}
        >
          {tab.label}
          {tab.count != null && (
            <span
              className={`ml-1 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                tab.countVariant === "warning"
                  ? "bg-amber-100 text-amber-700 dark:bg-amber-500/10 dark:text-amber-400"
                  : "text-zinc-400"
              }`}
            >
              {tab.count}
            </span>
          )}
          {activeTab === tab.id && (
            <div className="absolute bottom-0 left-0 h-0.5 w-full bg-violet-600 dark:bg-violet-400" />
          )}
        </button>
      ))}
    </div>
  );
});
