export function declaresKnockout(playerInput: string | undefined): boolean {
  if (!playerInput) return false;
  return /^(?:non[- ]lethal|i\s+(?:(?:try to\s+)?(?:knock\s+[^.!?]+\s+out|subdue\s+[^.!?]+)|(?:attack|strike|hit|cast)\s+[^.!?]*?\b(?:non[- ]lethally|to (?:subdue\s+[^.!?]+|knock\s+[^.!?]+\s+out))))[.!]?$/i.test(
    playerInput.trim(),
  );
}
