"use client";

import { Icon } from "@/components/ui/Icon";

export function PrintButton({ label }: { label: string }) {
  return (
    <button type="button" className="btn btn--primary btn--sm" onClick={() => window.print()}>
      <Icon name="copy" />
      {label}
    </button>
  );
}
