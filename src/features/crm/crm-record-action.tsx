import type { ReactNode } from "react";

type Intent = "edit" | "archive" | "delete";

const tones: Record<Intent, string> = {
  edit: "border-line bg-white text-harbor hover:bg-sea-glass/40",
  archive: "border-[#ecd5cf] bg-[#fffaf8] text-[#9f493c] hover:bg-[#fff0eb]",
  delete: "border-[#d9aaa3] bg-[#fff0eb] text-[#8f382e] hover:bg-[#ffe4dd]",
};

export function CrmRecordAction({ children, intent }: Readonly<{ children: ReactNode; intent: Intent }>) {
  return (
    <summary className={`inline-flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl border px-3 text-xs font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tide [&::-webkit-details-marker]:hidden ${tones[intent]}`}>
      {children}
    </summary>
  );
}
