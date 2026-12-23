import { Fragment, useState } from "react";

import type { ReactNode } from "react";

import { RowDialogContext } from "./use-row-dialog";

import type { OpenRowDialog } from "./use-row-dialog";

interface RowDialog {
  readonly id: string;
  readonly render: Parameters<OpenRowDialog>[1];
  readonly open: boolean;
}

/**
 * Renders the dialog a row in `children` opened, so that it outlives the row.
 * `DataTableView` is one already; a hand-built table needs its own.
 */
export const RowDialogHost = ({ children }: { readonly children: ReactNode }) => {
  // Kept after closing: the dialog fades out with its content still in it.
  const [dialog, setDialog] = useState<RowDialog | null>(null);

  const openDialog: OpenRowDialog = (id, render) => {
    setDialog({ id, render, open: true });
  };

  return (
    <RowDialogContext value={openDialog}>
      {children}
      {dialog === null ? null : (
        <Fragment key={dialog.id}>
          {dialog.render({
            open: dialog.open,
            onOpenChange: (open) => {
              // A request answered late may come from the dialog before this one.
              setDialog((prev) => (prev?.id === dialog.id ? { ...prev, open } : prev));
            },
          })}
        </Fragment>
      )}
    </RowDialogContext>
  );
};
