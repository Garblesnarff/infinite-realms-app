/**
 * The effective "Show target numbers" value of one session, for code outside React that words
 * text for the DM (#157). The game screen publishes it. A read for any other session answers on,
 * which is also the answer when the setting cannot be read.
 */
let published: { sessionId: string; shown: boolean } | null = null;

export function setSessionShowTargetNumbers(sessionId: string, shown: boolean): void {
  published = { sessionId, shown };
}

export function sessionShowTargetNumbers(sessionId: string | null | undefined): boolean {
  return published && published.sessionId === sessionId ? published.shown : true;
}
