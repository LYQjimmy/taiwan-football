import { useId } from "react";
import { resolveTeamBadgeVisual } from "../../lib/matches/team-colors";

type TeamBadgeProps = {
  name: string;
  nameZh?: string | null;
  canonicalKey?: string | null;
  logoUrl?: string | null;
  size?: number;
  className?: string;
};

const SHIELD_PATH = "M20 2 L35 7.5 V19.5 C35 28.8 28.4 35.1 20 38 C11.6 35.1 5 28.8 5 19.5 V7.5 Z";

/**
 * Pure geometric inline-SVG team identity badge.
 * Uses only classic kit colors + crisp high-contrast monogram (no external
 * images or trademarked crests) so Clause 9.2 stays strictly enforced while
 * fixtures remain visually scannable on mobile and desktop.
 */
export function TeamBadge({
  name,
  nameZh = null,
  canonicalKey = null,
  logoUrl = null,
  size = 38,
  className,
}: TeamBadgeProps) {
  const reactId = useId();
  const clipId = `tb-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  // When an explicitly approved crest URL is ever supplied by the server,
  // render it safely; under Clause 9.2 default mode `logoUrl` is always null.
  if (logoUrl) {
    return (
      <span
        className={`match-team__logo team-badge team-badge--img${className ? ` ${className}` : ""}`}
        style={{ width: size, height: size }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={logoUrl} alt="" width={size} height={size} loading="lazy" />
      </span>
    );
  }

  const visual = resolveTeamBadgeVisual(name, nameZh, canonicalKey);
  const labelLen = Array.from(visual.monogram).length;
  const fontSize = labelLen >= 3 ? 10.5 : labelLen === 2 ? 12.2 : 14;
  const textY = visual.shape === "shield" ? 21.8 : 23.6;

  // High-contrast plate keeps monograms crisp across stripes/halves/sash patterns.
  const usePlate = Boolean(visual.needsPlate);
  const plateFill = "rgba(19, 28, 25, 0.84)";
  const monogramFill = usePlate ? "#FFFFFF" : visual.text;

  return (
    <span
      className={`match-team__logo team-badge${className ? ` ${className}` : ""}`}
      style={{ width: size, height: size }}
      data-team-pattern={visual.pattern}
      data-team-shape={visual.shape}
      data-team-monogram={visual.monogram}
      aria-hidden="true"
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 40 40"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        role="presentation"
      >
        <defs>
          <clipPath id={clipId}>
            {visual.shape === "shield" ? (
              <path d={SHIELD_PATH} />
            ) : (
              <circle cx="20" cy="20" r="17.5" />
            )}
          </clipPath>
        </defs>

        <g clipPath={`url(#${clipId})`}>
          <rect x="0" y="0" width="40" height="40" fill={visual.primary} />

          {visual.pattern === "stripes" ? (
            <>
              <rect x="6" y="0" width="5.6" height="40" fill={visual.secondary} />
              <rect x="17.2" y="0" width="5.6" height="40" fill={visual.secondary} />
              <rect x="28.4" y="0" width="5.6" height="40" fill={visual.secondary} />
            </>
          ) : null}

          {visual.pattern === "halves" ? (
            <rect x="20" y="0" width="20" height="40" fill={visual.secondary} />
          ) : null}

          {visual.pattern === "sash" ? (
            <polygon points="-2,30 30,-2 40,8 8,40" fill={visual.secondary} />
          ) : null}

          {visual.pattern === "hoops" ? (
            <>
              <rect x="0" y="9" width="40" height="6" fill={visual.secondary} />
              <rect x="0" y="25" width="40" height="6" fill={visual.secondary} />
            </>
          ) : null}

          {visual.accent ? (
            <rect x="0" y="0" width="40" height="5.5" fill={visual.accent} opacity="0.92" />
          ) : null}

          {usePlate ? (
            <rect
              x="6"
              y={textY - 9.2}
              width="28"
              height="12.6"
              rx="2.6"
              fill={plateFill}
            />
          ) : null}
        </g>

        {visual.shape === "shield" ? (
          <path
            d={SHIELD_PATH}
            stroke="rgba(19, 35, 29, 0.24)"
            strokeWidth="1.5"
            fill="none"
          />
        ) : (
          <circle
            cx="20"
            cy="20"
            r="17.5"
            stroke="rgba(19, 35, 29, 0.24)"
            strokeWidth="1.5"
            fill="none"
          />
        )}

        <text
          x="20"
          y={textY}
          textAnchor="middle"
          fill={monogramFill}
          fontFamily="ui-sans-serif, system-ui, -apple-system, 'Noto Sans TC', sans-serif"
          fontSize={fontSize}
          fontWeight="800"
          letterSpacing={labelLen >= 3 ? "0.02em" : "0.04em"}
        >
          {visual.monogram}
        </text>
      </svg>
    </span>
  );
}
