import { useRef, useState } from "react";

/**
 * State of a dialog that starts with a fresh form each time it opens. `formKey`
 * is the form's `key`: it changes once the dialog has closed.
 *
 * A form dismissed while its request runs still gets the answer, by which time
 * the dialog may be open again with something else typed in it. So a submitted
 * form closes the dialog through `closeAfterSubmit`, which does nothing once
 * another form has taken its place.
 */
export const useFormDialog = (onOpenChange: (open: boolean) => void) => {
  const [formKey, setFormKey] = useState(0);
  // What `formKey` is by the time an answer arrives, not when it was asked for.
  const latestFormKey = useRef(0);

  const isCurrentForm = (): boolean => latestFormKey.current === formKey;

  return {
    formKey,
    isCurrentForm,
    closeAfterSubmit: (): void => {
      if (isCurrentForm()) {
        onOpenChange(false);
      }
    },
    handleOpenChangeComplete: (open: boolean): void => {
      if (!open) {
        latestFormKey.current += 1;
        setFormKey(latestFormKey.current);
      }
    },
  };
};
