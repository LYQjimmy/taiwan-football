import { useId } from "react";
import {
  getCompetitionBadgeTypography,
  resolveCompetitionBadgeVisual,
} from "../../lib/matches/competition-colors";

type CompetitionBadgeProps = {
  slug: string;
  fallbackCode?: string | null;
  size?: number;
  className?: string;
};

/**
 * Pure geometric inline-SVG competition identity badge.
 * Uses only solid colors, borders, stripes, and short English abbreviations
 * (no external images or trademarked league logos) for Clause 9.2 compliance.
 */
export function CompetitionBadge({
  slug,
  fallbackCode = null,
  size = 64,
  className,
}: CompetitionBadgeProps) {
  const reactId = useId();
  const clipId = `cb-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const visual = resolveCompetitionBadgeVisual(slug, fallbackCode);
  const typography = getCompetitionBadgeTypography(visual.code);

  const textX = visual.pattern === "side" ? 26.5 : 24;
  const baseTextY = typography.fontSize >= 18 ? 30.4 : typography.fontSize >= 13 ? 28.8 : 27.9;
  const textY = visual.pattern === "bottomband" ? baseTextY - 2.6 : baseTextY;

  return (
    <span
      className={`competition-badge${className ? ` ${className}` : ""}`}
      data-competition-slug={slug}
      data-competition-code={visual.code}
      data-competition-pattern={visual.pattern}
      aria-hidden="true"
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        role="presentation"
      >
        <defs>
          <clipPath id={clipId}>
            <rect x="1.5" y="1.5" width="45" height="45" rx="7" />
          </clipPath>
        </defs>

        <g clipPath={`url(#${clipId})`}>
          <rect x="0" y="0" width="48" height="48" fill={visual.primary} />

          {visual.pattern === "bottomband" && visual.accent ? (
            <rect x="0" y="40.5" width="48" height="7.5" fill={visual.accent} />
          ) : null}

          {visual.pattern === "side" && visual.accent ? (
            <rect x="0" y="0" width="6.5" height="48" fill={visual.accent} />
          ) : null}

          {visual.pattern === "sash" && visual.accent ? (
            <>
              <polygon points="-4,34 34,-4 46,-4 -4,46" fill={visual.accent} opacity="0.92" />
              <polygon points="14,52 52,14 52,26 26,52" fill={visual.accent} opacity="0.72" />
            </>
          ) : null}

          {visual.needsPlate ? (
            <rect x="7.5" y="15" width="33" height="18" rx="3.5" fill={visual.primary} />
          ) : null}
        </g>

        <rect
          x="1.5"
          y="1.5"
          width="45"
          height="45"
          rx="7"
          stroke={visual.border}
          strokeWidth="2.4"
          fill="none"
        />

        <text
          x={textX}
          y={textY}
          textAnchor="middle"
          fill={visual.text}
          fontFamily="ui-sans-serif, system-ui, -apple-system, 'Noto Sans TC', sans-serif"
          fontSize={typography.fontSize}
          fontWeight="800"
          letterSpacing={typography.letterSpacing}
        >
          {visual.code}
        </text>
      </svg>
    </span>
  );
}
