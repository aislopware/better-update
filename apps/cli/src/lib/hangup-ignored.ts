import { dlopen, FFIType, ptr } from "bun:ffi";
import { readFileSync } from "node:fs";

const SIGHUP = 1;
/** Handler value of a signal the process ignores (`SIG_IGN`). */
const SIG_IGN = 1n;

/** Linux: bit 0 of the ignored-signal mask stands for signal 1. */
const ignoredOnLinux = (): boolean | undefined => {
  const mask = /^SigIgn:\s*(?<mask>[\da-f]+)$/mu.exec(readFileSync("/proc/self/status", "utf8"))
    ?.groups?.["mask"];
  return mask === undefined ? undefined : BigInt(`0x${mask}`) % 2n === 1n;
};

/** macOS has no such file, so ask libc: with no new action, `sigaction` only reads the old one. */
const ignoredOnMac = (): boolean | undefined => {
  const libc = dlopen("libSystem.B.dylib", {
    sigaction: { args: [FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  });
  // `struct sigaction`: the handler's address, then the 32-bit mask and flags.
  const action = new BigUint64Array(2);
  const status = libc.symbols.sigaction(SIGHUP, null, ptr(action));
  libc.close();
  return status === 0 ? action[0] === SIG_IGN : undefined;
};

/**
 * Whether this process was started with SIGHUP ignored, as `nohup` does.
 * JavaScript cannot see that. `undefined` when the system does not tell.
 */
export const isHangupIgnored = (platform: NodeJS.Platform): boolean | undefined => {
  // A missing /proc or a refused dlopen throws, and the caller has a fallback.
  try {
    if (platform === "linux") {
      return ignoredOnLinux();
    }
    return platform === "darwin" ? ignoredOnMac() : undefined;
  } catch {
    return undefined;
  }
};
