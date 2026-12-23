/** generate_appcast keeps a delta only when it is under ⅞ of the full archive; bsdiff patches follow suit. */
export const deltaWorthIt = (deltaSize: number, archiveSize: number): boolean =>
  deltaSize / 7 <= archiveSize / 8;
