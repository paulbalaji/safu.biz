import "./LoadingPlaceholder.css";

export function LoadingPlaceholder({
  label,
  shape = "line",
}: {
  label: string;
  shape?: "line" | "value" | "compact";
}) {
  return (
    <span className={`loading-placeholder loading-placeholder-${shape}`} data-loading={label}>
      <span className="sr-only">{label}</span>
    </span>
  );
}
