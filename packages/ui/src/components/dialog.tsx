// Hand-written, unlike its neighbours: Kumo deprecated its `Dialog` in favour of
// `LayerDialog`, whose fixed Title/Body/Actions children cannot hold our
// `display: contents` forms or multi-button footers. This composes Base UI's
// primitives directly, so the popup and all of its chrome are ours: every
// dialog gets the same anatomy — a header pinned to the top carrying the title
// and the dismiss control, a body that scrolls on its own, and a footer bar
// that stays reachable however tall that body grows.
//
// Base UI comes in through Kumo's `primitives/*` re-export for the same reason
// as in `avatar.tsx`: one copy of it, shared with Kumo's own components.
import { AlertDialog as AlertDialogPrimitive } from "@cloudflare/kumo/primitives/alert-dialog";
import { Dialog as DialogPrimitive } from "@cloudflare/kumo/primitives/dialog";
import { XIcon } from "@phosphor-icons/react";
import { use } from "react";

import type { ComponentProps } from "react";

import { Button } from "#/components/button";
import { PortalContainerContext } from "#/lib/portal-container";
import { cn } from "#/lib/utils";

export type DialogProps =
  | (DialogPrimitive.Root.Props & { readonly role?: "dialog" })
  | (AlertDialogPrimitive.Root.Props & { readonly role: "alertdialog" });

export type DialogContentProps = Omit<DialogPrimitive.Popup.Props, "className"> & {
  readonly className?: string;
  /** Width from the `sm` breakpoint up: sm 288px, base 384px, lg 512px, xl 768px. */
  readonly size?: "sm" | "base" | "lg" | "xl";
};

/**
 * Dialog root. Pass `role="alertdialog"` for confirmation flows that must not be
 * dismissed by clicking outside. Only the root differs between the two roles;
 * Base UI shares every other part.
 */
export const Dialog = (props: DialogProps) =>
  props.role === "alertdialog" ? (
    // eslint-disable-next-line react/jsx-props-no-spreading -- role switch over Base UI's roots
    <AlertDialogPrimitive.Root {...props} />
  ) : (
    // eslint-disable-next-line react/jsx-props-no-spreading -- role switch over Base UI's roots
    <DialogPrimitive.Root {...props} />
  );

export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

const SIZE_CLASSES = {
  sm: "sm:w-72",
  base: "sm:w-96",
  lg: "sm:w-[32rem]",
  xl: "sm:w-[48rem]",
} as const;

/**
 * The backdrop and the popup.
 *
 * The body inside the popup is the only scroll region. The popup itself keeps
 * `overflow-hidden`, so it clips to the rounded corners, and the padding the
 * header and footer escape from with negative margins is unambiguous. Content
 * stays a flat list of children, which is what lets call sites keep wrapping a
 * whole dialog in a `display: contents` form.
 */
export const DialogContent = ({
  className,
  children,
  size = "base",
  ...props
}: DialogContentProps) => {
  // `null` would tell Base UI to wait for a container; `undefined` is `document.body`.
  // eslint-disable-next-line eslint-js/no-restricted-syntax -- Base UI tells the two apart; the context is null until the layer mounts, and without an OverlayPortal
  const container = use(PortalContainerContext) ?? undefined;

  return (
    <DialogPrimitive.Portal container={container}>
      <DialogPrimitive.Backdrop className="bg-kumo-recessed fixed inset-0 opacity-80 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
      <DialogPrimitive.Popup
        // eslint-disable-next-line react/jsx-props-no-spreading -- chrome wrapper over Base UI's popup
        {...props}
        className={cn(
          // Anchored near the top rather than centred, so the height cap that
          // keeps a tall dialog inside the viewport is the viewport less the top
          // offset (2rem, 4rem from `sm`) and an equal margin below.
          "bg-kumo-base text-kumo-default ring-kumo-line fixed top-8 left-1/2 flex max-h-[calc(100dvh-4rem)] w-full max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col overflow-hidden rounded-xl text-sm ring sm:top-16 sm:max-h-[calc(100dvh-8rem)]",
          "shadow-[0_20px_25px_-5px_rgb(0_0_0/0.03),0_8px_10px_-6px_rgb(0_0_0/0.03)]",
          // Base UI unmounts the whole portal once the popup's own animation
          // ends, so without this the backdrop would vanish instead of fading.
          "transition-[scale,opacity] duration-150 data-ending-style:scale-90 data-ending-style:opacity-0 data-starting-style:scale-90 data-starting-style:opacity-0",
          SIZE_CLASSES[size],
          className,
        )}
      >
        <div
          data-slot="dialog-body"
          // The bottom padding is the dialog's own; a footer supplies its own and
          // has to reach the popup edge, so it drops out when one is present.
          className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-5 has-[[data-slot=dialog-footer]]:pb-0"
        >
          {children}
        </div>
      </DialogPrimitive.Popup>
    </DialogPrimitive.Portal>
  );
};

