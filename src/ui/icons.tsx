import type { ComponentChildren } from 'preact';

function Svg({ children, size = 18 }: { children: ComponentChildren; size?: number }) {
  return (
    <svg
      class="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export const IconSelect = () => (
  <Svg>
    <path d="M5 3.5l13 7.2-5.6 1.6L10.6 18z" />
  </Svg>
);
export const IconSpot = () => (
  <Svg>
    <circle cx="12" cy="12" r="4.2" />
    <path d="M12 2.8v4M12 17.2v4M2.8 12h4M17.2 12h4" />
  </Svg>
);
export const IconLine = () => (
  <Svg>
    <path d="M5.5 18.5l13-13" />
    <circle cx="4.5" cy="19.5" r="1.6" />
    <circle cx="19.5" cy="4.5" r="1.6" />
  </Svg>
);
export const IconRect = () => (
  <Svg>
    <rect x="4" y="6" width="16" height="12" rx="1" />
  </Svg>
);
export const IconEllipse = () => (
  <Svg>
    <ellipse cx="12" cy="12" rx="8.5" ry="6" />
  </Svg>
);
export const IconPolygon = () => (
  <Svg>
    <path d="M12 3.5l8 5.8-3 9.4H7l-3-9.4z" />
  </Svg>
);
export const IconZoomIn = () => (
  <Svg>
    <circle cx="10.5" cy="10.5" r="6.5" />
    <path d="M20 20l-4.6-4.6M10.5 7.8v5.4M7.8 10.5h5.4" />
  </Svg>
);
export const IconZoomOut = () => (
  <Svg>
    <circle cx="10.5" cy="10.5" r="6.5" />
    <path d="M20 20l-4.6-4.6M7.8 10.5h5.4" />
  </Svg>
);
export const IconFit = () => (
  <Svg>
    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
  </Svg>
);
export const IconActual = () => (
  <Svg>
    <path d="M6 8l2-1.5V17M15.5 8l2-1.5V17" />
    <circle cx="12" cy="9.5" r="0.6" fill="currentColor" />
    <circle cx="12" cy="14.5" r="0.6" fill="currentColor" />
  </Svg>
);
export const IconUndo = () => (
  <Svg>
    <path d="M8 7L4 11l4 4" />
    <path d="M4 11h10a5 5 0 010 10h-3" />
  </Svg>
);
export const IconRedo = () => (
  <Svg>
    <path d="M16 7l4 4-4 4" />
    <path d="M20 11H10a5 5 0 000 10h3" />
  </Svg>
);
export const IconTrash = () => (
  <Svg>
    <path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5M10 10.5v6M14 10.5v6" />
  </Svg>
);
export const IconFolder = () => (
  <Svg>
    <path d="M3.5 6.5a1.5 1.5 0 011.5-1.5h4l2 2.5h8a1.5 1.5 0 011.5 1.5v8.5a1.5 1.5 0 01-1.5 1.5H5a1.5 1.5 0 01-1.5-1.5z" />
  </Svg>
);
export const IconImages = () => (
  <Svg>
    <rect x="3.5" y="5" width="17" height="14" rx="1.5" />
    <path d="M3.5 15.5l4.5-4 4 3.5 3-2.5 5.5 4.5" />
    <circle cx="15.5" cy="9" r="1.3" />
  </Svg>
);
export const IconTable = () => (
  <Svg>
    <rect x="3.5" y="4.5" width="17" height="15" rx="1.5" />
    <path d="M3.5 9.5h17M3.5 14.5h17M9.5 4.5v15" />
  </Svg>
);
export const IconReport = () => (
  <Svg>
    <path d="M6.5 3.5h8l4 4v13h-12z" />
    <path d="M14.5 3.5v4h4M9 12h6M9 15.5h6M9 8.5h2.5" />
  </Svg>
);
export const IconDownload = () => (
  <Svg>
    <path d="M12 4v11M7.5 11L12 15.5 16.5 11M4.5 19.5h15" />
  </Svg>
);
export const IconSettings = () => (
  <Svg>
    <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
    <circle cx="15" cy="7" r="2" />
    <circle cx="9" cy="17" r="2" />
  </Svg>
);
export const IconInfo = () => (
  <Svg>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 11v5.5" />
    <circle cx="12" cy="8" r="0.7" fill="currentColor" />
  </Svg>
);
export const IconStar = ({ filled = false }: { filled?: boolean }) => (
  <svg class="icon" width="16" height="16" viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 3.8l2.5 5.2 5.7.8-4.1 4 1 5.7-5.1-2.7-5.1 2.7 1-5.7-4.1-4 5.7-.8z" />
  </svg>
);
export const IconFlame = () => (
  <Svg>
    <path d="M12 3.5c.6 3.4 4.8 5.2 4.8 9.8a4.8 4.8 0 01-9.6 0c0-1.8.9-3 1.9-4 .2 1.6 1 2.5 1.9 2.7-.6-3 .2-6 1-8.500z" />
  </Svg>
);
export const IconSplit = () => (
  <Svg>
    <rect x="3.5" y="5" width="17" height="14" rx="1.5" />
    <path d="M12 5v14" />
  </Svg>
);
export const IconPrev = () => (
  <Svg>
    <path d="M14.5 6l-6 6 6 6" />
  </Svg>
);
export const IconNext = () => (
  <Svg>
    <path d="M9.500 6l6 6-6 6" />
  </Svg>
);
export const IconClose = () => (
  <Svg>
    <path d="M6 6l12 12M18 6L6 18" />
  </Svg>
);
export const IconTag = () => (
  <Svg>
    <path d="M4 5h7.5l8.5 8.5-7 7L4.500 12z" />
    <circle cx="8.5" cy="9.500" r="1.2" />
  </Svg>
);
export const IconChevron = () => (
  <Svg size={14}>
    <path d="M7 10l5 5 5-5" />
  </Svg>
);
export const IconWarning = () => (
  <Svg size={16}>
    <path d="M12 4.500l8.500 15h-17z" />
    <path d="M12 10.500v4" />
    <circle cx="12" cy="17" r="0.7" fill="currentColor" />
  </Svg>
);
