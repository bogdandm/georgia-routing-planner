import { SvgIcon, type SvgIconProps } from '@mui/material';
import { useId } from 'react';

/** Material's outlined snowflake (`AcUnitOutlined`), the seasonal snow depth icon. */
const snowflake =
  'M22 11h-4.17l3.24-3.24-1.41-1.42L15 11h-2V9l4.66-4.66-1.42-1.41L13 6.17V2h-2v4.17L7.76 2.93 6.34 4.34 11 9v2H9L4.34 6.34 2.93 7.76 6.17 11H2v2h4.17l-3.24 3.24 1.41 1.42L9 13h2v2l-4.66 4.66 1.42 1.41L11 17.83V22h2v-4.17l3.24 3.24 1.42-1.41L13 15v-2h2l4.66 4.66 1.41-1.42L17.83 13H22z';

/**
 * Snow of the last 72 hours only, where the total depth is unknown: a smaller
 * snowflake with a clock cut into its corner.
 */
export function FreshSnowIcon(props: SvgIconProps) {
  const mask = useId();
  return (
    <SvgIcon {...props}>
      <mask id={mask}>
        <rect width="24" height="24" fill="white" />
        <circle cx="17.5" cy="17.5" r="7" fill="black" />
      </mask>
      <g mask={`url(#${mask})`}>
        <path d={snowflake} transform="scale(0.8)" />
      </g>
      <g fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="17.5" cy="17.5" r="5" strokeWidth="1.8" />
        <path d="M17.5 14.8v2.7h2.2" strokeWidth="1.6" />
      </g>
    </SvgIcon>
  );
}

/**
 * The snow model found no snow on the ground: the snowflake struck through. The
 * flake turns by 22.5° so the slash falls between its arms instead of on one.
 */
export function NoSnowIcon(props: SvgIconProps) {
  const mask = useId();
  return (
    <SvgIcon {...props}>
      <mask id={mask}>
        <rect width="24" height="24" fill="white" />
        <path
          d="M3.5 3.5 20.5 20.5"
          stroke="black"
          strokeWidth="7"
          strokeLinecap="round"
        />
      </mask>
      <g mask={`url(#${mask})`}>
        <path d={snowflake} transform="rotate(22.5 12 12)" />
      </g>
      <path
        d="M3.5 3.5 20.5 20.5"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </SvgIcon>
  );
}
