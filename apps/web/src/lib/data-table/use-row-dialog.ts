import { createContext, useContext } from "react";

import type { ReactNode } from "react";

/** The open state the table keeps for a row's dialog, to spread into its props. */
export interface RowDialogState {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** `id` names the dialog and its item, e.g. `rename:<id>`. */
export type OpenRowDialog = (id: string, render: (state: RowDialogState) => ReactNode) => void;

export const RowDialogContext = createContext<OpenRowDialog | null>(null);

/**
 * Opens a dialog about a row from the row's own menu. The table renders it, see
 * `RowDialogHost`: a refetch can move the row to another page, and a dialog
 * rendered by the row would go with it, along with what was typed in it.
 */
export const useRowDialog = (): OpenRowDialog => {
  const openDialog = useContext(RowDialogContext);
  if (openDialog === null) {
    // eslint-disable-next-line functional/no-throw-statements -- React context guard pattern
    throw new Error("useRowDialog must be used within a RowDialogHost");
  }
  return openDialog;
};
