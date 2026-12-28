"use client";

import { useSite } from "./I18n";

/**
 * A link to another site, in a new tab. The arrow is only drawn; screen readers hear "opens in a new tab" instead.
 * `row`: the link of a whole row (its parent is `relative`): all of the row can be clicked, only the words are its name.
 */
export default function Ext({ href, children, className = "", row = false }: { href: string; children: React.ReactNode; className?: string; row?: boolean }) {
  const { t } = useSite();
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={`underline-offset-2 ${row ? "after:absolute after:inset-0 after:content-[''] hover:underline" : "text-[var(--ice)] underline"} ${className}`}
    >
      {typeof children === "string" ? children.replace(/\s*↗$/, "") : children}
      {!row && <span aria-hidden="true"> ↗</span>}
      <span className="sr-only"> ({t("link.newTab")})</span>
    </a>
  );
}
