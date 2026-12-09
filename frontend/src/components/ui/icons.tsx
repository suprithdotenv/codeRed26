import type { SVGProps } from "react";

/** A four-pointed, softly curved sparkle in the spirit of the Gemini mark, drawn as an outline so it sits in the same
 *  family and stroke weight as the lucide icons around it. Accepts the same className and strokeWidth props. */
export function GeminiSparkle({ className, strokeWidth = 2, ...rest }: SVGProps<SVGSVGElement> & { strokeWidth?: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className} {...rest}>
      <path d="M12 2.75c.55 4.85 4.4 8.7 9.25 9.25-4.85.55-8.7 4.4-9.25 9.25-.55-4.85-4.4-8.7-9.25-9.25 4.85-.55 8.7-4.4 9.25-9.25Z" />
    </svg>
  );
}
