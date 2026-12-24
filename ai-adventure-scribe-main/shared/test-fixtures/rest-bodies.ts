/**
 * #2261: the long rest of the "Rest first?" prompt names its game, so that a fight the hero left
 * open in another game does not stop it.
 */
export const longRestInGameBody = (sessionId: string) => ({ sessionId });
