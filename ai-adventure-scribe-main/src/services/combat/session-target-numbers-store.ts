/**
 * The open session's effective "Show target numbers" value, for code outside React that words
 * text for the DM (#157). The roll host publishes it from `useShowTargetNumbers`. With no host
 * mounted it is on, which is also the answer when the setting cannot be read.
 */
let shown = true;

export function setSessionShowTargetNumbers(value: boolean): void {
  shown = value;
}

export function sessionShowTargetNumbers(): boolean {
  return shown;
}
