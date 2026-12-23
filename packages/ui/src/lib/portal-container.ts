import { createContext } from "react";

/**
 * Where `OverlayPortal` mounts overlays, for the primitives we portal ourselves.
 * Kumo keeps its own `usePortalContainer` private, so `OverlayPortal` hands its
 * layer to them through this. `null` means there is no layer (yet).
 */
export const PortalContainerContext = createContext<HTMLElement | null>(null);
