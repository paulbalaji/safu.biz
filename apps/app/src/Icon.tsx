const paths = {
  code: "M8 6L2 12L8 18 M16 6L22 12L16 18",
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
  wallet: "M4 5H19V9 M4 5V20H21V9H4 M4 5L17 2V5 M16 13H21V17H16Z",
  transactions: "M4 7H20 M15 3L20 7L15 11 M20 17H4 M9 13L4 17L9 21",
  settings: "M6 3V8 M6 12V21 M18 3V12 M18 16V21 M2 8H10V12H2Z M14 12H22V16H14Z",
  contacts:
    "M4 4H20V20H4Z M8 8A2 2 0 1 0 12 8A2 2 0 1 0 8 8 M7 16C7.5 13.5 12.5 13.5 13 16 M16 7H18 M16 11H18 M16 15H18",
  plus: "M12 4V20 M4 12H20",
  chevronDown: "M6 9L12 15L18 9",
  close: "M6 6L18 18 M18 6L6 18",
  sun: "M12 3V1 M12 23V21 M3.22 3.22L4.64 4.64 M19.36 19.36L20.78 20.78 M3 12H1 M23 12H21 M3.22 20.78L4.64 19.36 M19.36 4.64L20.78 3.22 M16 12A4 4 0 1 1 8 12A4 4 0 1 1 16 12",
  moon: "M20 15.5A8.5 8.5 0 0 1 8.5 4A8.5 8.5 0 1 0 20 15.5",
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
