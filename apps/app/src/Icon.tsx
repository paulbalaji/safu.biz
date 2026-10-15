const paths = {
  arrowRight: "M5 12H19 M13 6L19 12L13 18",
  arrowLeft: "M19 12H5 M11 6L5 12L11 18",
  arrowUpRight: "M6 18L18 6 M6 6H18V18",
  arrowDown: "M12 5V19 M6 13L12 19L18 13",
  check: "M5 12L10 17L19 7",
  grid: "M3 3H9V9H3Z M15 3H21V9H15Z M3 15H9V21H3Z M15 15H21V21H15Z",
  import: "M12 3V14 M7 9L12 14L17 9 M4 15V21H20V15",
  copy: "M8 8H21V21H8Z M16 8V3H3V16H8",
  refresh: "M20 12A8 8 0 1 0 12 20 M20 6V12H14",
  device: "M3 4H21V17H3Z M8 21H16 M12 17V21",
} as const;

type Props = { name: keyof typeof paths; size?: number };

export function Icon({ name, size = 16 }: Props) {
  return (
    <svg
      className="ui-icon"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={paths[name]} />
    </svg>
  );
}
