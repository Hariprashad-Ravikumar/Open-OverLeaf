/** The line between two panes. Drag it, or focus it and use the arrow keys. */
export function Divider({
  label,
  onDrag,
  onStep,
  onReset,
  flat,
}: {
  label: string;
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
