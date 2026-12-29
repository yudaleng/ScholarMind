export function BrandMark({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 1024 1024"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect x="44" y="44" width="936" height="936" rx="220" fill="#0F172A" />
      <rect
        x="48"
        y="48"
        width="928"
        height="928"
        rx="216"
        stroke="#334155"
        strokeWidth="12"
      />
      <path
        d="M214 452 C214 426 235 408 261 412 L486 452 C498 454 506 464 506 476 L506 774 C506 786 495 795 483 792 L252 746 C230 742 214 722 214 700 Z"
        fill="#F8FAFC"
      />
      <path
        d="M810 452 C810 426 789 408 763 412 L538 452 C526 454 518 464 518 476 L518 774 C518 786 529 795 541 792 L772 746 C794 742 810 722 810 700 Z"
        fill="#E2E8F0"
      />
      <polygon points="512,188 360,368 512,506" fill="#60A5FA" />
      <polygon points="512,188 664,368 512,506" fill="#2563EB" />
      <polygon points="512,248 430,364 512,434 594,364" fill="#EFF6FF" />
      <circle cx="512" cy="792" r="24" fill="#38BDF8" />
    </svg>
  );
}
