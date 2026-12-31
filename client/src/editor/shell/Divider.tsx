/** The line between two panes. Drag it, or focus it and use the arrow keys. */
export function Divider({
  label,
  value,
  onDrag,
  onStep,
  onReset,
  flat,
}: {
  label: string;
  /** Where it stands, and how far it goes. */
  value: { now: number; min: number; max: number; text: string };
  onDrag: (e: React.PointerEvent) => void;
  onStep: (n: number) => void;
  onReset?: () => void;
  /** Lies between something above and something below. */
  flat?: boolean;
}) {
  const [less, more] = flat ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
  return (
    <div
      className={`divider ${flat ? 'flat' : ''}`}
      role="separator"
      aria-orientation={flat ? 'horizontal' : 'vertical'}
      aria-label={label}
      aria-valuenow={Math.round(value.now)}
      aria-valuemin={value.min}
      aria-valuemax={value.max}
      aria-valuetext={value.text}
      tabIndex={0}
      onPointerDown={onDrag}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        if (e.key !== less && e.key !== more) return;
        e.preventDefault();
        onStep(e.key === less ? -1 : 1);
      }}
    />
  );
}
