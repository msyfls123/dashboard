export function GridBackground() {
  const line = "color-mix(in oklab, var(--foreground) 5%, transparent)";
  return (
    <div aria-hidden="true" className="fixed inset-0 overflow-hidden bg-foreground/3">
      <div
        className="absolute inset-0"
        style={{
          backgroundImage: `linear-gradient(to right, ${line} 1px, transparent 1px), linear-gradient(to bottom, ${line} 1px, transparent 1px)`,
          backgroundSize: "16px 16px",
          maskImage:
            "radial-gradient(ellipse 85% 80% at 50% 40%, black 30%, rgba(0,0,0,0.55) 65%, transparent 95%)",
          WebkitMaskImage:
            "radial-gradient(ellipse 85% 80% at 50% 40%, black 30%, rgba(0,0,0,0.55) 65%, transparent 95%)",
          filter: "blur(0.5px)",
        }}
      />
    </div>
  );
}
