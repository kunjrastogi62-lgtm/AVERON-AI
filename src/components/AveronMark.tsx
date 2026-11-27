interface AveronMarkProps {
  size?: number;
  className?: string;
}

export function AveronMark({ size = 28, className = "" }: AveronMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="1.5"
        y="1.5"
        width="33"
        height="33"
        rx="9"
        stroke="rgba(148, 163, 184, 0.28)"
        strokeWidth="1.25"
        fill="rgba(15, 23, 42, 0.72)"
      />
      <path
        d="M18 7.5L27.5 26.5H23.2L18 15.8L12.8 26.5H8.5L18 7.5Z"
        fill="url(#averonPrismGrad)"
      />
      <path
        d="M14.2 22.4H21.8"
        stroke="#38BDF8"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <defs>
        <linearGradient
          id="averonPrismGrad"
          x1="18"
          y1="7.5"
          x2="18"
          y2="26.5"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#F8FAFC" />
          <stop offset="1" stopColor="#60A5FA" />
        </linearGradient>
      </defs>
    </svg>
  );
}