/**
 * Title/description block. Sticks to the top of the scroll region and bleeds
 * out of its padding, so a long body slides under an opaque header rather than
 * past a floating one. Owns the dismiss button: `absolute` would scroll away
 * with the body.
 *
 * The bottom edge is what makes that legible — text vanishing at an unmarked
 * boundary reads as clipping. Kumo's own delete-resource block draws the same
 * bar, bordered top and bottom.
 */
export const DialogHeader = ({
  className,
  children,
  showCloseButton = true,
  ...props
}: ComponentProps<"div"> & {
  /** Hide the dismiss button for flows that demand an explicit answer. */
  readonly showCloseButton?: boolean;
}) => (
  <div
    data-slot="dialog-header"
    // eslint-disable-next-line react/jsx-props-no-spreading -- layout primitive over a plain div
    {...props}
    className={cn(
      "border-kumo-line bg-kumo-base sticky top-0 z-1 -mx-5 flex shrink-0 items-start justify-between gap-4 border-b px-5 pt-5 pb-4",
      className,
    )}
  >
    <div className="grid gap-1.5">{children}</div>
    {showCloseButton ? (
      <DialogClose
        render={
          <Button
            variant="ghost"
            shape="square"
            size="sm"
            className="-mt-0.5 -mr-1.5"
            aria-label="Close"
            icon={XIcon}
          />
        }
      />
    ) : null}
  </div>
);

/**
 * Action bar. Sticks to the bottom of the scroll region and bleeds out of its
 * side padding, so it reads as a bar across the popup rather than a floating row.
 */
export const DialogFooter = ({ className, ...props }: ComponentProps<"div">) => (
  <div
    data-slot="dialog-footer"
    // eslint-disable-next-line react/jsx-props-no-spreading -- layout primitive over a plain div
    {...props}
    className={cn(
      "border-kumo-line bg-kumo-tint sticky bottom-0 z-1 -mx-5 flex shrink-0 flex-col-reverse gap-2 border-t px-5 py-4 sm:flex-row sm:justify-end",
      className,
    )}
  />
);

export const DialogTitle = ({
  className,
  ...props
}: Omit<DialogPrimitive.Title.Props, "className"> & { readonly className?: string }) => (
  <DialogPrimitive.Title
    // eslint-disable-next-line react/jsx-props-no-spreading -- Base UI's title comes unstyled
    {...props}
    className={cn("text-kumo-strong text-base leading-none font-medium text-pretty", className)}
  />
);

export const DialogDescription = ({
  className,
  ...props
}: Omit<DialogPrimitive.Description.Props, "className"> & { readonly className?: string }) => (
  <DialogPrimitive.Description
    // eslint-disable-next-line react/jsx-props-no-spreading -- Base UI's description comes unstyled
    {...props}
    className={cn(
      "text-kumo-subtle *:[a]:hover:text-kumo-strong text-sm *:[a]:underline *:[a]:underline-offset-3",
      className,
    )}
  />
);
